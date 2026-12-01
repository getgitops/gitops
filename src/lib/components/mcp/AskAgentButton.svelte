<!--
  Botón discreto "Pregúntale a tu agente": abre un menú con la pregunta contextual, "Copiar pregunta"
  y, si el usuario no tiene conexión MCP activa, "Conectar Claude" (abre ConnectAgentModal).
  No pinta nada si no hay `PUBLIC_MCP_URL` (el layout lo expone como `mcpUrl` en `page.data`).
-->
<script lang="ts">
  import { Bot, Copy, Plug } from '@lucide/svelte';
  import { page } from '$app/state';
  import { DropdownMenu, MenuItem } from '#lib/components/ui';
  import { _ } from '#lib/i18n';
  import { openConnectAgent } from './connect-agent.svelte';
  import { copyToClipboard } from './copy';

  type Props = {
    /** Pregunta lista para pegar en el agente (ya en el idioma del usuario y con slugs reales). */
    prompt: string;
    align?: 'start' | 'end';
  };

  let { prompt, align = 'start' }: Props = $props();

  const available = $derived(Boolean(page.data.mcpUrl));
  const connected = $derived(Boolean(page.data.mcpConnected));
</script>

{#if available}
  <DropdownMenu label={$_('mcp.ask.menu')} {align} class="w-80 p-1.5">
    {#snippet trigger(props)}
      <button {...props} class="k-btn k-btn-ghost k-btn-sm" data-testid="ask-agent-button">
        <Bot class="h-4 w-4" />{$_('mcp.ask.button')}
      </button>
    {/snippet}
    <p class="px-2.5 py-2 text-xs leading-relaxed text-fg-muted">{prompt}</p>
    <div class="k-divider my-1" role="separator"></div>
    <MenuItem
      icon={Copy}
      onclick={() => copyToClipboard(prompt, $_('mcp.ask.copied'), $_('mcp.connect.copyFailed'))}
      >{$_('mcp.ask.copy')}</MenuItem
    >
    {#if !connected}
      <MenuItem icon={Plug} onclick={openConnectAgent}>{$_('mcp.ask.connect')}</MenuItem>
    {/if}
  </DropdownMenu>
{/if}
