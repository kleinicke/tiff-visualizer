<script lang="ts">
  import type { HistogramRange, RangeEnd, RangeHandles } from '../../media/modules/histogram-range';
  let { range, handles, format }: { range: HistogramRange; handles: RangeHandles; format: (value: number) => string } = $props();
  /** A press that moves less than this is a click, not a drag. */
  const DRAG_THRESHOLD = 4;
  let layer: HTMLDivElement;
  let press: { end: RangeEnd; x: number; value: number } | null = null;
  let dragging = $state<RangeEnd | null>(null);
  const span = $derived(handles.axis.max - handles.axis.min || 1);
  const place = (value: number) => Math.max(0, Math.min(1, (value - handles.axis.min) / span)) * 100;
  const ends = $derived([
    { end: 'low' as const, value: handles.low, at: place(handles.low), label: 'Lowest value shown' },
    { end: 'high' as const, value: handles.high, at: place(handles.high), label: 'Highest value shown' },
  ]);

  function down(event: PointerEvent, end: RangeEnd, value: number) {
    if (event.button !== 0 || press) return;
    press = { end, x: event.clientX, value };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent) {
    if (!press) return;
    const distance = event.clientX - press.x;
    if (!dragging) {
      if (Math.abs(distance) < DRAG_THRESHOLD) return;
      dragging = press.end;
      range.begin();
    }
    range.move(press.end, press.value + distance / (layer.getBoundingClientRect().width || 1) * span);
  }
  function stop(cancel = false) {
    if (dragging) { if (cancel) range.cancel(); else range.end(); }
    press = null;
    dragging = null;
  }
  function key(event: KeyboardEvent, end: RangeEnd) {
    const direction = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0;
    if (!direction || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    range.step(end, direction * (event.shiftKey ? 0.1 : 0.01));
  }
</script>
<svelte:window onkeydowncapture={event => { if (dragging && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); stop(true); } }} />
<div class="histogram-handles" class:dragging={dragging !== null} bind:this={layer}>
  <div class="histogram-outside" style:left="-3px" style:width="calc({ends[0].at}% + 3px)"></div>
  <div class="histogram-outside" style:right="-3px" style:width="calc({100 - ends[1].at}% + 3px)"></div>
  {#each ends as { end, value, at, label } (end)}
    <div class="histogram-handle {end}" class:active={dragging === end} role="slider" tabindex="0" aria-label={label} aria-orientation="horizontal"
      aria-valuemin={handles.axis.min} aria-valuemax={handles.axis.max} aria-valuenow={value} aria-valuetext={format(value)}
      title="{label}: {format(value)}. Drag to change it, double-click to reset the range." style:left="{at}%"
      onpointerdown={event => down(event, end, value)} onpointermove={move} onpointerup={() => stop()} onpointercancel={() => stop(true)}
      onlostpointercapture={() => stop()} ondblclick={() => range.reset()} onkeydown={event => key(event, end)}></div>
  {/each}
</div>
