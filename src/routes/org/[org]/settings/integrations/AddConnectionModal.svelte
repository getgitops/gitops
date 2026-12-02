<!--
  Elección del proveedor. GitHub envía un formulario normal a `?/connect`, que redirige a la
  página de instalación de GitHub; Bitbucket y GitLab todavía no existen.
-->
<script lang="ts">
  import { GitBranch, GitMerge, GitPullRequest } from '@lucide/svelte';
  import { Modal } from '#lib/components/ui';
  import { _ } from '#lib/i18n';

  type Props = {
    open: boolean;
    githubConfigured: boolean;
  };
  let { open = $bindable(false), githubConfigured }: Props = $props();

  const upcoming = $derived([
    { id: 'bitbucket', icon: GitPullRequest, label: $_('integrations.providers.bitbucket') },
    { id: 'gitlab', icon: GitMerge, label: $_('integrations.providers.gitlab') },
  ]);
</script>

<Modal
  bind:open
  size="md"
  title={$_('integrations.pickTitle')}
  description={$_('integrations.pickDescription')}
>
  <ul class="space-y-2">
    <li>
      <form method="POST" action="?/connect">
        <input type="hidden" name="provider" value="github" />
        <button
          type="submit"
          class="k-card k-card-hover flex w-full items-center gap-3 p-3 text-left disabled:cursor-not-allowed disabled:opacity-60"
          disabled={!githubConfigured}
          data-testid="connect-github"
        >
          <span class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/5 text-fg">
            <GitBranch class="h-4 w-4" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium text-white">
              {$_('integrations.providers.github')}
            </span>
            <span class="block text-xs text-fg-muted">
              {$_('integrations.providers.githubDescription')}
            </span>
          </span>
          {#if !githubConfigured}
            <span class="k-badge k-badge-warn">{$_('integrations.providers.notConfigured')}</span>
          {/if}
        </button>
      </form>
      {#if !githubConfigured}
        <p class="k-help mt-2" data-testid="github-not-configured">
          {$_('integrations.providers.notConfiguredHelp')}
        </p>
      {/if}
    </li>
    {#each upcoming as provider (provider.id)}
      <li
        class="k-card flex items-center gap-3 p-3 opacity-60"
        data-testid="provider-{provider.id}"
      >
        <span class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/5 text-fg-subtle">
          <provider.icon class="h-4 w-4" />
        </span>
        <span class="min-w-0 flex-1 text-sm font-medium text-white">{provider.label}</span>
        <span class="k-badge">{$_('integrations.providers.soon')}</span>
      </li>
    {/each}
  </ul>
  {#snippet footer()}
    <button type="button" class="k-btn k-btn-secondary" onclick={() => (open = false)}>
      {$_('common.close')}
    </button>
  {/snippet}
</Modal>
