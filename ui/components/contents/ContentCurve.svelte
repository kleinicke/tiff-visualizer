<script lang="ts">
  import type { TableColumn } from '../../../media/modules/contents/contents-types';
  import type { TableSource } from '../../../media/modules/contents/table-source';
  import { curveOf, rowNear, traceCurve, type Curve } from '../../../media/modules/contents/curve-plot';
  import { colorBarTicks } from '../../../media/modules/color-bar';
  /** One column as a curve over the rows or another column, or the array in the selected row's cell. */
  let { table, columns, column, over, row, pick }: {
    table: TableSource; columns: TableColumn[]; column: number; over: number; row: number; pick: (row: number) => void;
  } = $props();

  const HEIGHT = 132;
  let width = $state(400);
  let canvas: HTMLCanvasElement | undefined = $state();
  let curve = $state.raw<Curve | null>(null);
  let status = $state('Reading…');
  let hovered = $state<number | null>(null);

  const described = $derived(columns[column]);
  const isArray = $derived(described.values !== 1);
  /** Arrays are drawn one row at a time. */
  const cellRow = $derived(isArray ? Math.max(0, row) : undefined);

  $effect(() => {
    const [y, x, cell] = [column, over, cellRow];
    let current = true;
    status = 'Reading…';
    Promise.all([table.column(y, cell), x >= 0 && cell === undefined ? table.column(x) : null]).then(([values, positions]) => {
      if (!current) return;
      curve = curveOf(values, positions);
      status = curve ? '' : 'Nothing to draw: there are no numbers here.';
    }, error => {
      if (!current) return;
      curve = null;
      status = error instanceof Error ? error.message : String(error);
    });
    return () => { current = false; };
  });

  $effect(() => {
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = HEIGHT * dpr;
    if (!curve) return;
    context.scale(dpr, dpr);
    // A little room, so that the line is not cut at the edges.
    context.translate(0, 3);
    context.beginPath();
    traceCurve(context, curve, width, HEIGHT - 6);
    context.strokeStyle = getComputedStyle(canvas).color;
    context.lineWidth = 1.5;
    context.lineJoin = 'round';
    context.stroke();
  });

  const ticksOf = (range: [number, number], count: number) => colorBarTicks(range[0], range[1], count);
  const yTicks = $derived(curve ? ticksOf(curve.yRange, 4) : []);
  const xTicks = $derived.by(() => {
    if (!curve) return [];
    const count = Math.max(2, Math.floor(width / 110));
    if (curve.x) return ticksOf(curve.xRange, count);
    // Rows and values are counted from 1.
    const [first, last] = [curve.xRange[0] + 1, curve.xRange[1] + 1];
    return ticksOf([first, last], count).map(({ position }) => ({ position, label: Math.round(first + position * (last - first)).toLocaleString() }));
  });
  const named = (each: TableColumn) => each.unit ? `${each.name} (${each.unit})` : each.name;
  const place = (at: number): { x: number; y: number } | null => {
    if (!curve || !Number.isFinite(curve.y[at])) return null;
    const x = curve.x ? curve.x[at] : at;
    return { x: (x - curve.xRange[0]) / (curve.xRange[1] - curve.xRange[0]) * width, y: 3 + (1 - (curve.y[at] - curve.yRange[0]) / (curve.yRange[1] - curve.yRange[0])) * (HEIGHT - 6) };
  };
  const marked = $derived(hovered ?? (isArray || row < 0 ? null : row));
  const point = $derived(marked === null ? null : place(marked));
  const number = (value: number) => Number.isFinite(value) ? String(Number(value.toPrecision(9))) : 'no value';
  const readout = $derived.by(() => {
    if (!curve || marked === null || marked >= curve.y.length) return '';
    const where = curve.x ? `${columns[over].name} ${number(curve.x[marked])}, row ${(marked + 1).toLocaleString()}` : `${isArray ? 'value' : 'row'} ${(marked + 1).toLocaleString()}`;
    return `${number(curve.y[marked])}${described.unit ? ` ${described.unit}` : ''} at ${where}`;
  });
  const rowAt = (event: MouseEvent) => curve && rowNear(curve, Math.max(0, Math.min(1, event.offsetX / width)));
</script>

<div class="curve">
  <div class="curve-title"><span>{named(described)}{isArray ? `, row ${(Math.max(0, row) + 1).toLocaleString()}` : ''}</span><span class="curve-readout" role="status">{status || readout}</span></div>
  <div class="curve-body">
    <div class="curve-labels" style:height="{HEIGHT}px">
      {#each yTicks as tick (tick.position)}<span style:top="{3 + (1 - tick.position) * (HEIGHT - 6)}px">{tick.label}</span>{/each}
    </div>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (The table below selects the same rows from the keyboard.) -->
    <div class="curve-plot" style:height="{HEIGHT}px" role="img" aria-label="{described.name} as a curve" bind:clientWidth={width}
      onmousemove={event => { hovered = rowAt(event); }} onmouseleave={() => { hovered = null; }} onclick={event => { const at = rowAt(event); if (at !== null) pick(at); }}>
      {#each yTicks as tick (tick.position)}<i style:top="{3 + (1 - tick.position) * (HEIGHT - 6)}px"></i>{/each}
      <canvas bind:this={canvas}></canvas>
      {#if point}<i class="curve-line" style:left="{point.x}px"></i><i class="curve-point" style:left="{point.x}px" style:top="{point.y}px"></i>{/if}
    </div>
  </div>
  <div class="curve-axis">
    {#each xTicks as tick, index (tick.position)}<span class:curve-first={index === 0} class:curve-last={index === xTicks.length - 1} style:left="{tick.position * width}px">{tick.label}</span>{/each}
  </div>
  <div class="curve-over">{isArray ? 'value' : over >= 0 ? named(columns[over]) : 'row number'}</div>
</div>

<style>
  .curve { flex: 0 0 auto; padding: 6px 12px 4px; border-bottom: 1px solid var(--vscode-panel-border, #3c3c3c); font-size: 11px; color: var(--vscode-descriptionForeground, #999999); }
  .curve-title { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 4px; }
  .curve-title > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .curve-title > span:first-child { color: var(--vscode-editor-foreground, #cccccc); font-weight: 600; }
  .curve-readout { font-variant-numeric: tabular-nums; }
  .curve-body { display: flex; }
  .curve-labels { position: relative; flex: 0 0 64px; }
  .curve-labels span { position: absolute; right: 6px; transform: translateY(-50%); font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .curve-plot { position: relative; flex: 1 1 0; min-width: 0; cursor: crosshair; color: var(--vscode-charts-blue, #3794ff); }
  .curve-plot canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  .curve-plot i { position: absolute; left: 0; right: 0; height: 1px; background: rgba(128, 128, 128, 0.22); pointer-events: none; }
  .curve-plot i.curve-line { top: 0; bottom: 0; right: auto; width: 1px; height: auto; background: rgba(128, 128, 128, 0.7); }
  .curve-plot i.curve-point { right: auto; width: 8px; height: 8px; margin: -4px 0 0 -4px; border-radius: 50%; background: currentColor; box-shadow: 0 0 0 2px var(--vscode-editor-background, #1e1e1e); }
  .curve-axis { position: relative; height: 14px; margin-left: 64px; }
  .curve-axis span { position: absolute; transform: translateX(-50%); font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .curve-axis .curve-first { transform: none; }
  .curve-axis .curve-last { transform: translateX(-100%); }
  .curve-over { text-align: center; margin-left: 64px; font-size: 10px; }
</style>
