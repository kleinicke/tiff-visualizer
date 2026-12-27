<script lang="ts">
  import type { Writable } from 'svelte/store';
  let { model }: { model: Writable<{ entries: { name: string; title: string }[]; index: number; overview: boolean; select: (index: number) => void; close: (index: number) => void }> } = $props();
</script>
<!-- Each tab is one button, so the tab list holds only tabs. The × inside it, a
     middle click, and Delete or Backspace on the focused tab close it. -->
{#each $model.entries as entry, index}
  <div class="web-image-tab" data-active={!$model.overview && index === $model.index}>
    <button type="button" class="web-image-tab-select" data-image-index={index} title={`${entry.title} · Delete closes`} role="tab"
      aria-selected={!$model.overview && index === $model.index} tabindex={index === $model.index ? 0 : -1} aria-keyshortcuts="Delete"
      onclick={event => { if ((event.target as HTMLElement).closest('.web-image-tab-close')) { event.stopPropagation(); $model.close(index); } else $model.select(index); }}
      onauxclick={event => { if (event.button === 1) { event.preventDefault(); $model.close(index); } }}><span class="web-image-tab-name">{entry.name}</span><span class="web-image-tab-close" data-close-image-index={index} aria-hidden="true" title={`Close ${entry.name}`}>×</span></button>
  </div>
{/each}
