<script lang="ts">
  import type { MeasurePanel, MeasureModel } from '../../media/modules/measure-panel';
  import Section from './MeasureSection.svelte';
  let { panel, viewData }: { panel: MeasurePanel; viewData: MeasureModel['tools'] } = $props();
  const manager = $derived(panel.host.manager);
</script>
<Section title={`ROIs (${viewData.rois.length})`}>
  {#if !viewData.rois.length}<div class="measure-note">No ROIs yet. Pick a tool and draw on the image, or import an ImageJ ROI set below.</div>
  {:else}<div class="measure-roi-list">{#each viewData.rois as roi (roi.id)}
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events (The name input and delete button remain keyboard accessible.) -->
    <div class="measure-roi-row" class:selected={viewData.selectedIds.has(roi.id)} onmouseenter={() => panel.host.overlay.setHoveredRoi(roi.id)} onmouseleave={() => panel.host.overlay.setHoveredRoi(null)} onclick={event => { if ((event.target as HTMLElement).tagName !== 'INPUT') panel.selectRoi(roi.id, event); }}>
      <span class="measure-roi-swatch" style:background={roi.color || '#ffd400'}></span>
      <input class="measure-roi-name" aria-label="ROI name" value={roi.name} onchange={e => manager.rename(roi.id, e.currentTarget.value.trim() || roi.name)} onkeydown={e => e.stopPropagation()}>
      <span class="measure-roi-kind">{roi.kind}</span><button class="measure-roi-remove" title="Delete this ROI" onclick={e => { e.stopPropagation(); manager.remove([roi.id]); }}>×</button>
    </div>
  {/each}</div>{/if}
</Section>
{#if viewData.stored}{@const stored = viewData.stored}
<Section title="Stored in the file">
  {#if stored.rois}<div class="measure-button-row"><button class="measure-button" onclick={() => panel.storedRegions.addRois()}>Add {stored.rois} {stored.rois === 1 ? 'region' : 'regions'}</button></div>{/if}
  {#each stored.layers as layer, index}<div class="measure-roi-row measure-stored-layer">
    <span class="measure-roi-swatch" style:background={layer.color}></span>
    <label class="measure-stored-name" title={layer.error || 'Draw this binary layer over the image'}><input type="checkbox" checked={layer.shown} disabled={!!layer.error} onchange={() => panel.storedRegions.toggleLayer(index)}> {layer.name}</label>
    <span class="measure-roi-kind">{layer.error ? 'not readable' : `${layer.count} ${layer.count === 1 ? 'object' : 'objects'}`}</span>
    <button class="measure-button" disabled={!layer.count} title="Add each object of this plane as an ROI" onclick={() => panel.storedRegions.addLayer(index)}>Add as ROIs</button>
  </div>{/each}
</Section>{/if}
<Section title="Edit"><div class="measure-button-row">
  <button class="measure-button" disabled={!viewData.canUndo} onclick={() => manager.undo()}>Undo</button><button class="measure-button" disabled={!viewData.canRedo} onclick={() => manager.redo()}>Redo</button>
  <button class="measure-button" disabled={!viewData.selectedIds.size} onclick={() => manager.remove(manager.selectedIds())}>Delete selected</button>
  <button class="measure-button" disabled={!viewData.rois.length} onclick={() => manager.renumber()}>Renumber</button><button class="measure-button" disabled={!viewData.rois.length} onclick={() => manager.clear()}>Clear all</button>
</div></Section>
<Section title="Store and exchange"><div class="measure-button-row">
  <button class="measure-button" disabled={!viewData.rois.length} onclick={() => panel.saveSidecar()}>Save ROIs</button><button class="measure-button" onclick={() => panel.host.requestImport('sidecar')}>Load ROIs</button>
  <button class="measure-button" onclick={() => panel.host.requestImport('imagej')}>Import ImageJ…</button><button class="measure-button" disabled={!viewData.rois.length} onclick={() => panel.exportImageJ()}>Export ImageJ</button>
</div><div class="measure-note">ROIs are saved as a readable JSON file next to the image, so they diff in review and can be edited by hand. ImageJ .roi / RoiSet.zip is supported for exchange.</div></Section>
