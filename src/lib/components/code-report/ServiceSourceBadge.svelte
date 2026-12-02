<script lang="ts">
  import { GitBranch, Unplug } from '@lucide/svelte';
  import { analysisTriggerKey } from '#lib/code-report/analysis-runs';
  import { _ } from '#lib/i18n';
  import ProviderIcon from './ProviderIcon.svelte';

  type Props = {
    repository: {
      owner: string;
      name: string;
      fullName: string;
      htmlUrl: string;
      disconnected: boolean;
      provider?: string;
      connectionName?: string | null;
      defaultBranch?: string;
      lastTrigger?: string | null;
    };
    /** compact: one badge (cards of the list); full: also default branch and last trigger */
    compact?: boolean;
  };
  let { repository, compact = false }: Props = $props();

  const label = $derived(
    repository.connectionName
      ? `${repository.connectionName} · ${repository.owner}/${repository.name}`
      : `${repository.owner}/${repository.name}`,
  );
  const triggerKey = $derived(analysisTriggerKey(repository.lastTrigger));
</script>

<div class="flex flex-wrap items-center gap-1.5" data-testid="service-source">
  <a
    href={repository.htmlUrl}
    target="_blank"
    rel="noopener noreferrer"
    class="k-badge max-w-full gap-1 hover:text-white"
    title={repository.fullName}
    data-testid="service-repository"
  >
    <ProviderIcon provider={repository.provider} class="h-3 w-3 shrink-0" />
    <span class="truncate font-mono">{label}</span>
  </a>
  {#if repository.disconnected}
    <span
      class="k-badge k-badge-warn gap-1"
      title={$_('codeReport.repositories.disconnectedHelp')}
      data-testid="service-disconnected"
    >
      <Unplug class="h-3 w-3" />{$_('codeReport.repositories.disconnected')}
    </span>
  {/if}
  {#if !compact && repository.defaultBranch}
    <span class="k-badge gap-1" data-testid="service-default-branch">
      <GitBranch class="h-3 w-3" /><span class="font-mono">{repository.defaultBranch}</span>
    </span>
  {/if}
  {#if !compact && triggerKey}
    <span class="k-badge" data-testid="service-last-trigger">
      {$_('codeReport.repositories.lastTrigger')}: {$_(triggerKey)}
    </span>
  {/if}
</div>
