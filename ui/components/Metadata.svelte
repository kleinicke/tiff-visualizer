<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { Writable } from 'svelte/store';
  import type { MetadataModel } from '../../media/modules/metadata-panel';
  import type { TagEntry } from '../../media/modules/tiff-tag-utils';
  import { panelGestures } from '../panel-gestures';
  import { clearOfOverlay } from '../clear-of-overlay';
  import TagTree from './TagTree.svelte';
  let { model }: { model: Writable<MetadataModel> } = $props();
  let copyLabel = $state('Copy as JSON');
  let query = $state('');
  let timer: ReturnType<typeof setTimeout>;
  onDestroy(() => clearTimeout(timer));
  const groups = $derived.by(() => {
    const groups = new Map<string, TagEntry[]>();
    for (const tag of $model.info?.tags ?? []) {
      const key = tag.group || 'Tags';
      let list = groups.get(key);
      if (!list) groups.set(key, list = []);
      list.push(tag);
    }
    const order = ['TIFF', 'GeoKeys', 'Exif', 'GPS', 'DICOM File Meta', 'DICOM Dataset'];
    return [...order.filter(g => groups.has(g)), ...[...groups.keys()].filter(g => !order.includes(g))]
      .map(name => ({ name, tags: groups.get(name)! }));
  });
  const needle = $derived(query.trim().toLowerCase());
  const wide = $derived(!!$model.contents || ($model.info?.tags ?? []).some(tag => tag.id));
  const matches = (text: string) => !needle || text.toLowerCase().includes(needle);
  const fileRows = $derived(Object.entries($model.info?.fileFields ?? {}).filter(([name, value]) => matches(`${name} ${value}`)));
  const fileTags = $derived(fileRows.map(([name, value]): TagEntry => ({ tag: null, name, group: 'File', value })));
  function groupMatches(tags: TagEntry[]): number {
    if (!needle) return tags.length;
    let count = 0;
    for (const tag of tags) if (`${tag.id ?? ''} ${tag.name} ${tag.vr ?? ''} ${tag.value}`.toLowerCase().includes(needle)) count++;
    return count;
  }
  const groupCounts = $derived(groups.map(group => groupMatches(group.tags)));
  const contents = $derived($model.contents);
  const contentsCount = $derived(needle && contents ? groupMatches(contents.rows) : 0);
  const defaultOpen = (name: string) => name === 'TIFF' || name.startsWith('DICOM') || name === 'Variable attributes' || name === 'FITS header';
  const groupTitle = (name: string) => name.startsWith('DICOM') ? name.slice(6) : /(?:attributes|header)$/.test(name) ? name : `${name} Tags`;
  async function copy() {
    if (!$model.info) return;
    try { await navigator.clipboard.writeText(JSON.stringify($model.info, null, 2)); copyLabel = 'Copied!'; }
    catch { copyLabel = 'Copy failed'; }
    clearTimeout(timer);
    timer = setTimeout(() => copyLabel = 'Copy as JSON', 1500);
  }
</script>

{#snippet row(name: string, value: string)}
  <div class="metadata-panel-row"><span class="metadata-panel-row-name">{name}</span><span class="metadata-panel-row-value" title={value}>{value}</span></div>
{/snippet}
<div class="metadata-panel" class:metadata-panel-wide={wide} role="region" aria-label="Metadata" style:display={$model.visible ? 'flex' : 'none'} use:panelGestures={'metadata-panel-header'} use:clearOfOverlay={{ above: '.nav-overlay', below: '.histogram-overlay' }}>
  <div class="metadata-panel-header">
    <div class="metadata-panel-title">Metadata</div>
    <button class="metadata-panel-button" title="Copy all metadata and statistics as JSON" onclick={copy}>{copyLabel}</button>
    <button class="metadata-panel-close" title="Close metadata panel" aria-label="Close metadata panel" onclick={$model.close}>×</button>
  </div>
  {#if $model.info || contents}
    <div class="metadata-panel-search-row">
      <input
        class="metadata-panel-search"
        type="search"
        placeholder="Filter by name, tag number or value"
        aria-label="Filter metadata"
        spellcheck="false"
        bind:value={query}
        onkeydown={(event: KeyboardEvent) => { if (event.key === 'Escape' && query) { event.stopPropagation(); query = ''; } }}
      />
    </div>
  {/if}
  <div class="metadata-panel-body">
    {#if contents && (!needle || contentsCount > 0)}
      <details class="metadata-panel-section" class:metadata-contents={$model.visible} open>
        <summary>Contents{contents.count ? ` (${needle ? `${contentsCount.toLocaleString()} of ` : ''}${contents.count.toLocaleString()})` : ''}</summary>
        <div class="metadata-panel-section-content">
          {#if contents.status}<div role="status">{contents.status}</div>{/if}
          {#if contents.rows.length}<TagTree tags={contents.rows} {query} active={contents.active} read={$model.read} />{/if}
          {#if contents.note}<div class="metadata-panel-empty">{contents.note}</div>{/if}
        </div>
      </details>
    {/if}
    {#if $model.info}
      {@const info = $model.info}
      {#if fileRows.length}
        <details class="metadata-panel-section" open><summary>File ({info.formatLabel})</summary><div class="metadata-panel-section-content">
          <TagTree tags={fileTags} read={$model.read} />
        </div></details>
      {/if}
      {#if info.stats && !needle}
        <details class="metadata-panel-section" open><summary>Statistics</summary><div class="metadata-panel-section-content">
          {@render row('Min', $model.formatNumber(info.stats.min))}
          {@render row('Max', $model.formatNumber(info.stats.max))}
          {@render row('Mean', $model.formatNumber(info.stats.mean))}
          {@render row('Std Dev', $model.formatNumber(info.stats.std))}
          {@render row('Valid Samples', `${info.stats.validCount.toLocaleString()} / ${info.stats.totalCount.toLocaleString()}`)}
          {#if info.stats.nonFiniteCount > 0}{@render row('NaN/Infinite', info.stats.nonFiniteCount.toLocaleString())}{/if}
        </div></details>
      {/if}
      {#each groups as group, index (group.name)}
        {#if !needle || groupCounts[index] > 0}
          <details class="metadata-panel-section" open={needle ? true : defaultOpen(group.name)}>
            <summary>{groupTitle(group.name)} ({needle ? `${groupCounts[index].toLocaleString()} of ` : ''}{group.tags.length.toLocaleString()})</summary>
            <div class="metadata-panel-section-content"><TagTree tags={group.tags} {query} read={$model.read} /></div>
          </details>
        {/if}
      {/each}
      {#if needle && !fileRows.length && !contentsCount && groupCounts.every(count => count === 0)}
        <div class="metadata-panel-empty">Nothing matches “{query.trim()}”.</div>
      {/if}
    {:else if !contents}<div class="metadata-panel-empty">No metadata available for this image.</div>{/if}
  </div>
</div>

<style>
  /* The panel and a text or table open over a file without a picture; its message makes room. */
  :global(body:has(.metadata-contents) .image-load-error) { padding-right: min(500px, 38vw); transform: translateY(-24vh); }
</style>
