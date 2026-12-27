<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { HistogramUi } from '../../media/modules/histogram-overlay';
  import { panelGestures } from '../panel-gestures';
  import HistogramHandles from './HistogramHandles.svelte';
  let { model }: { model: Writable<HistogramUi> } = $props();
  const host = $derived($model.host);
</script>
<div class="histogram-overlay" role="region" aria-label="Histogram" style:display="none" bind:this={host.overlay} use:panelGestures={{ headerClass: 'histogram-header', onDragEnd: () => { const position = host.getPosition(); if (position) host.vscode.postMessage({ type: 'histogramPositionChanged', position }); } }}>
  <div class="histogram-header" style:cursor="move">
    <div class="histogram-title">Histogram</div>
    {#if $model.handles}<button class="histogram-reset" style:visibility={$model.handles.manual ? 'visible' : 'hidden'} title="Go back to the automatic range" onclick={() => host.range.reset()}>Reset range</button>{/if}
    <button class="histogram-button" class:active={$model.highlighting} aria-pressed={$model.highlighting} title="Point at a bar to light up its pixels in the image" onclick={() => host.toggleHighlight()}>Find pixels</button>
    <button class="histogram-button histogram-scale" title="Toggle Linear/Sqrt scale" onclick={e => host.toggleScaleMode(e.currentTarget)}>Sqrt</button>
    <button class="histogram-close" title="Close histogram" aria-label="Close histogram" onclick={() => host.hide()}>×</button>
  </div>
  <!-- A handle covers the bars beside it, so with "Find pixels" on it counts as the plot until it is dragged. -->
  <div class="histogram-plot" role="presentation" onmouseleave={() => host.handleMouseLeave()} onmousemove={e => {
    if (e.target === host.canvas || ($model.highlighting && !e.buttons)) host.handleMouseMove(e);
    else if (host.hoveredBin >= 0) host.handleMouseLeave();
  }}>
  <canvas class="histogram-canvas" width="300" height="150" bind:this={host.canvas}></canvas>
  {#if $model.handles}<HistogramHandles range={host.range} handles={$model.handles} format={value => host.formatLimit(value)} />{/if}
  </div>
  <div class="histogram-labels">
    <span bind:this={host.minLabel}>0</span><span bind:this={host.maxLabel}>255</span>
  </div>
  <div class="histogram-stats" id="histogram-stats">
    <div class="histogram-stat-line">{#each $model.statsRows as row}<span class="histogram-stat-item" style:color={row.color}>{row.text}</span>{/each}</div>
    <div class="histogram-stat-line histogram-stat-nan" style:visibility={$model.nanCount > 0 ? 'visible' : 'hidden'}><span class="histogram-stat-item histogram-stat-nan">NaN/Inf: {$model.nanCount.toLocaleString()}</span></div>
  </div>
  <div class="histogram-tooltip" bind:this={host.tooltip}>
    <div><strong>{$model.tooltipTitle}</strong></div>
    {#each $model.tooltipRows as row}<div><span style:color={row.color}>{row.text}</span></div>{/each}
  </div>
</div>
