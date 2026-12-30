<script lang="ts">
  import type { ContentWindowModel } from '../../../media/modules/contents/content-window';
  import type { MarkPlace } from '../../../media/modules/contents/contents-types';
  import type { TableSource } from '../../../media/modules/contents/table-source';
  import ContentCurve from './ContentCurve.svelte';
  /**
   * A table of any size: only the cells in view are in the page, and the rows
   * are read as they are scrolled to. A column can be drawn as a curve, and
   * rows that list objects of the picture can be marked in it.
   */
  let { model, table }: { model: ContentWindowModel; table: TableSource } = $props();

  const ROW_HEIGHT = 20;
  /** Browsers stop at about 16 million pixels; beyond this, the scrollbar covers several rows per pixel. */
  const MAX_SCROLL_HEIGHT = 8_000_000;
  const OVERSCAN = 6;

  let scroller: HTMLDivElement | undefined = $state();
  /** Width of a digit in the table's font. */
  const character = $derived.by(() => {
    const context = scroller && document.createElement('canvas').getContext('2d');
    if (!scroller || !context) return 7;
    context.font = getComputedStyle(scroller).font;
    return context.measureText('0').width || 7;
  });
  let width = $state(600);
  let height = $state(300);
  let scrollLeft = $state(0);
  /** First row in view; the scroll position follows it, or the other way round. */
  let top = $state(0);

  const columns = $derived((void model.version, table.columns));
  const total = $derived((void model.version, table.total));
  const numeric = $derived(columns.flatMap((column, index) => (column.numeric ? [index] : [])));
  const single = $derived(numeric.filter(index => columns[index].values === 1));
  const label = (index: number) => columns[index].name || `Column ${index + 1}`;

  const numberWidth = $derived(Math.max(4, String(total).length) * character + 16);
  /** Characters in the longest cell seen of each column; a column widens when a longer one comes into view. */
  let longest = $state.raw<number[]>([]);
  const widths = $derived(columns.map((column, index) => {
    const name = Math.max(column.name.length, column.unit.length) + (column.numeric ? 4 : 1);
    return Math.round(Math.min(280, Math.max(48, Math.max(name, longest[index] ?? 0) * character + 20)));
  }));
  const lefts = $derived.by(() => {
    const result = [0];
    for (const each of widths) result.push(result[result.length - 1] + each);
    return result;
  });
  const shownColumns = $derived.by(() => {
    const result: number[] = [];
    for (let index = 0; index < columns.length; index++) {
      if (lefts[index + 1] >= scrollLeft - 200 && lefts[index] <= scrollLeft + width + 200) result.push(index);
    }
    return result;
  });

  const fullHeight = $derived(total * ROW_HEIGHT);
  const scrollHeight = $derived(Math.min(fullHeight, MAX_SCROLL_HEIGHT));
  const visibleRows = $derived(Math.max(1, Math.floor((height - 2 * ROW_HEIGHT) / ROW_HEIGHT)));
  /** Rows per pixel of scrolling, less than one in all but huge tables. */
  const squeezed = $derived(fullHeight > scrollHeight);
  const first = $derived(Math.max(0, Math.floor(top) - (squeezed ? 0 : OVERSCAN)));
  const last = $derived(Math.min(total, Math.ceil(top) + visibleRows + OVERSCAN));
  const rows = $derived.by(() => {
    void model.version;
    return Array.from({ length: Math.max(0, last - first) }, (_unused, at) => ({ index: first + at, cells: table.row(first + at) }));
  });
  $effect(() => { if (total) table.want(first, last); });
  $effect(() => {
    const seen = columns.map((_column, index) => rows.reduce((most, { cells }) => Math.max(most, cells?.[index].length ?? 0), longest[index] ?? 0));
    if (seen.some((length, index) => length !== longest[index])) longest = seen;
  });

  const scrollRange = $derived(Math.max(1, scrollHeight - visibleRows * ROW_HEIGHT));
  function onScroll() {
    if (!scroller) return;
    scrollLeft = scroller.scrollLeft;
    top = squeezed ? scroller.scrollTop / scrollRange * Math.max(0, total - visibleRows) : scroller.scrollTop / ROW_HEIGHT;
  }
  function scrollToRow(row: number) {
    if (!scroller) return;
    if (row >= Math.ceil(top) && row < Math.floor(top) + visibleRows) return;
    const wanted = Math.max(0, Math.min(total - visibleRows, row - Math.floor(visibleRows / 2)));
    scroller.scrollTop = squeezed ? wanted / Math.max(1, total - visibleRows) * scrollRange : wanted * ROW_HEIGHT;
  }
  /** A squeezed table still moves by the row under the wheel. */
  function onWheel(event: WheelEvent) {
    if (!squeezed || !scroller || event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const wanted = Math.max(0, Math.min(total - visibleRows, top + event.deltaY / ROW_HEIGHT));
    scroller.scrollTop = wanted / Math.max(1, total - visibleRows) * scrollRange;
    top = wanted;
  }

  function select(row: number) { model.selectRow(Math.max(0, Math.min(total - 1, row))); }
  function onKey(event: KeyboardEvent) {
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: visibleRows, PageUp: -visibleRows, Home: -total, End: total };
    const step = steps[event.key];
    if (step === undefined || event.target !== event.currentTarget) return;
    event.preventDefault();
    event.stopPropagation();
    const row = Math.max(0, Math.min(total - 1, (model.selectedRow < 0 ? (step > 0 ? -1 : 0) : model.selectedRow) + step));
    select(row);
    scrollToRow(row);
  }
  function goTo(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const row = Math.round(Number(input.value)) - 1;
    if (input.value === '' || !Number.isFinite(row)) return;
    const wanted = Math.max(0, Math.min(total - 1, row));
    select(wanted);
    scrollToRow(wanted);
  }
  // A click on a mark in the picture shows its row.
  $effect(() => { if (model.reveal) scrollToRow(model.selectedRow); });

  // --- the curve of a column ---
  let curveColumn = $state(-1);
  let curveOver = $state(-1);
  let known = false;
  // A list of numbers is a curve first of all.
  $effect(() => {
    if (known || !columns.length) return;
    known = true;
    if (table.entry.kind === 'curve' && single.length) {
      curveColumn = single[single.length - 1];
      curveOver = single.length > 1 ? single[0] : -1;
    }
  });
  function drawColumn(index: number) { curveColumn = curveColumn === index ? -1 : index; if (curveOver === index) curveOver = -1; }

  // --- marks in the picture ---
  const { marked, place } = $derived(model);
  const guess = (): MarkPlace => ({ x: single[0], y: single[1], unit: model.fits ? 'from-1' : 'from-0' });
  const placeBy = (change: Partial<MarkPlace>) => model.mark({ ...(place ?? guess()), ...change });
