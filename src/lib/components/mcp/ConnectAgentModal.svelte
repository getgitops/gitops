<!--
  Modal "Conecta tu agente de IA": pasos para Claude.ai (conector personalizado) y para Claude Code /
  VS Code. Se monta una sola vez en el layout y se abre con `openConnectAgent()`
  (connect-agent.svelte.ts); `url` es la URL pública del MCP (`PUBLIC_MCP_URL`).
-->
<script lang="ts">
  import { Check, Copy } from '@lucide/svelte';
  import { Modal, Tabs, tabId, tabPanelId, type TabItem } from '#lib/components/ui';
  import { _ } from '#lib/i18n';
  import { claudeCodeCommand } from './connect';
  import { copyToClipboard } from './copy';

  type Props = { open: boolean; url: string };

  let { open = $bindable(false), url }: Props = $props();

  const PREFIX = 'connect-agent';
  let tab = $state('claude-ai');
  let copied = $state<'url' | 'command' | null>(null);

  const items: TabItem[] = $derived([
    { value: 'claude-ai', label: $_('mcp.connect.tabClaudeAi') },
    { value: 'claude-code', label: $_('mcp.connect.tabClaudeCode') },
  ]);
  const command = $derived(claudeCodeCommand(url));
  const claudeAiSteps = $derived(
    [1, 2, 3, 4, 5].map((step) => $_(`mcp.connect.claudeAiStep${step}`)),
  );

  async function copy(kind: 'url' | 'command') {
    const ok = await copyToClipboard(
      kind === 'url' ? url : command,
      $_(kind === 'url' ? 'mcp.connect.urlCopied' : 'mcp.connect.commandCopied'),
      $_('mcp.connect.copyFailed'),
    );
    if (!ok) return;
    copied = kind;
    setTimeout(() => {
      if (copied === kind) copied = null;
    }, 2000);
  }
</script>

{#snippet copyBox(kind: 'url' | 'command', label: string, text: string, buttonLabel: string)}
  <div>
    <p class="k-label">{label}</p>
    <div class="flex items-stretch gap-2">
      <code
        class="min-w-0 flex-1 overflow-x-auto rounded-lg border border-white/8 bg-ink-950 px-3 py-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-fg"
        >{text}</code
      >
      <button
        type="button"
        class="k-btn k-btn-secondary shrink-0"
        data-testid="copy-{kind}"
        onclick={() => copy(kind)}
      >
        {#if copied === kind}<Check class="h-4 w-4 text-ok" />{$_('profile.copied')}{:else}<Copy
            class="h-4 w-4"
          />{buttonLabel}{/if}
      </button>
    </div>
  </div>
{/snippet}

<Modal
  bind:open
  size="lg"
  title={$_('mcp.connect.title')}
  description={$_('mcp.connect.description')}
>
  <div class="space-y-5">
    <Tabs {items} bind:value={tab} label={$_('mcp.connect.tabsLabel')} idPrefix={PREFIX} />

    {#if tab === 'claude-ai'}
      <div
        role="tabpanel"
        id={tabPanelId(PREFIX, 'claude-ai')}
        aria-labelledby={tabId(PREFIX, 'claude-ai')}
        class="space-y-5"
      >
        {@render copyBox('url', $_('mcp.connect.urlLabel'), url, $_('mcp.connect.copyUrl'))}
        <ol class="list-decimal space-y-2 pl-5 text-sm text-fg-muted marker:text-fg-subtle">
          {#each claudeAiSteps as step (step)}<li>{step}</li>{/each}
        </ol>
      </div>
    {:else}
      <div
        role="tabpanel"
        id={tabPanelId(PREFIX, 'claude-code')}
        aria-labelledby={tabId(PREFIX, 'claude-code')}
        class="space-y-5"
      >
        <p class="text-sm text-fg-muted">{$_('mcp.connect.claudeCodeStep1')}</p>
        {@render copyBox(
          'command',
          $_('mcp.connect.commandLabel'),
          command,
          $_('mcp.connect.copyCommand'),
        )}
        <ol
          start="2"
          class="list-decimal space-y-2 pl-5 text-sm text-fg-muted marker:text-fg-subtle"
        >
          <li>{$_('mcp.connect.claudeCodeStep2')}</li>
          <li>{$_('mcp.connect.claudeCodeStep3')}</li>
        </ol>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <a href="/profile#api-keys" class="k-btn k-btn-ghost mr-auto" onclick={() => (open = false)}
      >{$_('mcp.connect.advanced')}</a
    >
    <button type="button" class="k-btn k-btn-secondary" onclick={() => (open = false)}
      >{$_('mcp.connect.close')}</button
    >
  {/snippet}
</Modal>
