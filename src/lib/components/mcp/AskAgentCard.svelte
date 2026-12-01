<!--
  Card "Pregúntale a tu agente" (dashboard del proyecto): prompts de ejemplo con botón de copiar y,
  si el usuario no tiene conexión MCP activa, el CTA "Conectar Claude". Se puede cerrar; la elección
  se guarda en localStorage (solo comodidad del navegador).
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { Bot, Copy, X } from '@lucide/svelte';
  import { _ } from '#lib/i18n';
  import type { AgentPrompt } from '#lib/mcp/prompts';
  import { openConnectAgent } from './connect-agent.svelte';
  import { copyToClipboard } from './copy';

  type Props = { prompts: AgentPrompt[]; connected: boolean };

  let { prompts, connected }: Props = $props();

  const DISMISSED_KEY = 'gitops-mcp-card-dismissed';
  // oculta hasta montar: así quien la cerró no la ve parpadear y no hay lectura en el servidor
  let ready = $state(false);
  let dismissed = $state(false);

  onMount(() => {
    try {
      dismissed = localStorage.getItem(DISMISSED_KEY) === '1';
    } catch {
      // sin almacenamiento: la card se muestra
    }
    ready = true;
  });

  function dismiss() {
    dismissed = true;
    try {
      localStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // solo se cierra en esta sesión
    }
  }
</script>

{#if ready && !dismissed && prompts.length > 0}
  <section
    class="k-card relative p-5"
    aria-labelledby="ask-agent-title"
    data-testid="ask-agent-card"
  >
    <button
      type="button"
      class="k-btn k-btn-ghost k-btn-icon k-btn-sm absolute right-3 top-3"
      aria-label={$_('mcp.card.dismiss')}
      onclick={dismiss}
    >
      <X class="h-4 w-4" />
    </button>
    <div class="flex flex-wrap items-start justify-between gap-3 pr-10">
      <div class="flex items-start gap-3">
        <Bot class="mt-0.5 h-4 w-4 text-brand-400" />
        <div>
          <h2 id="ask-agent-title" class="text-sm font-semibold text-white">
            {connected ? $_('mcp.card.titleTry') : $_('mcp.card.titleConnect')}
          </h2>
          <p class="text-xs text-fg-subtle">
            {connected ? $_('mcp.card.descriptionTry') : $_('mcp.card.descriptionConnect')}
          </p>
        </div>
      </div>
      {#if !connected}
        <button type="button" class="k-btn k-btn-primary k-btn-sm" onclick={openConnectAgent}>
          {$_('mcp.card.connect')}
        </button>
      {/if}
    </div>
    <ul class="mt-4 space-y-2">
      {#each prompts as prompt (prompt.id)}
        <li
          class="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-ink-950/60 px-3.5 py-2.5"
        >
          <p class="min-w-0 text-sm text-fg">{prompt.text}</p>
          <button
            type="button"
            class="k-btn k-btn-ghost k-btn-icon k-btn-sm shrink-0"
            aria-label={$_('mcp.card.copy')}
            title={$_('mcp.card.copy')}
            onclick={() =>
              copyToClipboard(prompt.text, $_('mcp.card.copied'), $_('mcp.connect.copyFailed'))}
          >
            <Copy class="h-4 w-4" />
          </button>
        </li>
      {/each}
    </ul>
  </section>
{/if}
