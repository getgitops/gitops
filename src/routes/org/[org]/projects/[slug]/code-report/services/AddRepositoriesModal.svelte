<script lang="ts">
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { GitBranch, Lock, Search } from '@lucide/svelte';
  import { Modal, toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';
  import type { AvailableRepository } from './types';

  type Props = {
    open: boolean;
    orgSlug: string;
    repositories: AvailableRepository[];
    connections: { id: string; name: string }[];
    /** whether the user can read the organization's integrations (link to connect GitHub) */
    canReadIntegrations: boolean;
  };
  let { open = $bindable(), orgSlug, repositories, connections, canReadIntegrations }: Props =
    $props();

  let search = $state('');
  let connectionId = $state('');
  let selected = $state<string[]>([]);
  let submitting = $state(false);

  // every row stays in the form (hidden when filtered out), so a selection survives the filters
  const matches = (repository: AvailableRepository) =>
    (!connectionId || repository.connectionId === connectionId) &&
    (!search.trim() || repository.fullName.toLowerCase().includes(search.trim().toLowerCase()));
  const shown = $derived(repositories.filter(matches).length);

  $effect(() => {
    if (open) {
      search = '';
      connectionId = '';
      selected = [];
    }
  });

  function errorText(code: unknown) {
    const key = `codeReport.repositories.errors.${String(code ?? '')}`;
    const text = code ? $_(key) : key;
    return text === key ? $_('codeReport.repositories.errors.actionFailed') : text;
  }

  const submit: SubmitFunction = () => {
    submitting = true;
    const names = new Map(repositories.map((repository) => [repository.id, repository.fullName]));
    return async ({ result, update }) => {
      submitting = false;
      if (result.type === 'success' && result.data?.repositoriesAssigned) {
        const { created, failed } = result.data.repositoriesAssigned as {
          created: { slug: string; slugAdjusted: boolean }[];
          failed: { repositoryId: string; code: string }[];
        };
        if (created.length > 0) {
          const adjusted = created.filter((entry) => entry.slugAdjusted).map((entry) => entry.slug);
          toast.success(
            $_('codeReport.repositories.created', { values: { count: created.length } }),
            adjusted.length > 0
              ? $_('codeReport.repositories.slugsAdjusted', { values: { list: adjusted.join(', ') } })
              : undefined,
          );
        }
        if (failed.length > 0) {
          toast.error(
            $_('codeReport.repositories.failed', {
              values: {
                count: failed.length,
                list: failed
                  .map(
                    (entry) =>
                      `${names.get(entry.repositoryId) ?? entry.repositoryId} (${errorText(entry.code)})`,
                  )
                  .join(', '),
              },
            }),
          );
        }
        if (failed.length === 0) open = false;
        await update({ reset: false });
      } else if (result.type === 'failure') {
        toast.error(errorText(result.data?.repositoriesError));
      } else {
        toast.error($_('codeReport.repositories.errors.actionFailed'));
      }
    };
  };
</script>

<Modal
  bind:open
  size="lg"
  title={$_('codeReport.repositories.title')}
  description={$_('codeReport.repositories.description')}
  dismissible={!submitting}
>
  {#if connections.length === 0}
    <div class="px-2 py-8 text-center" data-testid="repositories-no-connections">
      <GitBranch class="mx-auto h-8 w-8 text-fg-subtle" />
      <p class="mt-3 text-sm font-medium text-fg">{$_('codeReport.repositories.noConnections')}</p>
      {#if canReadIntegrations}
        <p class="mx-auto mt-1 max-w-sm text-sm text-fg-muted">
          {$_('codeReport.repositories.noConnectionsLink')}
        </p>
        <a
          href="/org/{orgSlug}/settings/integrations"
          class="k-btn k-btn-secondary k-btn-sm mt-4"
        >
          {$_('codeReport.repositories.goToIntegrations')}
        </a>
      {:else}
        <p class="mx-auto mt-1 max-w-sm text-sm text-fg-muted">
          {$_('codeReport.repositories.noConnectionsAskAdmin')}
        </p>
      {/if}
    </div>
  {:else if repositories.length === 0}
    <div class="px-2 py-8 text-center" data-testid="repositories-none">
      <GitBranch class="mx-auto h-8 w-8 text-fg-subtle" />
      <p class="mt-3 text-sm font-medium text-fg">{$_('codeReport.repositories.none')}</p>
      <p class="mx-auto mt-1 max-w-sm text-sm text-fg-muted">
        {$_('codeReport.repositories.noneHelp')}
      </p>
    </div>
  {:else}
    <div class="mb-3 flex flex-wrap items-center gap-3">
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
          data-autofocus
        />
      </label>
      {#if connections.length > 1}
        <select
          bind:value={connectionId}
          class="k-input h-9 w-auto"
          aria-label={$_('codeReport.repositories.connection')}
        >
          <option value="">{$_('codeReport.repositories.allConnections')}</option>
          {#each connections as connection (connection.id)}
            <option value={connection.id}>{connection.name}</option>
          {/each}
        </select>
      {/if}
    </div>

    <form
      id="form-add-repositories"
      method="POST"
      action="?/addRepositories"
      use:enhance={submit}
    >
      <ul
        class="max-h-80 divide-y divide-white/6 overflow-y-auto rounded-xl border border-white/8"
        data-testid="available-repositories"
      >
        {#each repositories as repository (repository.id)}
          <li hidden={!matches(repository)}>
            <label class="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-white/3">
              <input
                type="checkbox"
                class="k-checkbox"
                name="repositoryId"
                value={repository.id}
                bind:group={selected}
              />
              <span class="min-w-0 flex-1 truncate font-mono text-[13px] text-white"
                >{repository.fullName}</span
              >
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
    </form>
  {/if}

  {#snippet footer()}
    {#if connections.length > 0 && repositories.length > 0}
      <span class="mr-auto text-sm text-fg-muted tabular-nums" aria-live="polite">
        {$_('codeReport.repositories.selected', { values: { count: selected.length } })}
      </span>
    {/if}
    <button type="button" class="k-btn k-btn-secondary" onclick={() => (open = false)}
      >{$_('codeReport.services.cancel')}</button
    >
    {#if connections.length > 0 && repositories.length > 0}
      <button
        type="submit"
        form="form-add-repositories"
        class="k-btn k-btn-primary"
        disabled={submitting || selected.length === 0}
      >
        {submitting ? $_('codeReport.repositories.creating') : $_('codeReport.repositories.create')}
      </button>
    {/if}
  {/snippet}
</Modal>
