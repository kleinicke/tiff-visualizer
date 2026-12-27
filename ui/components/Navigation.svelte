<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { NavigationModel } from '../navigation-model';
  import NavigationRow from './NavigationRow.svelte';
  let { model }: { model: Writable<NavigationModel> } = $props();
  function ready(node: HTMLDivElement) { $model.ready(node); }
</script>
<div class="dataset-overlay nav-overlay" class:dataset-overlay--readonly={$model.controls.length === 0 && !$model.note} class:dataset-overlay--resolution={!!$model.resolution} class:dataset-overlay--loading={$model.loading} style:display="none" use:ready>
  <div class="dataset-title" role="button" tabindex="0" aria-expanded="true" onkeydown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); $model.toggle(); } }}><span class="dataset-title-label">{$model.title}</span></div>
  <div class="dataset-resolution" hidden={!$model.resolution} title={$model.resolution?.description} aria-label={$model.resolution ? `Automatic resolution. ${$model.resolution.detail ? `Loaded detail ${$model.resolution.detail}` : `Preview ${$model.resolution.preview}`}. ${$model.resolution.description}` : undefined}>
    {#if $model.resolution?.detail}
      <span>Detail <b data-resolution="detail">{$model.resolution.detail}</b></span>
    {:else}
      <span>Preview <b data-resolution="preview">{$model.resolution?.preview}</b></span>
    {/if}
  </div>
  <div class="dataset-axis-controls">
    {#each $model.controls as spec, index (spec.key)}
      <NavigationRow {spec} hint={$model.hints[index] || ''} held={$model.held} hold={$model.hold}
        playing={$model.playing === spec.key} rate={$model.rate} rates={$model.rates} play={() => $model.play(spec.key)} setRate={$model.setRate} />
    {/each}
  </div>
  <div class="dataset-note" hidden={!$model.note}>{$model.note}</div>
</div>
