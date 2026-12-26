<script lang="ts">
  import type { Writable } from 'svelte/store';
  let { model }: { model: Writable<{ entries: { name: string; title: string }[]; index: number; overview: boolean; select: (index: number) => void; close: (index: number) => void;
    /** Design experiment `accessibleImageTabs`: the × is part of its tab, so the tab list holds only tabs. */
    accessible?: boolean }> } = $props();
</script>
{#each $model.entries as entry, index}
  {#if $model.accessible}
    <!-- The tab is the only interactive element: Delete/Backspace close it from the keyboard (handled by the host), the × and a middle click with the pointer. -->
    <div class="web-image-tab" data-active={!$model.overview && index === $model.index}>
      <button type="button" class="web-image-tab-select web-image-tab-with-close" data-image-index={index} title={`${entry.title} · Delete closes`} role="tab" aria-selected={!$model.overview && index === $model.index} tabindex={index === $model.index ? 0 : -1} aria-keyshortcuts="Delete"
        onclick={event => { if ((event.target as HTMLElement).closest('.web-image-tab-close-mark')) { event.stopPropagation(); $model.close(index); } else $model.select(index); }}
        onauxclick={event => { if (event.button === 1) { event.preventDefault(); $model.close(index); } }}><span class="web-image-tab-name">{entry.name}</span><span class="web-image-tab-close-mark" aria-hidden="true">×</span></button>
    </div>
  {:else}
  <div class="web-image-tab" data-active={!$model.overview && index === $model.index}>
    <button type="button" class="web-image-tab-select" data-image-index={index} title={entry.title} role="tab" aria-selected={!$model.overview && index === $model.index} tabindex={index === $model.index ? 0 : -1} onclick={() => $model.select(index)}>{entry.name}</button>
    <button type="button" class="web-image-tab-close" data-close-image-index={index} aria-label={`Close ${entry.name}`} onclick={() => $model.close(index)}>×</button>
  </div>
  {/if}
{/each}