</script>

{#if columns.length}
  <div class="metadata-panel-search-row content-toolbar">
    <span>{total.toLocaleString()} {total === 1 ? 'row' : 'rows'}</span>
    <label>Go to row <input class="metadata-panel-search content-go" type="number" min="1" max={total} onchange={goTo} /></label>
    {#if numeric.length}
      <label>Curve of
        <select class="metadata-panel-search" bind:value={curveColumn}>
          <option value={-1}>none</option>
          {#each numeric as index (index)}<option value={index}>{label(index)}</option>{/each}
        </select>
      </label>
    {/if}
    {#if curveColumn >= 0 && columns[curveColumn]?.values === 1 && single.length > 1}
      <label>over
        <select class="metadata-panel-search" bind:value={curveOver}>
          <option value={-1}>row number</option>
          {#each single as index (index)}{#if index !== curveColumn}<option value={index}>{label(index)}</option>{/if}{/each}
        </select>
      </label>
    {/if}
    {#if single.length > 1 && table.entry.kind === 'table'}
      <label class="content-check"><input type="checkbox" checked={marked} onchange={event => model.mark(event.currentTarget.checked ? place ?? guess() : null)} />Mark in the image</label>
      {#if marked && place}
        <span class="content-place">by
          <select class="metadata-panel-search" aria-label="Horizontal position" value={place.x} onchange={event => placeBy({ x: Number(event.currentTarget.value) })}>
            {#each single as index (index)}<option value={index}>{label(index)}</option>{/each}
          </select>
          <select class="metadata-panel-search" aria-label="Vertical position" value={place.y} onchange={event => placeBy({ y: Number(event.currentTarget.value) })}>
            {#each single as index (index)}<option value={index}>{label(index)}</option>{/each}
          </select>
          <select class="metadata-panel-search" aria-label="How positions are counted" value={place.unit} onchange={event => placeBy({ unit: event.currentTarget.value as MarkPlace['unit'] })}>
            <option value="from-1">pixels from 1</option>
            <option value="from-0">pixels from 0</option>
            {#if model.fits}<option value="sky">sky degrees</option>{/if}
          </select>
        </span>
      {/if}
    {/if}
  </div>
  {#if marked && model.marks}<div class="metadata-panel-empty content-note" role="status">{model.marks}</div>{/if}
  {#if curveColumn >= 0 && columns[curveColumn]}
    <ContentCurve {table} {columns} column={curveColumn} over={curveOver} row={model.selectedRow}
      pick={row => { if (columns[curveColumn].values === 1) { select(row); scrollToRow(row); } }} />
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (The rows are chosen with the arrow keys.) -->
  <div class="content-table" role="grid" aria-label={table.entry.name} aria-rowcount={total + 1} aria-colcount={columns.length} tabindex="0"
    bind:this={scroller} bind:clientWidth={width} bind:clientHeight={height} onscroll={onScroll} onwheel={onWheel} onkeydown={onKey}>
    <div class="content-sheet" style:width="{numberWidth + lefts[columns.length]}px" style:height="{scrollHeight + 2 * ROW_HEIGHT}px">
      <div class="content-head" role="row" style:height="{2 * ROW_HEIGHT}px">
        <span class="content-number" style:width="{numberWidth}px"></span>
        {#each shownColumns as index (index)}
          {@const column = columns[index]}
          <span class="content-cell" role="columnheader" style:left="{numberWidth + lefts[index]}px" style:width="{widths[index]}px" title={[column.name, column.type, column.unit && `in ${column.unit}`, column.description].filter(Boolean).join('\n')}>
            <span class="content-name"><b>{label(index)}</b><small>{column.unit}</small></span>
            {#if column.numeric}<button class="content-draw" class:content-drawn={curveColumn === index} aria-pressed={curveColumn === index} title="Draw as a curve" aria-label="Draw {label(index)} as a curve" onclick={() => drawColumn(index)}>∿</button>{/if}
          </span>
        {/each}
      </div>
      <div class="content-rows" style:transform={squeezed ? undefined : `translateY(${first * ROW_HEIGHT}px)`} class:content-stuck={squeezed} style:top={squeezed ? `${2 * ROW_HEIGHT}px` : undefined}>
        {#each rows as { index, cells } (index)}
          <!-- svelte-ignore a11y_click_events_have_key_events (The arrow keys select rows of the grid.) -->
          <div class="content-row" class:content-selected={index === model.selectedRow} role="row" aria-rowindex={index + 2} aria-selected={index === model.selectedRow} tabindex="-1" style:height="{ROW_HEIGHT}px" onclick={() => select(index)}>
            <span class="content-number" style:width="{numberWidth}px">{index + 1}</span>
            {#each shownColumns as column (column)}
              <span class="content-cell" class:content-figure={columns[column].numeric} role="gridcell" style:left="{numberWidth + lefts[column]}px" style:width="{widths[column]}px" title={cells?.[column]}>{cells ? cells[column] : '…'}</span>
            {/each}
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  .content-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 11px; }
  .content-toolbar label, .content-place { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
  .content-toolbar .metadata-panel-search { width: auto; max-width: 150px; }
  .content-toolbar .content-go { width: 72px; }
  .content-check input { margin: 0; }
  .content-note { padding: 4px 12px 0; }
  .content-table { flex: 1 1 0; min-height: 0; overflow: auto; overscroll-behavior: contain; outline-offset: -1px; font-family: var(--vscode-editor-font-family, 'Consolas', 'Monaco', monospace); font-size: 11px; }
  .content-table:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); }
  .content-sheet { position: relative; min-width: 100%; text-align: left; }
  .content-head { position: sticky; top: 0; z-index: 2; background: var(--vscode-sideBarSectionHeader-background, #252526); border-bottom: 1px solid var(--vscode-panel-border, #3c3c3c); box-sizing: border-box; }
  .content-rows.content-stuck { position: sticky; }
  .content-row { position: relative; cursor: pointer; }
  .content-row:nth-child(even) { background: rgba(128, 128, 128, 0.06); }
  .content-row:hover { background: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.16)); }
  .content-row.content-selected { background: var(--vscode-list-activeSelectionBackground, #04395e); color: var(--vscode-list-activeSelectionForeground, #ffffff); }
  .content-cell { position: absolute; top: 0; height: 100%; box-sizing: border-box; padding: 0 8px; line-height: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; user-select: text; }
  .content-figure { text-align: right; font-variant-numeric: tabular-nums; }
  .content-number { position: sticky; left: 0; z-index: 1; display: inline-block; height: 100%; box-sizing: border-box; padding: 0 8px; line-height: 20px; text-align: right; color: var(--vscode-descriptionForeground, #999999); background: var(--vscode-editor-background, #1e1e1e); }
  .content-head .content-cell { display: flex; align-items: flex-start; justify-content: space-between; gap: 2px; padding-right: 4px; border-left: 1px solid var(--vscode-panel-border, #3c3c3c); }
  .content-head .content-number { background: var(--vscode-sideBarSectionHeader-background, #252526); }
  .content-name { min-width: 0; display: flex; flex-direction: column; line-height: 18px; }
  .content-name b, .content-name small { overflow: hidden; text-overflow: ellipsis; }
  .content-name small { font-size: 10px; color: var(--vscode-descriptionForeground, #999999); }
  .content-draw { flex: 0 0 auto; border: none; border-radius: 3px; padding: 0 3px; line-height: 16px; background: transparent; color: inherit; opacity: 0.6; cursor: pointer; }
  .content-draw:hover, .content-draw:focus-visible { opacity: 1; background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.3)); }
  .content-drawn { opacity: 1; background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); }
</style>
