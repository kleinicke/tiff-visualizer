<script lang="ts">
  let { kind, settings, zoom, isSingleChannelInteger, imageRange = null, canCenterOnZero = false, canSkipOutliers = false, submit, step = () => {}, autoRanges = [], autoRange, colormaps = [], activeColormap = 'viridis', exportOptions = [], exportChoice = 0 }: {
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
    /** Ranges the file suggests for Auto (media/modules/auto-ranges.ts), and the one shown. */
    autoRanges?: { label: string; range?: { min: number; max: number } }[]; autoRange?: string;
    /** Colormaps offered by the colormap popovers, and the one in use. */
    colormaps?: { value: string; label: string }[]; activeColormap?: string;
    /** Formats the viewer can write for this view, each saying what it keeps, and the one chosen first. */
    exportOptions?: { format: string; colorBar?: boolean; compatible: boolean; label?: string; description?: string; detail?: string }[];
    exportChoice?: number;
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
    {#if autoRanges.length}<label>Auto range <select name="autoRange" value={autoRange || autoRanges[0].label} onchange={() => mode = 'auto'}>{#each autoRanges as { label, range }}<option value={label}>{label}{#if range} [{Number(range.min.toPrecision(6))}, {Number(range.max.toPrecision(6))}]{/if}</option>{/each}</select></label>{/if}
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
    <label>Colormap <select name="colormap" value={activeColormap}>{#each colormaps as { value, label }}<option {value}>{label}</option>{/each}<option value="none">None (remove the colormap)</option></select></label>
    <p class="web-control-note">Shows the single channel in colour. The sample values stay as they are.</p>
  {:else if kind === 'decodeColormap'}
    <label>Colormap used by the image <select name="colormap" value="viridis">{#each colormaps as { value, label }}<option {value}>{label}</option>{/each}</select></label>
    <label>Value at the start of the colormap <input name="minimum" type="number" step="any" value="0"></label>
    <label>Value at the end of the colormap <input name="maximum" type="number" step="any" value="1"></label>
    <label class="web-radio"><input name="logarithmic" type="checkbox"><span>Values grow logarithmically along the colormap</span></label>
    <label class="web-radio"><input name="inverted" type="checkbox"><span>The colormap runs in the opposite direction</span></label>
    <p class="web-control-note">Turns a colour-mapped RGB image back into one value per pixel.</p>
  {:else if kind === 'export'}
    <fieldset class="web-export-choices"><legend>Format</legend>
      {#each exportOptions as option, index}
        <label class="web-radio"><input type="radio" name="format" value={index} disabled={!option.compatible} checked={index === exportChoice}>
          <span><b>{option.label || option.format.toUpperCase()}</b>{#if option.description}<span class="web-export-summary">{option.description}</span>{/if}{#if option.detail}<small>{option.detail}</small>{/if}</span></label>
      {/each}
    </fieldset>
  {:else}
    <div class="web-zoom-steps" role="group" aria-label="Zoom in steps">
      <button type="button" onclick={() => step('zoomOut')} title="Zoom out one step">− Zoom out</button>
      <button type="button" onclick={() => step('zoomIn')} title="Zoom in one step">+ Zoom in</button>
    </div>
    <label>Scale <select name="scale" value={zoom}><option value="fit">Whole image</option>{#each [0.1, 0.2, 0.5, 1, 2, 5, 10] as scale}<option value={scale}>{scale * 100}%</option>{/each}</select></label>
  {/if}
  <button class="web-control-submit" type="submit">{kind === 'export' ? 'Export' : 'Apply'}</button>
</form>
