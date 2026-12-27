import { measureRoi } from './statistics.js';
import { EXACT_MAX_PIXELS, roiReach, roiWithin, rowOfImage } from './reduced.js';
import type { Calibration, MeasurementProvenance, MeasurementRow, MeasurementSource, Roi } from './types.js';

interface ResultsHost {
  getSource(): MeasurementSource | null;
  getCalibration(): Calibration;
  getRois(): Roi[];
  provenance(): MeasurementProvenance;
  extraColumns(): Record<string, string>;
  changed(): void;
}
const EDIT_PAUSE_MS = 200;
interface CollectedResult {
  rows: MeasurementRow[];
  provenance: MeasurementProvenance;
  extraColumns: Record<string, string>;
}

/** Measurement scheduling and per-file provenance, independent of panel markup. */
export class MeasurementResults {
  rows: MeasurementRow[] = [];
  collecting = false;
  collected = new Map<string, CollectedResult>();
  channelMode: 'first' | 'all' = 'first';
  private frame = 0;
  /**
   * Rows per measured source, keyed by what a row depends on. An edit or an
   * API region used to re-measure every ROI, and one full-image ROI on a
   * 6000x6000 image costs over a second. The source is cached per load, so a
   * new load or invalidation starts a new map; rows for ROIs no longer present
   * are dropped on each pass.
   */
  private cache = new WeakMap<MeasurementSource, Map<string, MeasurementRow>>();
  /** Waits for an edit to end before the stored pixels under the ROIs are read. */
  private exactTimer: ReturnType<typeof setTimeout> | undefined;
  private exactRun: Promise<void> | undefined;
  /** ROIs whose stored pixels could not be read. */
  private unread = new WeakSet<Roi>();
  constructor(private host: ResultsHost) {}
  schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.measure();
      this.host.changed();
    });
  }
  measure(): void {
    clearTimeout(this.exactTimer);
    // Asking for the source can materialize a full native or packed raster.
    const rois = this.host.getRois();
    if (!rois.length) { this.rows = []; return; }
    const source = this.host.getSource();
    if (!source) { this.rows = []; return; }
    const channels = this.channelMode === 'all' ? Array.from({ length: source.channels || 1 }, (_, index) => index) : [0];
    const calibration = this.host.getCalibration();
    const previous = this.cache.get(source);
    const next = new Map<string, MeasurementRow>();
    const rows: MeasurementRow[] = [];
    // The order of measureAll: every channel of one ROI before the next ROI.
    for (const roi of rois) {
      // Shape descriptors do not depend on the channel; compute them once.
      const shared = {};
      for (const channel of channels) {
        const key = rowKey(roi, channel, calibration);
        let row = next.get(key) ?? previous?.get(key) ?? measureRoi(roi, source, calibration, channel, shared);
        // Rows are read-only to their consumers, so an unchanged one is reused
        // as is: copying a measured row costs microseconds each, which adds up
        // over thousands of particle ROIs on every refresh.
        if (row.roiName !== roi.name || row.group !== roi.group) row = { ...row, roiName: roi.name, group: roi.group };
        next.set(key, row);
        rows.push(row);
      }
    }
    this.cache.set(source, next);
    this.rows = rows;
    if (!this.exactRun && this.inexact(source).length) this.exactTimer = setTimeout(() => { void this.measureExactly(); }, EDIT_PAUSE_MS);
    if (this.collecting && source.fileName && this.rows.length) {
      this.collected.set(source.fileName, { rows: this.rows.map(row => ({ ...row })),
        provenance: this.host.provenance(), extraColumns: this.host.extraColumns() });
    }
  }
  /** ROIs measured on a smaller level that are small enough to read. */
  private inexact(source: MeasurementSource): Roi[] {
    if (!source.readFull || !source.fullSize) return [];
    const size = source.fullSize;
    const ids = new Set(this.rows.filter(row => row.intensityReduction !== undefined).map(row => row.roiId));
    return this.host.getRois().filter(roi => {
      const reach = ids.has(roi.id) && !this.unread.has(roi) ? roiReach(roi, size) : null;
      return !!reach && reach.width * reach.height <= EXACT_MAX_PIXELS;
    });
  }
  /** Measure the stored pixels under ROIs so far measured on a smaller level. Resolves when all are. */
  measureExactly(): Promise<void> {
    clearTimeout(this.exactTimer);
    return this.exactRun ??= this.readInexact().finally(() => { this.exactRun = undefined; });
  }
  private async readInexact(): Promise<void> {
    for (;;) {
      const source = this.host.getSource();
      const rois = source ? this.inexact(source) : [];
      if (!source || !rois.length) return;
      const shown = performance.now();
      // The edits made meanwhile, and the ROIs left over, are taken up by the next round.
      for (const roi of rois) {
        await this.readRoi(roi, source);
        if (performance.now() - shown > EDIT_PAUSE_MS || this.host.getSource() !== source) break;
      }
      this.measure();
      this.host.changed();
    }
  }
  private async readRoi(roi: Roi, source: MeasurementSource): Promise<void> {
    const reach = roiReach(roi, source.fullSize!)!;
    const part = await source.readFull!(reach).catch((): null => null);
    if (!part) { this.unread.add(roi); return; }
    const calibration = this.host.getCalibration();
    const stored: MeasurementSource = { ...source, planar: undefined, data: undefined, ...part, fullSize: undefined, readFull: undefined };
    const within = roiWithin(roi, reach), shared = {}, rows = this.cache.get(source);
    for (const { channel } of this.rows.filter(row => row.roiId === roi.id)) {
      rows?.set(rowKey(roi, channel, calibration), rowOfImage(measureRoi(within, stored, calibration, channel, shared), reach, calibration));
    }
  }
  getRows(): MeasurementRow[] { return this.rows; }
  exportRows(): MeasurementRow[] { return this.collecting ? [...this.collected.values()].flatMap(item => item.rows) : this.rows; }
  snapshotFor(row: MeasurementRow): CollectedResult | undefined { return row.fileName ? this.collected.get(row.fileName) : undefined; }
}

/**
 * Everything a measured row depends on besides the source: channel, pixel
 * size and the ROI's geometry (name and group are copied fresh). Signed zero
 * and non-finite numbers are spelled out, as JSON would merge them. A raster
 * mask stands in by identity: ROI edits replace masks rather than writing
 * into them (brush strokes and merges build new arrays, undo deserializes).
 */
function rowKey(roi: Roi, channel: number, calibration: Calibration): string {
  return JSON.stringify([channel, calibration.pixelWidth, calibration.pixelHeight, roi], (key, value) => {
    if (key === 'name' || key === 'group') return undefined;
    if (value instanceof Uint8Array) return `#mask${maskId(value)}`;
    if (typeof value !== 'number') return value;
    return Object.is(value, -0) || !Number.isFinite(value) ? `#${Object.is(value, -0) ? '-0' : value}` : value;
  });
}

const maskIds = new WeakMap<Uint8Array, number>();
let nextMaskId = 0;
function maskId(mask: Uint8Array): number {
  let id = maskIds.get(mask);
  if (id === undefined) { id = nextMaskId++; maskIds.set(mask, id); }
  return id;
}
