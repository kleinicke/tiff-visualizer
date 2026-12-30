<script lang="ts">
  import type { TagEntry } from '../../media/modules/tiff-tag-utils';
  import { opensAsDocument } from '../../media/modules/contents/document-kind';

  /**
   * One group of metadata tags: a flat list for most formats, a collapsible
   * tree where rows carry `depth` (DICOM sequences and items). Long lists are
   * virtualized so a header of tens of thousands of elements scrolls freely;
   * only the rows in view are in the DOM.
   *
   * Clicking a value row opens it to its full value, wrapped and selectable.
   * A row whose value the reader shortened (`loadFull`) fetches the rest
   * then. Opened rows are measured, so the virtual list keeps exact offsets.
   *
   * A row with `open` does that instead, and its triangle opens what is below
   * it. `active` is the row of the part on screen. `fill` makes a long list as
   * high as its container. `read` opens a value that is an XML or JSON document.
   */
  let { tags, query = '', active = -1, fill = false, read }: {
    tags: TagEntry[]; query?: string; active?: number; fill?: boolean; read?: (title: string, text: string) => void;
  } = $props();

  const ROW_HEIGHT = 20;
  /** Height assumed for an opened row until it has been measured. */
  const OPENED_ESTIMATE = ROW_HEIGHT * 4;
  /** Lists up to this length render whole, without their own scroll box. */
  const PLAIN_LIMIT = 150;
  const VIEW_HEIGHT = 360;
  let room = $state(VIEW_HEIGHT);
  const viewHeight = $derived(fill ? room : VIEW_HEIGHT);
  const OVERSCAN_PX = ROW_HEIGHT * 10;

  let collapsed = $state(new Set<number>());
  let expanded = $state(new Set<number>());
  /** Value rows opened to their full value. */
  let opened = $state(new Set<number>());
  /** Measured heights of opened rows. */
  let heights = $state(new Map<number, number>());
  /**
   * Full values fetched for shortened rows, or the fetch error, keyed by the
   * row object: a new file brings new objects, so nothing stale is shown.
   */
  let fullValues = $state(new Map<TagEntry, { text?: string; error?: string }>());
  let scrollTop = $state(0);
  let viewport: HTMLDivElement | undefined = $state();
  let copied = $state(-1);
  let copyTimer: ReturnType<typeof setTimeout>;

  const isTree = $derived(tags.some(tag => (tag.depth ?? 0) > 0 || tag.kind === 'sequence'));
  /** Index of each row's parent row, or -1. */
  const parents = $derived.by(() => {
    const result = new Int32Array(tags.length).fill(-1);
    const stack: number[] = [];
    tags.forEach((tag, index) => {
      const depth = tag.depth ?? 0;
      stack.length = Math.min(stack.length, depth);
      result[index] = depth > 0 ? (stack[depth - 1] ?? -1) : -1;
      stack[depth] = index;
    });
    return result;
  });
  /** Index just past each row's last descendant. */
  const subtreeEnds = $derived.by(() => {
    const ends = new Int32Array(tags.length);
    for (let index = 0; index < tags.length; index++) {
      const depth = tags[index].depth ?? 0;
      let end = index + 1;
      while (end < tags.length && (tags[end].depth ?? 0) > depth) end++;
      ends[index] = end;
    }
    return ends;
  });
  const haystacks = $derived(tags.map(tag => `${tag.id ?? ''} ${tag.name} ${tag.vr ?? ''} ${tag.value}`.toLowerCase()));
  const needle = $derived(query.trim().toLowerCase());
  /**
   * Changes when the list shows something else, not when the panel merely
   * refreshes (a display change re-renders it with equal rows). Long lists
   * come from a cached header whose row objects persist per file.
   */
  const listKey = $derived<unknown>(tags.length > 200 ? tags[0] : tags.map(tag => `${tag.id ?? ''}\u0001${tag.name}`).join('\u0002'));

  const isContainer = (tag: TagEntry) => tag.kind === 'sequence' || tag.kind === 'item';

  /** Containers start collapsed below the top level, so a 5,000-item sequence stays one row. */
  function isOpen(index: number): boolean {
    const tag = tags[index];
    if (!isContainer(tag)) return true;
    if (collapsed.has(index)) return false;
    if (expanded.has(index)) return true;
    if (tag.startsOpen !== undefined) return tag.startsOpen;
    return tag.kind === 'item' ? false : (tag.depth ?? 0) === 0 && subtreeEnds[index] - index <= 60;
  }

  const visible = $derived.by(() => {
    const rows: number[] = [];
    if (needle) {
      const keep = new Uint8Array(tags.length);
      for (let index = 0; index < tags.length; index++) {
        if (!haystacks[index].includes(needle)) continue;
        // A matching sequence or item brings its contents along.
        const end = isContainer(tags[index]) ? subtreeEnds[index] : index + 1;
        keep.fill(1, index, end);
        for (let parent = parents[index]; parent >= 0 && !keep[parent]; parent = parents[parent]) keep[parent] = 1;
      }
      for (let index = 0; index < tags.length; index++) if (keep[index]) rows.push(index);
      return rows;
    }
    for (let index = 0; index < tags.length; index++) {
      rows.push(index);
      if (!isOpen(index)) index = subtreeEnds[index] - 1;
    }
    return rows;
  });
  const matchCount = $derived(needle ? haystacks.reduce((count, text) => count + (text.includes(needle) ? 1 : 0), 0) : tags.length);
  const virtual = $derived(visible.length > PLAIN_LIMIT);
  /** Top offset of each visible row, plus the total height at the end. */
  const offsets = $derived.by(() => {
    const result = new Float64Array(visible.length + 1);
    for (let position = 0; position < visible.length; position++) {
      const index = visible[position];
      result[position + 1] = result[position] + (opened.has(index) ? (heights.get(index) ?? OPENED_ESTIMATE) : ROW_HEIGHT);
    }
    return result;
  });
  /** First visible position whose bottom edge is below `y`. */
  function positionAt(y: number): number {
    let low = 0;
    let high = visible.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (offsets[middle + 1] <= y) low = middle + 1; else high = middle;
    }
    return low;
  }
  const first = $derived(virtual ? positionAt(scrollTop - OVERSCAN_PX) : 0);
  const last = $derived(virtual ? Math.min(visible.length, positionAt(scrollTop + viewHeight + OVERSCAN_PX) + 1) : visible.length);
  const shown = $derived(visible.slice(first, last));

  function toggle(index: number) {
    const open = isOpen(index);
    const nextCollapsed = new Set(collapsed);
    const nextExpanded = new Set(expanded);
    if (open) { nextCollapsed.add(index); nextExpanded.delete(index); }
    else { nextExpanded.add(index); nextCollapsed.delete(index); }
    collapsed = nextCollapsed;
    expanded = nextExpanded;
  }

  function setAll(open: boolean) {
    const containers = tags.flatMap((tag, index) => (isContainer(tag) ? [index] : []));
    collapsed = open ? new Set() : new Set(containers);
    expanded = open ? new Set(containers) : new Set();
  }

  async function fullValue(index: number): Promise<string> {
    const tag = tags[index];
    if (!tag.loadFull) return tag.value;
    const known = fullValues.get(tag);
    if (known?.text !== undefined) return known.text;
    const text = await tag.loadFull();
    fullValues = new Map(fullValues).set(tag, { text });
    return text;
  }

  function toggleValue(index: number) {
    const next = new Set(opened);
    if (next.has(index)) { next.delete(index); }
    else {
      next.add(index);
      const tag = tags[index];
      if (tag.loadFull && !fullValues.has(tag)) {
        fullValue(index).catch(error => {
          fullValues = new Map(fullValues).set(tag, { error: String(error?.message || error) });
        });
      }
    }
    opened = next;
  }

  function activate(index: number) {
    const action = tags[index].open;
    if (action) action.run();
    else if (isContainer(tags[index])) { if (!needle) toggle(index); }
    else toggleValue(index);
  }

  async function copy(index: number) {
    const tag = tags[index];
    try {
      const value = await fullValue(index);
      await navigator.clipboard.writeText(tag.id ? `${tag.id} ${tag.name}: ${value}` : `${tag.name}: ${value}`);
      copied = index;
    } catch { copied = -1; }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => (copied = -1), 1200);
  }

  function onKey(event: KeyboardEvent, index: number) {
    if (event.target !== event.currentTarget) return;
    const container = isContainer(tags[index]);
    const open = container ? isOpen(index) : opened.has(index);
    if (container && tags[index].open && event.key.startsWith('Arrow') && (event.key === 'ArrowRight' ? !open : event.key === 'ArrowLeft' && open)) {
      event.preventDefault();
      if (!needle) toggle(index);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ' || (event.key === 'ArrowRight' && !open) || (event.key === 'ArrowLeft' && open)) {
      event.preventDefault();
      activate(index);
    }
  }

  /** Record an opened row's rendered height for the virtual offsets. */
  function measure(node: HTMLElement, index: number) {
    let current = index;
    const observer = new ResizeObserver(() => {
      const height = node.offsetHeight;
      if (opened.has(current) && heights.get(current) !== height) heights = new Map(heights).set(current, height);
    });
    observer.observe(node);
    return { update(next: number) { current = next; }, destroy() { observer.disconnect(); } };
  }

  // A new list or a new query starts at the top.
  $effect(() => {
    void listKey; void needle;
    scrollTop = 0;
    if (viewport) viewport.scrollTop = 0;
  });
  // A new list closes every opened value.
  $effect(() => {
    void listKey;
    opened = new Set();
    heights = new Map();
    fullValues = new Map();
  });
