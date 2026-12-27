<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { MeasureModel, MeasureTab } from '../../media/modules/measure-panel';
  import { panelGestures } from '../panel-gestures';
  import MeasureTools from './MeasureTools.svelte';
  import MeasureRois from './MeasureRois.svelte';
  import MeasureScale from './MeasureScale.svelte';
  import MeasureResults from './MeasureResults.svelte';
  import MeasureSegment from './MeasureSegment.svelte';
  let { model }: { model: Writable<MeasureModel> } = $props();
  const tabs: [MeasureTab,string][] = [['tools','Tools'],['rois','ROIs'],['results','Results'],['segment','Segment'],['setup','Scale']];
  /** Left/Right (and Home/End) move between the sections, as in any tab strip. */
  function tabKey(event: KeyboardEvent) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    const buttons = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + step + buttons.length) % buttons.length;
    event.preventDefault();
    event.stopPropagation();
    $model.panel.setTab(tabs[next][0]);
    buttons[next].focus();
  }
</script>
<div class="measure-panel" role="region" aria-label="Measure" style:display={$model.visible ? 'flex' : 'none'} bind:this={$model.panel.overlayRoot} use:panelGestures={'measure-header'}>
  <div class="measure-header" style:cursor="move"><div class="measure-title">Measure</div><div class="measure-spacer"></div>
    <button class="measure-chip" class:active={$model.maskVisible} aria-pressed={$model.maskVisible} title="Show the threshold over the image (M)" onclick={$model.toggleMask}>Mask</button>
    <button class="measure-chip" class:active={$model.roisVisible} aria-pressed={$model.roisVisible} title="Show the ROI outlines (O). Hiding them does not delete anything." onclick={$model.toggleRois}>ROIs</button>
    <button class="measure-close" title="Close the measure panel" aria-label="Close the measure panel" onclick={() => $model.panel.hide()}>×</button>
  </div>
  <!-- svelte-ignore a11y_interactive_supports_focus (Focus stays on the tab buttons; the strip only routes their arrow keys.) -->
  <div class="measure-tabs" role="tablist" aria-label="Measure sections" onkeydown={tabKey}>{#each tabs as [id,label]}<button class="measure-tab" role="tab" aria-selected={$model.tab === id} class:active={$model.tab === id} onclick={() => $model.panel.setTab(id)}>{label}</button>{/each}</div>
  <div class="measure-body" bind:this={$model.panel.body}>
    {#if $model.tab === 'tools'}<MeasureTools panel={$model.panel} viewData={$model.tools} />
    {:else if $model.tab === 'rois'}<MeasureRois panel={$model.panel} viewData={$model.tools} />
    {:else if $model.tab === 'setup'}<MeasureScale panel={$model.panel} viewData={$model.tools} />
    {:else if $model.tab === 'results'}<MeasureResults panel={$model.panel} viewData={$model.results!} />
    {:else}<MeasureSegment panel={$model.panel} viewData={$model.segment!} />{/if}
  </div>
  <div class="measure-hint">{$model.hint}</div>
</div>
