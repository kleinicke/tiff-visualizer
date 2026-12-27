<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { DecayCurveView, DecayModel } from '../../media/modules/decay-panel';
  import { panelGestures } from '../panel-gestures';
  let { model }: { model: Writable<DecayModel> } = $props();
  const WIDTH = 300, HEIGHT = 150;
  let hovered = $state<number | null>(null);
  const bins = $derived(Math.max(1, ...$model.curves.map(curve => curve?.counts.length ?? 0)));
  const peaks = $derived($model.curves.map(curve => curve ? curve.counts.reduce((a, b) => Math.max(a, b), 0) : 0));
  // Each curve reaches the top at its own peak: a pixel holds a few photons,
  // the image millions. The bottom of the logarithmic axis is one photon of
  // the brighter curve, at most five decades down.
  const decades = $derived(Math.min(5, Math.max(1, Math.log10(Math.max(1, ...peaks)))));
  const binAt = (event: MouseEvent) => {
    const bounds = (event.currentTarget as Element).getBoundingClientRect();
    return Math.min(bins - 1, Math.max(0, Math.floor((event.clientX - bounds.left) / Math.max(1, bounds.width) * bins)));
  };
  const at = (bin: number) => (bin + 0.5) / bins * WIDTH;
  function height(count: number, peak: number) {
    const share = peak > 0 ? count / peak : 0;
    const up = $model.log ? (share > 0 ? Math.max(0, 1 + Math.log10(share) / decades) : 0) : Math.max(0, share);
    return HEIGHT - 2 - up * (HEIGHT - 6);
  }
  const path = (curve: DecayCurveView, peak: number) =>
    Array.from(curve.counts, (count, bin) => `${bin ? 'L' : 'M'}${at(bin).toFixed(1)} ${height(count, peak).toFixed(1)}`).join('');
  const time = (bin: number) => `${(bin * $model.binWidth).toFixed(2)} ns`;
</script>
<div class="histogram-overlay decay-panel" role="region" aria-label="Decay curve" style:display={$model.visible ? 'flex' : 'none'} use:panelGestures={'histogram-header'}>
  <div class="histogram-header" style:cursor="move">
    <div class="histogram-title">Decay Curve</div>
    <button class="histogram-button" title="Switch between a logarithmic and a linear count axis" onclick={() => $model.setLog(!$model.log)}>{$model.log ? 'Log' : 'Linear'}</button>
    <button class="histogram-button" title="Copy the curves as comma-separated values" onclick={() => $model.copy()}>Copy</button>
    <button class="histogram-close" title="Close decay curve" aria-label="Close decay curve" onclick={() => $model.close()}>×</button>
  </div>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (The T slider chooses the time bin from the keyboard.) -->
  <svg class="decay-plot" viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-label="Photon counts over time, each curve scaled to its peak"
    onmousemove={event => { hovered = binAt(event); }} onmouseleave={() => { hovered = null; }} onclick={event => $model.showBin(binAt(event))}>
    <title>Click to show the image at this time</title>
    {#if $model.shownBin !== null}<line class="decay-shown" x1={at($model.shownBin)} x2={at($model.shownBin)} y1="0" y2={HEIGHT} />{/if}
    {#if hovered !== null}<line class="decay-hovered" x1={at(hovered)} x2={at(hovered)} y1="0" y2={HEIGHT} />{/if}
    {#each $model.curves as curve, index}{#if curve}<path class="decay-{index}" d={path(curve, peaks[index])} />{/if}{/each}
  </svg>
  <div class="histogram-labels"><span>0 ns</span><span>{hovered !== null ? time(hovered) : $model.shownBin !== null ? time($model.shownBin) : ''}</span><span>{time(bins)}</span></div>
  <div class="histogram-stats">
    {#each $model.curves as curve, index}
      <div class="histogram-stat-line decay-legend">
        <span class="decay-key decay-key-{index}"></span>
        {#if curve}<span>{curve.label}</span><span class="decay-value">{hovered !== null ? `${(curve.counts[hovered] ?? 0).toLocaleString()} photons` : `${curve.photons.toLocaleString()} photons${curve.photons > 0 ? `, mean ${curve.mean.toFixed(2)} ns` : ''}`}</span>
        {:else}<span class="decay-value">{index === 0 ? 'Point at the image' : 'Reading…'}</span>{/if}
      </div>
    {/each}
    <div class="decay-status" role="status">{$model.status}</div>
  </div>
</div>

<style>
  .decay-panel { left: 20px; right: auto; }
  .decay-plot { display: block; width: 300px; height: 150px; margin: 12px 12px 4px; cursor: crosshair; background: var(--vscode-input-background, #80808018); border-radius: 3px; }
  path { fill: none; stroke-width: 1.25; vector-effect: non-scaling-stroke; }
  .decay-0 { stroke: var(--vscode-charts-orange, #d18616); }
  .decay-1 { stroke: var(--vscode-charts-blue, #3794ff); }
  .decay-shown { stroke: var(--vscode-editor-foreground, #ccc); }
  .decay-hovered { stroke: var(--vscode-editor-foreground, #ccc); opacity: .45; stroke-dasharray: 3 2; }
  .decay-legend { display: flex; align-items: center; gap: 6px; }
  .decay-value { margin-left: auto; font-variant-numeric: tabular-nums; }
  .decay-key { width: 10px; height: 3px; border-radius: 2px; }
  .decay-key-0 { background: var(--vscode-charts-orange, #d18616); }
  .decay-key-1 { background: var(--vscode-charts-blue, #3794ff); }
  .decay-status { min-height: 1.3em; opacity: .8; }
</style>
