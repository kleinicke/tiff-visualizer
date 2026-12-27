<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { RangeHintModel } from '../../media/modules/range-hint';
  import { panelGestures } from '../panel-gestures';
  let { model }: { model: Writable<RangeHintModel> } = $props();
</script>
<div class="range-hint" role="status" use:panelGestures={'range-hint-none'}>
  <span>{$model.text}</span>
  <button class="range-hint-fit" title="Stretch the display to these values. The file is not changed." onclick={() => $model.fit()}>Fit range</button>
  <button class="range-hint-close" title="Close, and show no more of these hints here" aria-label="Close range hint" onclick={() => $model.close()}>×</button>
</div>
