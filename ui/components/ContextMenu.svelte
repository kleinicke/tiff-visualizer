<script lang="ts">
  import type { Writable } from 'svelte/store';
  import type { MenuModel } from '../context-menu';
  let { model }: { model: Writable<MenuModel> } = $props();
  /** "⇧⌘M" or "Ctrl+Shift+M" as aria-keyshortcuts wants it ("Shift+Meta+M", "Control+Shift+M"). */
  const ariaKeys = (shortcut: string) => shortcut.replace('⇧', 'Shift+').replace('⌘', 'Meta+').replace('Ctrl+', 'Control+');
</script>
<div class={`custom-context-menu ${$model.className || ''}`} role="menu" bind:this={$model.element}>
  {#each $model.items as item}
    {#if item.separator}<div class="context-menu-separator" role="separator"></div>
    {:else if item.heading}<div class="context-menu-heading" role="presentation">{item.label}</div>
    {:else}<!-- The shortcut is drawn by CSS from data-shortcut, so it is neither part of the entry's text nor of its name. -->
      <button type="button" class="context-menu-item" role="menuitem" aria-label={item.shortcut ? item.label : undefined} aria-keyshortcuts={item.shortcut ? ariaKeys(item.shortcut) : undefined} data-shortcut={item.shortcut} onclick={event => { event.stopPropagation(); $model.close(); item.action?.(); }}>{item.label}</button>{/if}
  {/each}
</div>

<style>
  .context-menu-heading { padding: 7px 10px 3px; font-size: 10px; font-weight: 600; opacity: .65; }
  .context-menu-item[data-shortcut]::after { content: attr(data-shortcut); float: right; margin-left: 24px; font-size: 11px; opacity: .6; }
  .context-menu-heading:not(:first-child) { border-top: 1px solid var(--vscode-widget-border, #80808040); margin-top: 4px; }
</style>