</script>

{#snippet row(index: number)}
  {@const tag = tags[index]}
  {@const container = isContainer(tag)}
  {@const open = container ? (needle ? true : isOpen(index)) : opened.has(index)}
  {@const full = fullValues.get(tag)}
  <div class="tag-tree-entry" use:measure={index}>
    <!-- The role is treeitem or button, both interactive; the check cannot see a dynamic role. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="metadata-panel-row tag-tree-row"
      class:tag-tree-private={tag.private}
      class:tag-tree-item={tag.kind === 'item'}
      class:tag-tree-opened={!container && open}
      class:tag-tree-active={index === active}
      class:tag-tree-action={tag.open}
      style:padding-left="{(tag.depth ?? 0) * 12}px"
      style:height="{ROW_HEIGHT}px"
      role={isTree ? 'treeitem' : 'button'}
      aria-level={isTree ? (tag.depth ?? 0) + 1 : undefined}
      aria-expanded={open}
      aria-selected={isTree ? false : undefined}
      tabindex="0"
      aria-current={index === active ? 'true' : undefined}
      title={tag.open ? tag.open.hint : container ? undefined : (open ? 'Click to close' : 'Click to show the full value')}
      onclick={() => activate(index)}
      onkeydown={(event: KeyboardEvent) => onKey(event, index)}
    >
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (The arrow keys open and close the row.) -->
      {#if isTree}<span class="tag-tree-twisty" aria-hidden="true" onclick={event => { if (container && tag.open) { event.stopPropagation(); if (!needle) toggle(index); } }}>{container ? (open ? '▾' : '▸') : ''}</span>{/if}
      {#if tag.id && tag.kind !== 'item'}<span class="tag-tree-id">{tag.id}</span>{/if}
      <span class="metadata-panel-row-name">{tag.name}</span>
      {#if tag.vr && tag.kind !== 'item'}<span class="tag-tree-vr">{tag.vr}</span>{/if}
      <span class="metadata-panel-row-value">{tag.value}</span>
      {#if read && !container && !tag.open && opensAsDocument(tag.value, !!tag.loadFull)}
        <button class="tag-tree-read" title="Read it as a document" aria-label="Read {tag.name}" onclick={(event: MouseEvent) => { event.stopPropagation(); fullValue(index).then(text => read(tag.name, text), () => toggleValue(index)); }}>Read</button>
      {/if}
      {#if !container && !tag.open}
        <button class="tag-tree-copy" title="Copy this tag" aria-label="Copy {tag.name}" onclick={(event: MouseEvent) => { event.stopPropagation(); copy(index); }}>{copied === index ? '✓' : '⧉'}</button>
      {/if}
    </div>
    {#if !container && open}
      <div class="tag-tree-detail" style:margin-left="{(tag.depth ?? 0) * 12 + (isTree ? 14 : 0)}px">
        {#if full?.error}
          <span class="tag-tree-detail-note">Could not read the full value: {full.error}</span>
          <div class="tag-tree-detail-value">{tag.value}</div>
        {:else if tag.loadFull && full?.text === undefined}
          <span class="tag-tree-detail-note">Reading the full value…</span>
          <div class="tag-tree-detail-value">{tag.value}</div>
        {:else}
          <div class="tag-tree-detail-value">{full?.text ?? tag.value}</div>
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#if isTree && !needle}
  <div class="tag-tree-actions">
    <button class="metadata-panel-button" onclick={() => setAll(true)}>Expand all</button>
    <button class="metadata-panel-button" onclick={() => setAll(false)}>Collapse all</button>
  </div>
{/if}
{#if needle && matchCount === 0}
  <div class="metadata-panel-empty">No tags match “{query.trim()}”.</div>
{:else if virtual}
  <div class="tag-tree-viewport" bind:this={viewport} role={isTree ? 'tree' : undefined} class:tag-tree-fill={fill} bind:clientHeight={room} style:height={fill ? undefined : `${Math.min(VIEW_HEIGHT, offsets[visible.length])}px`} onscroll={(event: Event) => (scrollTop = (event.currentTarget as HTMLElement).scrollTop)}>
    <div style:height="{offsets[visible.length]}px" style:position="relative">
      <div style:transform="translateY({offsets[first]}px)">
        {#each shown as index (index)}{@render row(index)}{/each}
      </div>
    </div>
  </div>
{:else}
  <div class:tag-tree-fill={fill} role={isTree ? 'tree' : undefined}>
    {#each shown as index (index)}{@render row(index)}{/each}
  </div>
{/if}

<style>
  .tag-tree-row { justify-content: flex-start; box-sizing: border-box; cursor: pointer; }
  .tag-tree-row:hover { background: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.12)); }
  .tag-tree-row:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }
  .tag-tree-row .metadata-panel-row-name { flex: 0 0 auto; max-width: 48%; overflow: hidden; text-overflow: ellipsis; }
  .tag-tree-row .metadata-panel-row-value { flex: 1 1 0; min-width: 0; margin-left: auto; }
  .tag-tree-opened .metadata-panel-row-value { visibility: hidden; }
  .tag-tree-twisty { flex: 0 0 10px; color: var(--vscode-descriptionForeground, #999999); }
  .tag-tree-id { flex: 0 0 auto; color: var(--vscode-descriptionForeground, #999999); opacity: 0.8; }
  .tag-tree-vr { flex: 0 0 auto; font-size: 9px; padding: 0 3px; border-radius: 2px; border: 1px solid var(--vscode-panel-border, #3c3c3c); color: var(--vscode-descriptionForeground, #999999); }
  .tag-tree-private .tag-tree-id { color: var(--vscode-charts-orange, #d18616); opacity: 1; }
  .tag-tree-item .metadata-panel-row-name { font-style: italic; }
  .tag-tree-copy { flex: 0 0 auto; visibility: hidden; background: transparent; border: none; color: var(--vscode-icon-foreground, #cccccc); cursor: pointer; padding: 0 2px; font-size: 11px; line-height: 1; }
  .tag-tree-row:hover .tag-tree-copy, .tag-tree-opened .tag-tree-copy, .tag-tree-copy:focus-visible { visibility: visible; }
  .tag-tree-action .metadata-panel-row-name { color: var(--vscode-textLink-foreground, #3794ff); }
  .tag-tree-active { background: var(--vscode-list-inactiveSelectionBackground, rgba(55, 148, 255, 0.18)); }
  .tag-tree-active .metadata-panel-row-name { font-weight: 600; }
  .tag-tree-read { flex: 0 0 auto; border: 1px solid var(--vscode-panel-border, #3c3c3c); border-radius: 3px; background: var(--vscode-button-secondaryBackground, #3a3a3a); color: var(--vscode-button-secondaryForeground, #cccccc); font-size: 10px; line-height: 14px; padding: 0 5px; cursor: pointer; }
  .tag-tree-fill { flex: 1 1 0; min-height: 0; overflow-y: auto; }
  .tag-tree-detail { text-align: left; padding: 2px 6px 6px; border-left: 2px solid var(--vscode-focusBorder, #007fd4); margin-bottom: 4px; }
  .tag-tree-detail-value { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; cursor: text; max-height: 240px; overflow-y: auto; }
  .tag-tree-detail-note { display: block; color: var(--vscode-descriptionForeground, #999999); font-style: italic; margin-bottom: 2px; }
  .tag-tree-viewport { overflow-y: auto; overscroll-behavior: contain; }
  .tag-tree-actions { display: flex; gap: 6px; padding: 2px 0 6px; }
</style>
