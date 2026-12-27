<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { SlidePhotosModel } from '../../media/modules/slide-photos';
  import { panelGestures } from '../panel-gestures';
  let { model }: { model: Writable<SlidePhotosModel> } = $props();
  let large = $state(false);
  function show(node: HTMLElement, canvas: HTMLCanvasElement) { node.replaceChildren(canvas); }
</script>
<div class="histogram-overlay slide-photos" class:large role="region" aria-label="Slide photos" style:display={$model.visible ? 'flex' : 'none'} use:panelGestures={'histogram-header'}>
  <div class="histogram-header" style:cursor="move">
    <div class="histogram-title">Slide</div>
    <button class="histogram-button" aria-pressed={large} onclick={() => { large = !large; }}>{large ? 'Smaller' : 'Larger'}</button>
    <button class="histogram-close" title="Close slide photos" aria-label="Close slide photos" onclick={() => $model.close()}>×</button>
  </div>
  <div class="slide-list">
    {#each $model.photos as photo (photo.name)}
      <figure>
        {#if photo.canvas}<div class="slide-photo" role="img" aria-label={photo.name} use:show={photo.canvas}></div>
        {:else}<p role="status">{photo.error || 'Reading…'}</p>{/if}
        <figcaption>{photo.name}</figcaption>
      </figure>
    {/each}
  </div>
</div>

<style>
  .slide-photos { left: 20px; right: auto; max-height: calc(100vh - 100px); }
  .slide-photos.large { width: min(900px, calc(100vw - 40px)); max-width: none; }
  .slide-list { overflow: auto; padding: 10px 12px; }
  figure { margin: 0 0 10px; }
  figcaption { opacity: .8; font-size: 11px; margin-top: 3px; }
  .slide-photo :global(canvas) { display: block; max-width: 100%; max-height: 70vh; margin: 0 auto; }
</style>
