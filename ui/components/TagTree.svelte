<script lang="ts">
  import type { TagEntry } from '../../media/modules/tiff-tag-utils';

  /**
   * One group of metadata tags: a flat list for most formats, a collapsible
   * tree where rows carry `depth` (DICOM sequences and items). Long lists are
   * virtualized so a header of tens of thousands of elements scrolls freely;
   * only the rows in view are in the DOM.
   */
  let { tags, query = '' }: { tags: TagEntry[]; query?: string } = $props();

  const ROW_HEIGHT = 20;
  /** Lists up to this length render whole, without their own scroll box. */
  const PLAIN_LIMIT = 150;
  const VIEW_HEIGHT = 360;
  const OVERSCAN = 10;

  let collapsed = $state(new Set<number>());
  let expanded = $state(new Set<number>());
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

  /** Containers start collapsed below the top level, so a 5,000-item sequence stays one row. */
  function isOpen(index: number): boolean {
    const tag = tags[index];
    if (tag.kind !== 'sequence' && tag.kind !== 'item') return true;
    if (collapsed.has(index)) return false;
    if (expanded.has(index)) return true;
    return tag.kind === 'item' ? false : (tag.depth ?? 0) === 0 && subtreeEnds[index] - index <= 60;
  }

  const visible = $derived.by(() => {
    const rows: number[] = [];
    if (needle) {
      const keep = new Uint8Array(tags.length);
      for (let index = 0; index < tags.length; index++) {
        if (!haystacks[index].includes(needle)) continue;
        // A matching sequence or item brings its contents along.
        const end = tags[index].kind === 'sequence' || tags[index].kind === 'item' ? subtreeEnds[index] : index + 1;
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
  const first = $derived(virtual ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN) : 0);
  const last = $derived(virtual ? Math.min(visible.length, Math.ceil((scrollTop + VIEW_HEIGHT) / ROW_HEIGHT) + OVERSCAN) : visible.length);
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
    const containers = tags.flatMap((tag, index) => (tag.kind === 'sequence' || tag.kind === 'item' ? [index] : []));
    collapsed = open ? new Set() : new Set(containers);
    expanded = open ? new Set(containers) : new Set();
  }

  async function copy(index: number) {
    const tag = tags[index];
    const text = tag.id ? `${tag.id} ${tag.name}: ${tag.value}` : `${tag.name}: ${tag.value}`;
    try { await navigator.clipboard.writeText(text); copied = index; }
    catch { copied = -1; }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => (copied = -1), 1200);
  }

  function onKey(event: KeyboardEvent, index: number) {
    const tag = tags[index];
    const container = tag.kind === 'sequence' || tag.kind === 'item';
    if (container && (event.key === 'Enter' || event.key === ' ' || (event.key === 'ArrowRight' && !isOpen(index)) || (event.key === 'ArrowLeft' && isOpen(index)))) {
      event.preventDefault();
      if (!needle) toggle(index);
    }
  }

  // A new file or a new query starts at the top of the list.
  $effect(() => {
    void tags; void needle;
    scrollTop = 0;
    if (viewport) viewport.scrollTop = 0;
  });
</script>

{#snippet row(index: number)}
  {@const tag = tags[index]}
  {@const container = tag.kind === 'sequence' || tag.kind === 'item'}
  {@const open = needle ? true : isOpen(index)}
  <!-- Only sequence and item rows are focusable, and those exist only in a tree, where the role is treeitem. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="metadata-panel-row tag-tree-row"
    class:tag-tree-private={tag.private}
    class:tag-tree-item={tag.kind === 'item'}
    style:padding-left="{(tag.depth ?? 0) * 12}px"
    style:height={virtual ? `${ROW_HEIGHT}px` : undefined}
    role={isTree ? 'treeitem' : undefined}
    aria-level={isTree ? (tag.depth ?? 0) + 1 : undefined}
    aria-expanded={container ? open : undefined}
    aria-selected={isTree ? false : undefined}
    tabindex={container ? 0 : undefined}
    onclick={container && !needle ? () => toggle(index) : undefined}
    onkeydown={container ? (event: KeyboardEvent) => onKey(event, index) : undefined}
  >
    {#if isTree}<span class="tag-tree-twisty" aria-hidden="true">{container ? (open ? '▾' : '▸') : ''}</span>{/if}
    {#if tag.id && tag.kind !== 'item'}<span class="tag-tree-id">{tag.id}</span>{/if}
    <span class="metadata-panel-row-name" title={tag.vr ? `${tag.name} (${tag.vr})` : tag.name}>{tag.name}</span>
    {#if tag.vr && tag.kind !== 'item'}<span class="tag-tree-vr">{tag.vr}</span>{/if}
    <span class="metadata-panel-row-value" title={tag.value}>{tag.value}</span>
    {#if !container}
      <button class="tag-tree-copy" title="Copy this tag" aria-label="Copy {tag.name}" onclick={(event: MouseEvent) => { event.stopPropagation(); copy(index); }}>{copied === index ? '✓' : '⧉'}</button>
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
  <div class="tag-tree-viewport" bind:this={viewport} role={isTree ? 'tree' : undefined} style:height="{Math.min(VIEW_HEIGHT, visible.length * ROW_HEIGHT)}px" onscroll={(event: Event) => (scrollTop = (event.currentTarget as HTMLElement).scrollTop)}>
    <div style:height="{visible.length * ROW_HEIGHT}px" style:position="relative">
      <div style:transform="translateY({first * ROW_HEIGHT}px)">
        {#each shown as index (index)}{@render row(index)}{/each}
      </div>
    </div>
  </div>
{:else}
  <div role={isTree ? 'tree' : undefined}>
    {#each shown as index (index)}{@render row(index)}{/each}
  </div>
{/if}

<style>
  .tag-tree-row { justify-content: flex-start; box-sizing: border-box; }
  .tag-tree-row[tabindex] { cursor: pointer; }
  .tag-tree-row[tabindex]:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }
  .tag-tree-row .metadata-panel-row-name { flex: 0 0 auto; max-width: 48%; overflow: hidden; text-overflow: ellipsis; }
  .tag-tree-row .metadata-panel-row-value { flex: 1 1 0; min-width: 0; margin-left: auto; user-select: text; }
  .tag-tree-twisty { flex: 0 0 10px; color: var(--vscode-descriptionForeground, #999999); }
  .tag-tree-id { flex: 0 0 auto; color: var(--vscode-descriptionForeground, #999999); opacity: 0.8; }
  .tag-tree-vr { flex: 0 0 auto; font-size: 9px; padding: 0 3px; border-radius: 2px; border: 1px solid var(--vscode-panel-border, #3c3c3c); color: var(--vscode-descriptionForeground, #999999); }
  .tag-tree-private .tag-tree-id { color: var(--vscode-charts-orange, #d18616); opacity: 1; }
  .tag-tree-item .metadata-panel-row-name { font-style: italic; }
  .tag-tree-copy { flex: 0 0 auto; visibility: hidden; background: transparent; border: none; color: var(--vscode-icon-foreground, #cccccc); cursor: pointer; padding: 0 2px; font-size: 11px; line-height: 1; }
  .tag-tree-row:hover .tag-tree-copy, .tag-tree-copy:focus-visible { visibility: visible; }
  .tag-tree-viewport { overflow-y: auto; overscroll-behavior: contain; }
  .tag-tree-actions { display: flex; gap: 6px; padding: 2px 0 6px; }
</style>
