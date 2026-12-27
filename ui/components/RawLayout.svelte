<script lang="ts">
  import type { Writable } from 'svelte/store';
  import { describeFit, fittingHeight, likelyLayouts } from '../../media/modules/raw-layout-guess';
  import type { RawLayoutModel, RawLayoutRequest } from '../../media/modules/raw-layout-panel';
  import { RAW_TYPES, readRawLayout, type RawLayout } from '../../shared/raw-layout';
  import { panelGestures } from '../panel-gestures';
  let { model }: { model: Writable<RawLayoutModel> } = $props();
  const request = $derived($model.request);
  let answers = $state<Record<'width' | 'height' | 'channels' | 'offset', number | null>>({ width: null, height: null, channels: 1, offset: 0 });
  let type = $state<RawLayout['type']>('u1');
  let bigEndian = $state(false);
  let shownRequest: RawLayoutRequest | null = null;
  let widthInput = $state<HTMLInputElement>();

  function fill(layout: RawLayout) {
    answers = { width: layout.width || null, height: layout.height || null, channels: layout.channels, offset: layout.offset };
    type = layout.type;
    bigEndian = layout.bigEndian;
  }
  $effect(() => {
    if (request === shownRequest) return;
    shownRequest = request;
    if (!request) return;
    fill(request.layout);
    widthInput?.focus({ preventScroll: true });
    widthInput?.select();
  });
  const layout = $derived(readRawLayout({ ...answers, offset: answers.offset ?? 0, type, bigEndian }));
  const fit = $derived(describeFit(layout, request?.size ?? 0));
  const height = $derived.by(() => {
    const open = readRawLayout({ ...answers, height: 1, offset: answers.offset ?? 0, type, bigEndian });
    return open && request ? fittingHeight(open, request.size) : null;
  });
  const likely = $derived(request ? likelyLayouts(request.size) : []);
  const channelNames: Record<number, string> = { 3: ' RGB', 4: ' RGBA' };
  const describe = (l: RawLayout) => `${l.width} × ${l.height} ${RAW_TYPES[l.type].match(/\((.*)\)/)![1]}${channelNames[l.channels] ?? ''}`;

  // Not a <form>: VS Code's webviews may not submit one.
  function submit() {
    if (layout && fit.fits) request?.apply(layout);
  }
  function keydown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === 'Escape') $model.close();
    else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) submit();
  }
</script>

{#if request}
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="histogram-overlay raw-layout" class:shown={request.shown} role="form" aria-label="Raw data layout" onkeydown={keydown} use:panelGestures={'histogram-header'}>
  <div class="histogram-header" style:cursor="move">
    <div class="histogram-title">Raw data layout</div>
    <button type="button" class="histogram-close" title="Close" aria-label="Close raw data layout" onclick={() => $model.close()}>×</button>
  </div>
  <div class="raw-body">
    <p class="measure-note"><b>{request.name}</b> has no header that this viewer knows. Say how its {request.size.toLocaleString('en-US')} bytes are laid out.</p>
    <label class="measure-row"><span class="measure-label">Width</span><input class="measure-input" name="width" type="number" min="1" step="1" bind:value={answers.width} bind:this={widthInput}></label>
    <label class="measure-row"><span class="measure-label">Height</span><input class="measure-input" name="height" type="number" min="1" step="1" bind:value={answers.height}>
      {#if height && height !== answers.height}<button type="button" class="measure-button" title="The height that uses the whole file at this width" onclick={() => { answers.height = height; }}>Use {height}</button>{/if}
    </label>
    <label class="measure-row"><span class="measure-label">Number type</span><select class="measure-select" name="type" bind:value={type}>
      {#each $model.types as code (code)}<option value={code}>{RAW_TYPES[code]}</option>{/each}
    </select></label>
    {#if type[1] !== '1'}
      <label class="measure-row"><span class="measure-label">Byte order</span><select class="measure-select" name="order" bind:value={bigEndian}>
        <option value={false}>Little endian (usual)</option><option value={true}>Big endian</option>
      </select></label>
    {/if}
    <label class="measure-row" title="1 for gray, 3 for RGB, 4 for RGBA"><span class="measure-label">Values per pixel</span><input class="measure-input" name="channels" type="number" min="1" max="1024" step="1" bind:value={answers.channels}></label>
    <label class="measure-row"><span class="measure-label">Bytes to skip first</span><input class="measure-input" name="offset" type="number" min="0" step="1" bind:value={answers.offset}></label>
    {#if likely.length}
      <div class="measure-note">Sizes that fit the file exactly:</div>
      <div class="measure-button-row">{#each likely as choice}<button type="button" class="measure-button" onclick={() => fill(choice)}>{describe(choice)}</button>{/each}</div>
    {/if}
    <p class="measure-note" class:misfit={!fit.fits} role="status">{fit.text}</p>
    <div class="measure-button-row"><button type="button" class="measure-button raw-open" disabled={!fit.fits} onclick={submit}>{request.shown ? 'Apply' : 'Open'}</button></div>
  </div>
</div>
{/if}

<style>
  .raw-layout { left: 50%; right: auto; bottom: auto; top: 50%; transform: translate(-50%, -50%); max-height: calc(100vh - 40px); }
  .raw-layout.shown { left: 20px; top: 70px; transform: none; }
  /* The message behind the form says the same. */
  :global(body:has(.raw-layout:not(.shown)) .image-load-error) { visibility: hidden; }
  .raw-body { overflow: auto; padding: 8px 12px; text-align: left; }
  .raw-body p { overflow-wrap: anywhere; }
  .misfit { color: var(--vscode-errorForeground, #f48771); }
  .raw-open:not(:disabled) { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); }
</style>
