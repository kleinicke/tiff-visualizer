<script lang="ts">
  import { TOOLS, type MeasurePanel, type MeasureModel } from '../../media/modules/measure-panel';
  import { isLineKind, type LineRoi, type Roi } from '../../media/modules/measure/types';
  import Section from './MeasureSection.svelte';
  import Field from './MeasureField.svelte';
  let { panel, viewData }: { panel: MeasurePanel; viewData: MeasureModel['tools'] } = $props();
  const overlay = $derived(panel.host.overlay);
  const selected = $derived(viewData.selected);
  const line = $derived(selected.find(roi => isLineKind(roi.kind)) as LineRoi | undefined);
  const plotted = $derived(viewData.axisProfile && selected.length === 1 && viewData.axisProfile.roiId === selected[0].id ? viewData.axisProfile : null);
  /** Repaints for a new value and for another position on screen. */
  function axisProfile(canvas: HTMLCanvasElement, _shown: unknown) { const paint = () => panel.paintAxisProfile(canvas); paint(); return { update: paint }; }
  function profile(canvas: HTMLCanvasElement, roi: LineRoi) { const paint = (value: LineRoi) => panel.paintProfile(canvas, value); paint(roi); return { update: paint }; }
</script>
<Section title="Tool"><div class="measure-tool-grid">{#each TOOLS as tool}<button class="measure-tool" class:active={viewData.tool===tool.id} title={tool.key?`${tool.label} (${tool.key})`:tool.label} onclick={()=>{overlay.setTool(tool.id);panel.render();}}>{tool.label}</button>{/each}</div></Section>
{#if viewData.tool==='wand'}<Section title="Wand">
  <Field type="checkbox" label="Choose tolerance automatically" value={viewData.wandTolerance===null} change={checked=>{overlay.setWandTolerance(checked?null:1);panel.render();}} title="Sweeps the tolerance and keeps the value at which the region stops growing — the object boundary — instead of asking you to guess one." />
  {#if viewData.wandTolerance!==null}<Field label="Tolerance" value={viewData.wandTolerance??1} min={0} change={value=>overlay.setWandTolerance(value)} />{/if}
  <div class="measure-note">Hover to preview, scroll to adjust, Shift-click to merge into the selected object.</div>
</Section>{/if}
{#if viewData.tool==='brush'}<Section title="Brush"><Field label="Radius (px)" value={viewData.brushRadius} min={1} step="1" change={value=>overlay.setBrushRadius(value)} /><div class="measure-note">Paints into the selected object. Alt-drag erases, scroll resizes.</div></Section>{/if}
<Section title="Overlay"><Field type="checkbox" label="Show all ROI names" value={false} change={value=>overlay.setShowLabels(value)} title="Off by default: only the object you point at or have selected is named, so a segmented field stays readable." /><div class="measure-note">Mask and ROIs toggle from the header, or with M and O. The scale bar toggles from the image right-click menu. Hold H to hide everything and look at the raw image.</div></Section>
{#if line}<Section title={`Profile — ${line.name}`}>{#if viewData.reduced}<div class="measure-note">Values come from the smaller version of the image on screen.</div>{/if}
  {#if viewData.hasSource}<canvas class="measure-profile" width="460" height="150" use:profile={line}></canvas><div class="measure-row"><Field label="Line width (px)" value={line.lineWidth||1} min={1} step="1" change={value=>panel.host.manager.update(line!.id,current=>({...current,lineWidth:Math.max(1,Math.round(value))} as Roi))} /></div><button class="measure-button" onclick={()=>panel.exportProfile(line!)}>Export profile as CSV</button>
  {:else}<div class="measure-note">No image loaded.</div>{/if}
</Section>
{:else if selected.length===1}<Section title={selected[0].name}>{#if panel.results.rows.some(row=>row.roiId===selected[0].id)}<div class="measure-quick-stats">{#each panel.quickStats(selected[0]) as [label,value]}<div class="measure-quick-label">{label}</div><div class="measure-quick-value">{value}</div>{/each}</div>{:else}<div class="measure-note">Not measurable on this image.</div>{/if}</Section>{/if}
{#if selected.length===1 && viewData.hasSource && viewData.axes.length}<Section title={`${selected[0].name} along the sliders`}>
  {#if viewData.measuringAxis}
    <div class="measure-note" role="status">Measuring {viewData.axisProfile?.axisLabel} {viewData.axisProfile?.done} / {viewData.axisProfile?.size}</div>
    <button class="measure-button" onclick={()=>panel.axisProfiler.cancel()}>Stop</button>
  {:else}
    <div class="measure-row">{#each viewData.axes as axis (axis.key)}<button class="measure-button" title={`Step through all ${axis.size} positions and plot the mean under the ROI`} onclick={()=>panel.axisProfiler.start(selected[0], axis.key)}>Plot along {axis.label}</button>{/each}</div>
  {/if}
  {#if plotted}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <canvas class="measure-profile measure-axis-profile" width="460" height="150" aria-label={`Mean of ${plotted.roiName} along ${plotted.axisLabel}`} title="Click to show a position" onclick={event=>panel.goToAxisProfile(event.currentTarget, event.clientX)} use:axisProfile={[plotted, viewData.axes]}></canvas>
    {#if !viewData.measuringAxis}<button class="measure-button" onclick={()=>panel.exportAxisProfile()}>Export plot as CSV</button>{/if}
  {/if}
</Section>{/if}
