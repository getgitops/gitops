<!--
  Pestaña "Ajustes" de un servicio sin repositorio (creado por el CLI o la Action): permite
  enlazarlo a un repositorio `available` del catálogo de la organización (ADR 0007).
  Funciona sin JavaScript: `<details>` y un form con radios que envía `?/linkRepository&tab=settings`.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { GitBranch, Link2, Lock, Search, Sparkles } from '@lucide/svelte';
  import { toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';
  import type { AvailableRepository } from '../types';

  type Props = {
    serviceName: string;
    orgSlug: string;
    linking: {
      canLink: boolean;
      repositories: AvailableRepository[];
      connections: { id: string; name: string }[];
      canReadIntegrations: boolean;
      suggestedId: string | null;
    };
    /** error code of the last submit (the form result, so it also shows without JavaScript) */
    error?: string | null;
  };
  let { serviceName, orgSlug, linking, error = null }: Props = $props();

  // starts with the suggestion selected (a repository named like the service)
  let selected = $state(untrack(() => linking.suggestedId ?? ''));
  let search = $state('');
  let connectionId = $state('');
  let submitting = $state(false);

  const matches = (repository: AvailableRepository) =>
    (!connectionId || repository.connectionId === connectionId) &&
    (!search.trim() || repository.fullName.toLowerCase().includes(search.trim().toLowerCase()));
  const shown = $derived(linking.repositories.filter(matches).length);
  const chosen = $derived(linking.repositories.find((repository) => repository.id === selected));

  function errorText(code: unknown) {
    const key = `codeReport.repositories.errors.${String(code ?? '')}`;
    const text = code ? $_(key) : key;
    return text === key ? $_('codeReport.repositories.errors.actionFailed') : text;
  }

  const submit: SubmitFunction = () => {
    submitting = true;
    return async ({ result }) => {
      submitting = false;
      if (result.type === 'success') {
        toast.success($_('codeReport.repositories.link.done'));
        await invalidateAll();
      } else if (result.type === 'failure') {
        toast.error(errorText((result.data as { linkError?: string })?.linkError));
        await invalidateAll();
      } else {
        toast.error($_('codeReport.repositories.errors.actionFailed'));
      }
    };
  };
</script>

<section class="k-card space-y-4 p-5" data-testid="link-repository">
  <div class="flex items-start gap-3">
    <span
      class="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-fg-muted"
      ><GitBranch class="h-4 w-4" /></span
    >
    <div class="min-w-0">
      <h2 class="text-base font-semibold text-white">{$_('codeReport.repositories.link.title')}</h2>
      <p class="mt-1 text-sm text-fg-muted">{$_('codeReport.repositories.link.description')}</p>
    </div>
  </div>

  {#if !linking.canLink}
    <p class="text-sm text-fg-muted" data-testid="link-forbidden">
      {$_('codeReport.repositories.link.noPermission')}
    </p>
  {:else if linking.connections.length === 0}
    <div
      class="rounded-xl border border-white/10 bg-white/[0.02] p-4"
      data-testid="link-no-connections"
    >
      <p class="text-sm font-medium text-fg">{$_('codeReport.repositories.noConnections')}</p>
      {#if linking.canReadIntegrations}
        <p class="mt-1 text-sm text-fg-muted">{$_('codeReport.repositories.noConnectionsLink')}</p>
        <a href="/org/{orgSlug}/settings/integrations" class="k-btn k-btn-secondary k-btn-sm mt-3">
          {$_('codeReport.repositories.goToIntegrations')}
        </a>
      {:else}
        <p class="mt-1 text-sm text-fg-muted">
          {$_('codeReport.repositories.noConnectionsAskAdmin')}
        </p>
      {/if}
    </div>
  {:else if linking.repositories.length === 0}
    <div class="rounded-xl border border-white/10 bg-white/[0.02] p-4" data-testid="link-none">
      <p class="text-sm font-medium text-fg">{$_('codeReport.repositories.none')}</p>
      <p class="mt-1 text-sm text-fg-muted">{$_('codeReport.repositories.noneHelp')}</p>
    </div>
  {:else}
    <details open={Boolean(linking.suggestedId || error)} class="group" data-testid="link-details">
      <summary class="k-btn k-btn-primary w-fit cursor-pointer list-none">
        <Link2 class="h-4 w-4" />{$_('codeReport.repositories.link.action')}
      </summary>

      <form
        method="POST"
        action="?/linkRepository&tab=settings"
        use:enhance={submit}
        class="mt-4 space-y-3"
        data-testid="link-form"
      >
        {#if error}
          <p class="text-sm text-red-300" role="alert" data-testid="link-error">
            {errorText(error)}
          </p>
        {/if}

        <div class="flex flex-wrap items-center gap-3">
          <label class="relative min-w-48 flex-1">
            <Search
              class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle"
            />
            <input
              type="search"
              bind:value={search}
              placeholder={$_('codeReport.repositories.searchPlaceholder')}
              aria-label={$_('codeReport.repositories.searchPlaceholder')}
              class="k-input h-9 pl-9"
            />
          </label>
          {#if linking.connections.length > 1}
            <select
              bind:value={connectionId}
              class="k-input h-9 w-auto"
              aria-label={$_('codeReport.repositories.connection')}
            >
              <option value="">{$_('codeReport.repositories.allConnections')}</option>
              {#each linking.connections as connection (connection.id)}
                <option value={connection.id}>{connection.name}</option>
              {/each}
            </select>
          {/if}
        </div>

        <ul
          class="max-h-72 divide-y divide-white/6 overflow-y-auto rounded-xl border border-white/8"
          data-testid="link-repositories"
        >
          {#each linking.repositories as repository (repository.id)}
            <li hidden={!matches(repository)}>
              <label class="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-white/3">
                <input
                  type="radio"
                  class="k-checkbox"
                  name="repositoryId"
                  value={repository.id}
                  bind:group={selected}
                  required
                />
                <span class="min-w-0 flex-1 truncate font-mono text-[13px] text-white"
                  >{repository.fullName}</span
                >
                {#if repository.id === linking.suggestedId}
                  <span class="k-badge k-badge-brand" data-testid="link-suggested">
                    <Sparkles class="h-3 w-3" />{$_('codeReport.repositories.link.suggested')}
                  </span>
                {/if}
                {#if repository.private}
                  <span class="inline-flex items-center gap-1 text-xs text-fg-subtle"
                    ><Lock class="h-3 w-3" />{$_('codeReport.repositories.private')}</span
                  >
                {/if}
                <span class="font-mono text-xs text-fg-subtle">{repository.defaultBranch}</span>
              </label>
            </li>
          {/each}
          {#if shown === 0}
            <li class="px-3 py-6 text-center text-sm text-fg-muted">
              {$_('codeReport.repositories.noMatch')}
            </li>
          {/if}
        </ul>

        <p class="text-xs text-fg-muted">
          {#if chosen}
            {$_('codeReport.repositories.link.confirm', {
              values: { service: serviceName, repository: chosen.fullName },
            })}
          {:else}
            {$_('codeReport.repositories.link.keepsHistory')}
          {/if}
        </p>

        <button type="submit" class="k-btn k-btn-primary" disabled={submitting}>
          {submitting
            ? $_('codeReport.repositories.link.linking')
            : $_('codeReport.repositories.link.submit')}
        </button>
      </form>
    </details>
  {/if}
</section>
