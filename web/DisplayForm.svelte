<script lang="ts">
  let { kind, settings, zoom, isSingleChannelInteger, imageRange = null, canCenterOnZero = false, canSkipOutliers = false, submit, step = () => {}, colormaps = [], activeColormap = 'viridis', exportOptions = [], autoRanges = [], autoRange }: {
    kind: 'normalization' | 'gamma' | 'exposure' | 'zoom' | 'colormap' | 'decodeColormap' | 'export';
    settings: { normalization: { autoNormalize: boolean; gammaMode: boolean; min: number; max: number }; gamma: { in: number; out: number }; brightness: { offset: number }; normalizedFloatMode: boolean };
    zoom: number | 'fit'; isSingleChannelInteger: boolean;
    /** The image's own minimum and maximum, where a manual range can start from them. */
    imageRange?: { min: number; max: number } | null;
    /** Offer a range with zero in the middle; for images that hold negative values. */
    canCenterOnZero?: boolean;
    canSkipOutliers?: boolean;
    submit: (event: SubmitEvent) => void;
    /** Zoom one step in or out; the popover stays open for the next press. */
    step?: (direction: 'zoomIn' | 'zoomOut') => void;
    /** Design experiments `colormapPopover` and `exportFormatChoice`. */
    colormaps?: string[]; activeColormap?: string;
    exportOptions?: { format: string; compatible: boolean; label?: string; description?: string; detail?: string }[];
    /** Ranges the file suggests for Auto (shared/display-experiments.ts), and the one shown. */
    autoRanges?: { label: string; range?: { min: number; max: number } }[]; autoRange?: string;
  } = $props();
  function currentMode(): 'auto' | 'gamma' | 'manual' {
    return settings.normalization.autoNormalize ? 'auto' : settings.normalization.gammaMode ? 'gamma' : 'manual';
  }
  // The form is mounted anew each time its popover opens, so this starts from
  // the current settings. Typing a range selects Manual: in the other modes the
  // two fields are not used, and the entry would be dropped without a word.
  let mode = $state<'auto' | 'gamma' | 'manual' | 'centered' | 'robust'>(currentMode());
  // In auto mode the image is drawn over its own range, so a manual one starts there.
  function shownRange(): { min: number; max: number } {
    return settings.normalization.autoNormalize && imageRange ? imageRange : settings.normalization;
  }
  let minimum = $state<number | null>(shownRange().min);
  let maximum = $state<number | null>(shownRange().max);
</script>
<form class="web-control-form" onsubmit={submit}>
  {#if kind === 'normalization'}
    <fieldset><legend>Mode</legend>
      <label class="web-radio"><input type="radio" name="mode" value="auto" bind:group={mode}><span>Auto-normalize to the image minimum and maximum</span></label>
      <label class="web-radio"><input type="radio" name="mode" value="gamma" bind:group={mode}><span>Gamma and exposure mode using the complete sample range</span></label>
      <label class="web-radio"><input type="radio" name="mode" value="manual" bind:group={mode}><span>Manual display range</span></label>
      {#if canSkipOutliers}<label class="web-radio"><input type="radio" name="mode" value="robust" bind:group={mode}><span>Range without outliers: leave out the lowest and highest 0.1% of the pixels</span></label>{/if}
      {#if canCenterOnZero}<label class="web-radio"><input type="radio" name="mode" value="centered" bind:group={mode}><span>Range centered on zero, for differences and other signed data</span></label>{/if}
    </fieldset>
    {#if autoRanges.length}<label>Auto range <select name="autoRange" value={autoRange || autoRanges[0].label} onchange={() => mode = 'auto'}>{#each autoRanges as { label, range }}<option value={label}>{label}{#if range} [{range.min}, {range.max}]{/if}</option>{/each}</select></label>{/if}
    <label>Minimum <input name="minimum" type="number" step="any" bind:value={minimum} oninput={() => mode = 'manual'}></label>
    <label>Maximum <input name="maximum" type="number" step="any" bind:value={maximum} oninput={() => mode = 'manual'}></label>
    {#if isSingleChannelInteger}<label class="web-radio"><input name="normalizedFloat" type="checkbox" checked={settings.normalizedFloatMode}><span>Show unsigned integer values normalized to 0–1</span></label>{/if}
    <p class="web-control-note">Raw pixel values are preserved. These settings only change how the image is displayed.</p>
  {:else if kind === 'gamma'}
    <label>Source gamma <input name="gammaIn" type="number" min="0" step="any" value={settings.gamma.in}></label>
    <label>Target gamma <input name="gammaOut" type="number" min="0" step="any" value={settings.gamma.out}></label>
    <p class="web-control-note">2.2 is typical display gamma; 1.0 is linear.</p>
  {:else if kind === 'exposure'}
    <label>Exposure stops <input name="exposure" type="number" min="-16" max="16" step="0.1" value={settings.brightness.offset}></label>
    <p class="web-control-note">+1 EV doubles linear brightness; −1 EV halves it.</p>
  {:else if kind === 'colormap'}
    <label>Colormap <select name="colormap" value={activeColormap}>{#each colormaps as name}<option value={name}>{name}</option>{/each}<option value="none">none (remove)</option></select></label>
    <p class="web-control-note">Maps the single channel to colours for display. The samples are unchanged.</p>
  {:else if kind === 'decodeColormap'}
    <label>Colormap used by the image <select name="colormap" value="viridis">{#each colormaps as name}<option value={name}>{name}</option>{/each}</select></label>
    <label>Minimum decoded value <input name="minimum" type="number" step="any" value="0"></label>
    <label>Maximum decoded value <input name="maximum" type="number" step="any" value="1"></label>
    <label class="web-radio"><input name="logarithmic" type="checkbox"><span>Logarithmic value mapping</span></label>
    <label class="web-radio"><input name="inverted" type="checkbox"><span>Colormap runs in the opposite direction</span></label>
    <p class="web-control-note">Recovers one float value per pixel from a colour-mapped RGB image.</p>
  {:else if kind === 'export'}
    <fieldset><legend>Format</legend>
      {#each exportOptions as option, index}
        <label class="web-radio" title={option.detail || ''}><input type="radio" name="format" value={option.format} disabled={!option.compatible}
          checked={option.format === (exportOptions.find(entry => entry.format === 'png' && entry.compatible) || exportOptions.find(entry => entry.compatible))?.format}>
          <span>{option.label || option.format.toUpperCase()}{#if option.description} <small>{option.description}</small>{/if}</span></label>
      {/each}
    </fieldset>
    {#if exportOptions.length <= 1}<p class="web-control-note">Images stacked with Layers can also be written as OpenRaster, GIMP, Krita or Photoshop documents.</p>{/if}
  {:else}
    <div class="web-zoom-steps" role="group" aria-label="Zoom in steps">
      <button type="button" onclick={() => step('zoomOut')} title="Zoom out one step">− Zoom out</button>
      <button type="button" onclick={() => step('zoomIn')} title="Zoom in one step">+ Zoom in</button>
    </div>
    <label>Scale <select name="scale" value={zoom}><option value="fit">Whole image</option>{#each [0.1, 0.2, 0.5, 1, 2, 5, 10] as scale}<option value={scale}>{scale * 100}%</option>{/each}</select></label>
  {/if}
  <button class="web-control-submit" type="submit">Apply</button>
</form>
