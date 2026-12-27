<script lang="ts">
  import type { NavigationControl } from '../navigation-model';
  let { spec, hint, held, hold, playing, rate, rates, play, setRate }: {
    spec: NavigationControl; hint: string; held: () => boolean; hold: () => void;
    playing: boolean; rate: number; rates: readonly number[]; play: () => void; setRate: (rate: number) => void;
  } = $props();
  let control = $state<HTMLInputElement | HTMLSelectElement>();
  let displayed = $state(0);
  $effect(() => {
    const current = Math.min(Math.max(0, spec.value), Math.max(0, spec.size - 1));
    // A decode may finish while the user is still dragging or choosing a value.
    if (control && document.activeElement !== control && !held()) control.value = String(current);
    displayed = Number(control?.value ?? current);
  });
  function change() { if (control) { displayed = Number(control.value); spec.go(displayed); } }
</script>
<label class={spec.labels ? 'dataset-series-row' : 'dataset-axis'} data-nav-key={spec.key} data-axis={spec.label}>
  <span class="dataset-axis-label" title={spec.letter ? `${spec.label}, axis ${spec.letter} in the file` : undefined}>{spec.label}</span>
  {#if spec.labels}
    <select class="dataset-series" tabindex="-1" bind:this={control} onchange={change}>
      {#each spec.labels as text, index}{@const missing = spec.available?.(index) === false}<option value={index} disabled={missing}>{text || `${spec.label} ${index + 1}`}{missing ? ' (not available)' : ''}</option>{/each}
    </select>
  {:else}
    <input type="range" tabindex="-1" min="0" max={Math.max(0, spec.size - 1)} step="1" data-default-value="0" title={`${spec.label} · Double-click to reset`} bind:this={control} oninput={change} onpointerdown={hold}>
    <span class="dataset-axis-value" style:min-width={`${String(spec.size).length * 2 + 3}ch`}>{displayed + 1} / {spec.size}</span>
  {/if}
  {#if spec.reading}
    <!-- Of the plane on screen; hidden while the slider is ahead of it. -->
    <span class="dataset-axis-reading" style:visibility={spec.reading.value === displayed ? 'visible' : 'hidden'}>{spec.reading.text}</span>
  {/if}
  {#if !spec.labels}
    <button type="button" class="dataset-axis-play" tabindex="-1" aria-pressed={playing} aria-label={`${playing ? 'Pause' : 'Play'} ${spec.label}`} title={`${playing ? 'Pause' : 'Play'} ${spec.label}`} onclick={play}>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d={playing ? 'M1.5 1h2.5v8h-2.5zM6 1h2.5v8h-2.5z' : 'M2 1l7 4-7 4z'} /></svg>
    </button>
    {#if playing}
      <select class="dataset-series dataset-axis-rate" tabindex="-1" aria-label="Playback speed" value={String(rate)} onchange={event => setRate(Number(event.currentTarget.value))}>
        {#each [...new Set([...rates, rate])].sort((a, b) => a - b) as option (option)}<option value={String(option)}>{Number(option.toFixed(1))} per second</option>{/each}
      </select>
    {/if}
  {/if}
  <span class="dataset-axis-hint" title={hint ? `Step ${spec.label} with ${hint}` : ''}>{hint}</span>
</label>
