<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { ContentWindowModel } from '../../../media/modules/contents/content-window';
  import { panelGestures } from '../../panel-gestures';
  import ContentTable from './ContentTable.svelte';
  import ContentText from './ContentText.svelte';
  let { model }: { model: Writable<ContentWindowModel> } = $props();
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); $model.close(); }
  };
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape closes it from anywhere inside.) -->
<div class="metadata-panel content-window" role="dialog" aria-modal="false" aria-label={$model.title} tabindex="-1" style:display={$model.visible ? 'flex' : 'none'} use:panelGestures={'metadata-panel-header'} onkeydown={onKey}>
  <div class="metadata-panel-header content-window-header">
    <div class="metadata-panel-title content-window-title" title={$model.title}>{$model.title}</div>
    <button class="metadata-panel-close" title="Close" aria-label="Close {$model.title}" onclick={$model.close}>×</button>
  </div>
  {#if $model.status}<div class="metadata-panel-empty" role="status">{$model.status}</div>{/if}
  {#if $model.text}<ContentText content={$model.text} />{/if}
  {#if $model.table}
    {#key $model.table}<ContentTable model={$model} table={$model.table} />{/key}
  {/if}
</div>

<style>
  .content-window { top: auto; right: auto; left: 20px; bottom: 44px; width: min(720px, calc(100vw - 40px)); max-width: calc(100vw - 20px); height: min(440px, 55vh); min-width: 280px; min-height: 160px; max-height: calc(100vh - 20px); resize: both; overflow: hidden; }
  .content-window-header { cursor: move; }
  .content-window-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
