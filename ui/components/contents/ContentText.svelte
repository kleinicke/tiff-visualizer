<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { TextContent } from '../../../media/modules/contents/content-window';
  import TagTree from '../TagTree.svelte';
  /** A text of the file: an XML or JSON document as a tree or indented, any other as it is. */
  let { content }: { content: TextContent } = $props();
  /** A longer text is shown up to here; copying gives all of it. */
  const SHOWN_CHARACTERS = 1_000_000;
  let asText = $state(false);
  let wrap = $state(true);
  let query = $state('');
  let copyLabel = $state('Copy');
  let timer: ReturnType<typeof setTimeout>;
  onDestroy(() => clearTimeout(timer));
  const showsTree = $derived(!!content.rows && !asText);
  const needle = $derived(query.trim().toLowerCase());
  /** The lines with the searched word, with their numbers; null without a search. */
  const found = $derived.by(() => {
    if (!needle || showsTree) return null;
    const lines: string[] = [];
    let number = 0, count = 0;
    for (const line of content.text.split('\n')) {
      number++;
      if (!line.toLowerCase().includes(needle)) continue;
      if (++count <= 5000) lines.push(`${number}: ${line}`);
    }
    return { count, text: lines.join('\n') };
  });
  const shown = $derived(content.text.slice(0, SHOWN_CHARACTERS));
  async function copy() {
    try { await navigator.clipboard.writeText(content.text); copyLabel = 'Copied!'; }
    catch { copyLabel = 'Copy failed'; }
    clearTimeout(timer);
    timer = setTimeout(() => copyLabel = 'Copy', 1500);
  }
</script>

<div class="metadata-panel-search-row content-toolbar">
  {#if content.rows}
    <button class="metadata-panel-button" aria-pressed={!asText} onclick={() => (asText = false)}>Tree</button>
    <button class="metadata-panel-button" aria-pressed={asText} onclick={() => (asText = true)}>Text</button>
  {/if}
  <input class="metadata-panel-search" type="search" placeholder={showsTree ? 'Filter by name or value' : 'Find lines'} aria-label="Search the text" spellcheck="false" bind:value={query}
    onkeydown={(event: KeyboardEvent) => { if (event.key === 'Escape' && query) { event.stopPropagation(); query = ''; } }} />
  {#if !showsTree}<label class="content-check"><input type="checkbox" bind:checked={wrap} />Wrap</label>{/if}
  <button class="metadata-panel-button" title="Copy the whole text" onclick={copy}>{copyLabel}</button>
</div>
{#if showsTree && content.rows}
  <div class="content-tree"><TagTree tags={content.rows} {query} fill /></div>
{:else}
  {#if found}<div class="metadata-panel-empty">{found.count.toLocaleString()} {found.count === 1 ? 'line' : 'lines'} with “{query.trim()}”</div>
  {:else if shown.length < content.text.length}<div class="metadata-panel-empty">The first {shown.length.toLocaleString()} of {content.text.length.toLocaleString()} characters. “Copy” copies all of them.</div>{/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrolled from the keyboard.) -->
  <pre class="content-text" class:content-wrap={wrap} tabindex="0">{found ? found.text : shown}</pre>
{/if}

<style>
  .content-toolbar { display: flex; align-items: center; gap: 6px; }
  .content-toolbar .metadata-panel-search { flex: 1 1 0; min-width: 60px; }
  .content-toolbar .metadata-panel-button { flex: 0 0 auto; }
  .content-toolbar .metadata-panel-button[aria-pressed='true'] { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); }
  .content-check { display: flex; align-items: center; gap: 4px; font-size: 11px; white-space: nowrap; }
  .content-check input { margin: 0; }
  .content-tree { flex: 1 1 0; min-height: 0; padding: 4px 12px 8px; display: flex; flex-direction: column; font-size: 11px; }
  .content-text { flex: 1 1 0; text-align: left; min-height: 0; overflow: auto; margin: 0; padding: 8px 12px; font-family: var(--vscode-editor-font-family, 'Consolas', 'Monaco', monospace); font-size: 11px; line-height: 1.5; user-select: text; cursor: text; white-space: pre; tab-size: 4; }
  .content-text.content-wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
