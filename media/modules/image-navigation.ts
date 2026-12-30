import type { DecodedSnapshot } from './active-image';

export interface CachedImage<Metadata> {
  cacheKey: string;
  source?: { uri: string; revision: string };
  label: string;
  snapshot: DecodedSnapshot;
  formatInfo: Metadata | null;
}

export interface NavigationHost {
  cancelWorkers(): void;
  setSignal(signal: AbortSignal): void;
  resetFile(): void;
}

/**
 * Largest decoded size kept for switching back. A larger image is decoded again
 * on return rather than held beside the one on screen.
 */
export const DECODED_CACHE_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Owns load identity, cancellation and the previous-file cache. UI stays in the host.
 *
 * The cache serves switching back to the image just left (A, B, A): it holds
 * that image while the next one is shown, and for the length of one open the
 * one before it as the candidate that open may restore. An image over
 * `maxCachedBytes` is not kept. The image on screen is not part of the cache
 * and never evicted.
 */
export class ImageNavigation<Metadata> {
  private currentGeneration = 0;
  get generation(): number { return this.currentGeneration; }
  private state: 'loading' | 'ready' | 'failed' = 'loading';
  private waiters = new Set<(ready: boolean) => void>();
  private controller = new AbortController();
  private previous: CachedImage<Metadata> | null = null;
  private candidate: CachedImage<Metadata> | null = null;
  constructor(private host: NavigationHost, private maxCachedBytes = DECODED_CACHE_MAX_BYTES) {}
  get signal(): AbortSignal { return this.controller.signal; }
  /** A slider can already name the next slice while its pixels still wait for settings. */
  get loading(): boolean { return this.state === 'loading'; }

  private settle(state: 'loading' | 'ready' | 'failed'): void {
    this.state = state;
    for (const resolve of this.waiters) resolve(state === 'ready');
    this.waiters.clear();
  }
  markReady(generation: number): void {
    if (generation === this.generation) this.settle('ready');
  }
  markFailed(generation: number): void {
    if (generation === this.generation) this.settle('failed');
  }
  waitUntilReady(generation: number): Promise<boolean> {
    if (generation !== this.generation) return Promise.resolve(false);
    if (this.state !== 'loading') return Promise.resolve(this.state === 'ready');
    return new Promise(resolve => this.waiters.add(resolve));
  }

  private begin(cancelWorkers: boolean): number {
    this.settle('loading');
    this.currentGeneration++;
    this.controller.abort();
    if (cancelWorkers) this.host.cancelWorkers();
    this.controller = new AbortController();
    this.host.setSignal(this.signal);
    return this.generation;
  }

  openFile(outgoing: CachedImage<Metadata> | null): number {
    this.candidate = this.previous;
    this.previous = outgoing;
    this.evictOverBudget();
    const generation = this.begin(true);
    this.host.resetFile();
    return generation;
  }

  /** A collection can offer the file we just left as its next prefetch.
   * Keep the decoded samples without also transferring a second copy. */
  hasPreviousSource(uri: string, revision?: string): boolean {
    const source = this.previous?.source;
    return !!source && source.uri === uri && source.revision === revision;
  }

  /** Keep worker source caches and renderers while scrubbing the same dataset. */
  changePlane(): number { this.candidate = null; return this.begin(false); }
  changeLevel(): number { this.candidate = null; return this.begin(true); }
  /**
   * The candidate serves only the open that made it one. On a miss it is
   * released, so viewing a third file does not keep the first one's decoded
   * samples alive beside the previous file's until the next switch.
   */
  restore(key: string): CachedImage<Metadata> | null {
    const cached = this.candidate;
    this.candidate = null;
    if (!cached || cached.cacheKey !== key) return null;
    if (cached.snapshot.stillCurrent && !cached.snapshot.stillCurrent()) return null;
    cached.snapshot.restore();
    return cached;
  }
  /**
   * The candidate is exempt: this open either restores it, making it the image
   * on screen, or releases it on the miss, before decoding anything. Evicting
   * it first would free nothing sooner and turn a hit into a second decode of
   * the same size. What stays cached beyond this open is the outgoing image.
   */
  private evictOverBudget(): void {
    if ((this.previous?.snapshot.bytes ?? 0) > this.maxCachedBytes) this.previous = null;
  }

  clear(): void {
    this.settle('failed');
    this.currentGeneration++;
    this.controller.abort();
    this.host.cancelWorkers();
    this.previous = this.candidate = null;
  }
}
