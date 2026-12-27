<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { SeriesOverviewModel } from '../../media/modules/series-overview';
  import { panelGestures } from '../panel-gestures';
  let { model }: { model: Writable<SeriesOverviewModel> } = $props();
  function show(node: HTMLElement, canvas: HTMLCanvasElement) { node.replaceChildren(canvas); }
  /** Ask for a tile's picture once the tile is in view. */
  function seen(node: HTMLElement, index: number) {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { $model.want(index); observer.disconnect(); }
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }
</script>
<div class="histogram-overlay series-overview" role="region" aria-label={$model.title} style:display={$model.visible ? 'flex' : 'none'} use:panelGestures={'histogram-header'}>
  <div class="histogram-header" style:cursor="move">
    <div class="histogram-title">{$model.title} ({$model.tiles.length})</div>
    <button class="histogram-close" title="Close overview" aria-label="Close overview" onclick={() => $model.close()}>×</button>
  </div>
  <div class="series-list">
    {#each $model.tiles as tile, index (index)}
      <button class="series-tile" class:current={index === $model.current} aria-current={index === $model.current} title={tile.error || tile.name} onclick={() => $model.show(index)} use:seen={index}>
        <span class="series-picture">
          {#if tile.canvas}<span use:show={tile.canvas}></span>{:else}<small>{tile.error ? 'No picture' : 'Reading…'}</small>{/if}
        </span>
        <span class="series-name">{tile.name}</span>
        <small>{tile.detail}</small>
      </button>
    {/each}
  </div>
</div>

<style>
  /* Beside the navigation controls, which stand in the middle of the window. */
  .series-overview { left: 20px; right: auto; width: clamp(290px, calc(50vw - 230px), 560px); max-width: none; max-height: calc(100vh - 100px); }
  .series-list { overflow: auto; padding: 10px 12px; display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
  .series-tile { display: flex; flex-direction: column; min-width: 0; padding: 4px; color: inherit; font: inherit; text-align: left; background: none; border: 1px solid transparent; border-radius: 4px; cursor: pointer; }
  .series-tile:hover { background: rgba(128, 128, 128, .25); }
  .series-tile.current { border-color: var(--vscode-focusBorder, #0078d4); }
  .series-picture { display: flex; align-items: center; justify-content: center; height: 110px; background: #000; color: #ccc; }
  .series-picture :global(canvas) { display: block; max-width: 100%; max-height: 110px; image-rendering: auto; }
  .series-name { margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .series-tile > small { opacity: .75; font-size: 10px; min-height: 13px; }
</style>
