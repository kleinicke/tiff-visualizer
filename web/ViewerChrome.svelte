<script lang="ts">
  // The website offers its own next steps on the error view; an IDE owns
  // opening files and stays free of external links.
  let { site = false }: { site?: boolean } = $props();
</script>
{#snippet statusBar()}
  <footer class="web-status-bar" id="web-status-bar" aria-label="Image status and display controls">
    <span class="web-status-readout" id="web-status-size" title="Image size; hover over the image to read pixel coordinates and values">—</span>
    <button type="button" id="web-status-options" data-status-action="options" title="Show all image actions">Options</button>
    <span class="web-status-separator" aria-hidden="true"></span>
    <button type="button" id="web-status-layers" data-status-action="layers" title="Add images as layers">Layers</button>
    <span class="web-status-separator" aria-hidden="true"></span>
    <button type="button" id="web-status-exposure" data-status-action="exposure" title="Click to set exposure compensation in stops">Exposure: +0.0 EV</button>
    <button type="button" id="web-status-gamma" data-status-action="gamma" title="Click to set gamma correction">γ: 2.2→2.2</button>
    <button type="button" id="web-status-normalization" data-status-action="normalization" title="Click to change how sample values map to brightness">Auto-Norm</button>
    <button type="button" id="web-status-zoom" data-status-action="zoom" title="Click to choose a zoom level">Whole Image</button>
    <span class="web-status-readout web-status-bytes" id="web-status-bytes" title="File size">—</span>
  </footer>
{/snippet}

{#if site}
  <!-- The legal links stay on the page at all times, never only in a menu. -->
  <div class="web-bottom-bar">
    <nav class="web-legal-nav" aria-label="Legal links">
      <a href="https://f-kleinicke.de/impressum.html">Impressum</a>
      <a href="https://f-kleinicke.de/datenschutz.html">Datenschutz</a>
    </nav>
    {@render statusBar()}
  </div>
{:else}
  {@render statusBar()}
{/if}
  <div class="web-control-popover" id="web-control-popover" role="dialog" aria-modal="false" aria-labelledby="web-control-title" hidden>
    <div class="web-control-heading">
      <strong id="web-control-title">Display settings</strong>
    </div>
    <div id="web-control-content"></div>
  </div>
  <div class="loading-indicator" aria-label="Loading image"></div>
  <div class="image-load-error" role="alert">
    <p>The image could not be displayed.</p>
    <div class="image-load-error-actions">
      {#if site}<button type="button" data-web-action="open">Open another file</button>{/if}
      <button type="button" data-open-raw hidden>Open as raw data…</button>
      <button type="button" data-web-action="copy-load-error">Copy message</button>
      {#if site}<a href="https://github.com/kleinicke/tiff-visualizer/blob/main/docs/formats.md" target="_blank" rel="noreferrer">Supported formats</a>{/if}
    </div>
  </div>
  <!-- Opened by the buttons above; as invisible tab stops they would only lose the focus ring. -->
  <input id="web-file-input" class="web-file-input" type="file" multiple tabindex="-1" aria-hidden="true">
  <input id="web-import-input" class="web-file-input" type="file" tabindex="-1" aria-hidden="true">

