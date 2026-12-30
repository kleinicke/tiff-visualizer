import { readRememberedLayouts, rememberLayout, type RememberedLayout } from '../shared/raw-layout.js';

/** Session-wide preferences and per-format overrides. A file's view is saved separately. */
interface Preferences {
  display?: Record<string, Record<string, unknown>>;
  shared?: {
    showScaleBar?: boolean;
    showColorBar?: boolean;
    showPatientSides?: boolean;
    scrollToZoom?: boolean;
    netcdfNorthUp?: boolean;
    keepPlaneRange?: boolean;
  };
  rawLayouts?: RememberedLayout[];
}
type Edit = (state: Preferences) => void;

const DISPLAY_KEYS = [
  'normalization', 'brightness', 'gamma', 'rgbAs24BitGrayscale', 'scale24BitFactor',
  'normalizedFloatMode', 'nanColor', 'colorPickerShowModified', 'scanBarcodes', 'displayColormap',
];

/** JetBrains gives each editor its own loopback origin. Merge changes into the
 *  IDE session without copying unrelated settings from a possibly stale tab. */
export function openIdeSession() {
  const seed = document.getElementById('scientific-ide-state');
  if (!seed) return;
  let initial: { document?: unknown; formats: Preferences; revision: number };
  try { initial = JSON.parse(seed.textContent || ''); }
  catch { return; }
  let version = `"${initial.revision}"`;
  let saved = initial.formats;
  const local = structuredClone(saved);
  const pending: Edit[] = [];
  let writing = false;

  async function save(changes: Edit[]) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = structuredClone(saved);
      for (const edit of changes) edit(next);
      const body = JSON.stringify(next);
      const response = await fetch('../state/formats', {
        method: 'PUT', headers: { 'If-Match': version }, body,
        keepalive: new Blob([body]).size < 64 * 1024,
      });
      const tag = response.headers.get('ETag');
      if (!tag || (!response.ok && response.status !== 412)) {
        throw new Error(`Session update returned ${response.status}`);
      }
      saved = response.ok ? next : await response.json();
      version = tag;
      if (response.ok) return;
    }
    throw new Error('Other editors kept updating the viewer preferences');
  }

  // Group synchronous changes, then keep writes in order within this editor.
  async function flush() {
    if (writing) return;
    writing = true;
    while (pending.length) {
      try { await save(pending.splice(0)); }
      catch (error) { console.warn('[Viewer settings]', error); }
    }
    writing = false;
  }
  function change(edit: Edit) {
    edit(local);
    if (!pending.length && !writing) queueMicrotask(flush);
    pending.push(edit);
  }

  let timer: number | undefined;
  let view: unknown;
  function saveView() {
    timer = undefined;
    const body = JSON.stringify(view);
    void fetch('../state/document', {
      method: 'PUT', body, keepalive: new Blob([body]).size < 64 * 1024,
    }).catch(() => undefined);
  }
  window.addEventListener('pagehide', () => {
    window.clearTimeout(timer);
    if (timer !== undefined) saveView();
    void flush();
  });

  return {
    document: initial.document,
    local,
    saveDocument(next: unknown) {
      view = next;
      window.clearTimeout(timer);
      timer = window.setTimeout(saveView, 250);
    },
    share(values: Preferences['shared']) {
      change(state => { state.shared = { ...state.shared, ...values }; });
    },
    remember(layout: RememberedLayout) {
      change(state => { state.rawLayouts = rememberLayout(readRememberedLayouts(state.rawLayouts), layout, layout.size); });
    },
    resetDisplay() {
      change(state => { delete state.display; });
    },
    display(format: string, previous: Record<string, unknown>, settings: Record<string, unknown>) {
      if (!format) return;
      const changes = DISPLAY_KEYS.filter(key => JSON.stringify(previous[key]) !== JSON.stringify(settings[key]));
      if (!changes.length) return;
      // Do not retain a source URL or let later adjustments mutate this change.
      const fields = structuredClone(Object.fromEntries(changes.map(key => [key, settings[key]])));
      change(state => {
        const display = state.display ??= {};
        display[format] = { ...display[format], ...fields };
      });
    },
  };
}
