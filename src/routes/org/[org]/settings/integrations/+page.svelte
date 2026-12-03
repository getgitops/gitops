<script lang="ts">
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ExternalLink,
    GitBranch,
    LoaderCircle,
    Lock,
    Pencil,
    Plug,
    Plus,
    RefreshCw,
    Search,
    Trash2,
  } from '@lucide/svelte';
  import { onMount } from 'svelte';
  import { Field, Modal, Tabs, toast, type TabItem } from '#lib/components/ui';
  import { _, locale } from '#lib/i18n';
  import AddConnectionModal from './AddConnectionModal.svelte';
  import AnalysisDefaultsForm from './AnalysisDefaultsForm.svelte';
  import RenameConnectionModal from './RenameConnectionModal.svelte';
  import type { CatalogEntry, ConnectionView } from './types';

  type Props = {
    form?: {
      analysisError?: string;
      analysisFields?: Record<string, string>;
      branches?: string[];
      tools?: string[];
    } | null;
    data: {
      orgSlug: string;
      tab: 'connections' | 'repositories' | 'analysis';
      analysis: { branches: string[]; tools: string[] } | null;
      analysisTools: string[];
      filter: { connectionId: string; q: string; status: string };
      catalog: CatalogEntry[];
      connections: ConnectionView[];
      githubConfigured: boolean;
      canCreate: boolean;
      canUpdate: boolean;
      canDelete: boolean;
      outcome: { connected: string | null; error: string | null };
    };
  };
  let { data, form }: Props = $props();

  let syncing = $state<string | null>(null);

  const syncingNow = (connection: ConnectionView) =>
    connection.status === 'active' && !connection.lastSyncedAt && !connection.lastError;

  const tabs = $derived<TabItem[]>([
    {
      value: 'connections',
      label: $_('integrations.tabs.connections'),
      href: page.url.pathname,
    },
    {
      value: 'repositories',
      label: $_('integrations.tabs.repositories'),
      count: data.connections.reduce((total, connection) => total + connection.repositoryCount, 0),
      href: `${page.url.pathname}?tab=repositories`,
    },
    {
      value: 'analysis',
      label: $_('integrations.tabs.analysis'),
      href: `${page.url.pathname}?tab=analysis`,
    },
  ]);

  const relativeFormat = $derived(new Intl.RelativeTimeFormat($locale, { numeric: 'auto' }));
  function relativeTime(iso: string) {
    const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    const steps: [Intl.RelativeTimeFormatUnit, number][] = [
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
    ];
    for (const [unit, size] of steps) {
      if (Math.abs(seconds) >= size) return relativeFormat.format(Math.round(seconds / size), unit);
    }
    return relativeFormat.format(0, 'second');
  }

  const submitSync: SubmitFunction = ({ formData }) => {
    syncing = String(formData.get('connectionId') ?? 'all');
    return async ({ result, update }) => {
      syncing = null;
      if (result.type === 'success' && result.data?.synced) {
        const { name, summary } = result.data.synced as {
          name: string;
          summary: { added: number; updated: number; disconnected: number; total: number };
        };
        toast.success($_('integrations.sync.done', { values: { name, ...summary } }));
      } else if (result.type === 'success' && result.data?.syncedAll) {
        const results = result.data.syncedAll as { error: string | null }[];
        const failed = results.filter((entry) => entry.error).length;
        if (failed > 0) {
          toast.error($_('integrations.sync.doneWithErrors', { values: { count: failed } }));
        } else {
          toast.success($_('integrations.sync.doneAll', { values: { count: results.length } }));
        }
      } else if (result.type === 'failure') {
        toast.error(errorText(result.data?.error));
      } else if (result.type === 'error') {
        toast.error($_('integrations.errors.actionFailed'));
      }
      await update({ reset: false });
    };
  };

  // a connection just created syncs in the background: look again until it has finished
  onMount(() => {
    if (!data.connections.some(syncingNow)) return;
    let attempts = 0;
    const timer = setInterval(async () => {
      attempts += 1;
      await invalidateAll();
      if (attempts >= 10 || !data.connections.some(syncingNow)) clearInterval(timer);
    }, 3000);
    return () => clearInterval(timer);
  });

  let addOpen = $state(false);
  let renameOpen = $state(false);
  let renameTarget = $state<ConnectionView | null>(null);
  let removeOpen = $state(false);
  let removeTarget = $state<ConnectionView | null>(null);
  let removeConfirm = $state('');
  let removing = $state(false);

  const visible = $derived(
    data.connections.filter((connection) => connection.status !== 'removed'),
  );
  const removed = $derived(
    data.connections.filter((connection) => connection.status === 'removed'),
  );

  const dateFormat = $derived(
    new Intl.DateTimeFormat($locale, { dateStyle: 'medium', timeZone: 'UTC' }),
  );
  const formatDate = (iso: string) => dateFormat.format(new Date(iso));

  function errorText(code: unknown) {
    const key = `integrations.errors.${String(code ?? '')}`;
    const text = code ? $_(key) : key;
    return text === key ? $_('integrations.errors.actionFailed') : text;
  }

  // where the setup route sends the user back to: `?connected=<id>` or `?error=<code>`
  onMount(() => {
    const { connected, error } = data.outcome;
    if (!connected && !error) return;
    if (connected) {
      const connection = data.connections.find((candidate) => candidate.id === connected);
      toast.success(
        connection
          ? $_('integrations.connected', { values: { name: connection.name } })
          : $_('integrations.connectedGeneric'),
      );
    } else {
      toast.error(errorText(error));
    }
    // a reload must not repeat the toast
    const url = new URL(page.url.href);
    url.searchParams.delete('connected');
    url.searchParams.delete('error');
    replaceState(url, page.state);
  });

  function openRename(connection: ConnectionView) {
    renameTarget = connection;
    renameOpen = true;
  }

  function openRemove(connection: ConnectionView) {
    removeTarget = connection;
    removeConfirm = '';
    removeOpen = true;
  }

  const confirmRemove: SubmitFunction = ({ cancel }) => {
    if (!removeTarget || removeConfirm !== removeTarget.name) {
      cancel();
      return;
    }
    removing = true;
    return async ({ result }) => {
      removing = false;
      if (result.type === 'success') {
        removeOpen = false;
        toast.success($_('integrations.remove.done'));
        await invalidateAll();
      } else if (result.type === 'failure') {
        toast.error(errorText(result.data?.error));
      } else {
        toast.error($_('integrations.errors.actionFailed'));
      }
    };
  };

  const statusBadge = {
    active: 'k-badge k-badge-ok',
    suspended: 'k-badge k-badge-warn',
    removed: 'k-badge',
  } as const;
</script>

<svelte:head>
  <title>{$_('integrations.title')} · GitOps</title>
</svelte:head>

{#snippet connectionCard(connection: ConnectionView)}
  <li
    class="k-card flex flex-wrap items-start gap-3 p-4 {connection.status === 'removed'
      ? 'opacity-60'
      : ''}"
    data-connection-id={connection.id}
    data-testid="git-connection"
  >
    <span
      class="grid h-9 w-9 shrink-0 place-items-center rounded-lg {connection.status === 'active'
        ? 'bg-brand-500/12 text-brand-400'
        : 'bg-white/5 text-fg-subtle'}"
    >
      <GitBranch class="h-4 w-4" />
    </span>
    <div class="min-w-0 flex-1">
      <p class="flex flex-wrap items-center gap-2 text-sm font-medium text-white">
        {connection.name}
        <span class="k-badge h-5 px-2 text-[10px]"
          >{$_(`integrations.providers.${connection.provider}`)}</span
        >
        <span class="{statusBadge[connection.status]} h-5 px-2 text-[10px]">
          {$_(`integrations.status.${connection.status}`)}
        </span>
      </p>
      <p class="mt-0.5 truncate text-xs text-fg-subtle">
        <span class="font-mono">@{connection.accountLogin}</span>
        · {$_(`integrations.accountTypes.${connection.accountType}`)}
        · {$_('integrations.createdAt', { values: { date: formatDate(connection.createdAt) } })}
      </p>
      {#if connection.status !== 'removed'}
        <p class="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-fg-subtle">
          {#if syncingNow(connection)}
            <span class="inline-flex items-center gap-1 text-fg-muted" data-testid="syncing">
              <LoaderCircle class="h-3 w-3 animate-spin" />{$_('integrations.sync.syncing')}
            </span>
          {:else if connection.lastSyncedAt}
            <span title={connection.lastSyncedAt}>
              {$_('integrations.sync.last', {
                values: { time: relativeTime(connection.lastSyncedAt) },
              })}
            </span>
          {/if}
          <span>
            {$_('integrations.sync.repositories', { values: { count: connection.repositoryCount } })}
          </span>
        </p>
      {/if}
      {#if connection.lastError}
        <p class="mt-1 text-xs text-red-300">
          {$_('integrations.lastError', { values: { error: errorText(connection.lastError) } })}
        </p>
      {/if}
    </div>
    <div class="flex items-center gap-1">
      {#if data.canUpdate && connection.status === 'active'}
        <form method="POST" action="?/sync" use:enhance={submitSync}>
          <input type="hidden" name="connectionId" value={connection.id} />
          <button
            type="submit"
            class="k-btn k-btn-ghost k-btn-sm"
            disabled={syncing !== null}
            data-testid="sync-connection"
          >
            <RefreshCw class="h-4 w-4 {syncing === connection.id ? 'animate-spin' : ''}" />
            {$_('integrations.sync.action')}
          </button>
        </form>
      {/if}
      {#if connection.manageUrl}
        <a
          href={connection.manageUrl}
          target="_blank"
          rel="noopener noreferrer"
          class="k-btn k-btn-ghost k-btn-sm"
        >
          <ExternalLink class="h-4 w-4" />
          {$_('integrations.actions.manageOnProvider')}
        </a>
      {/if}
      {#if connection.status !== 'removed'}
        {#if data.canUpdate}
          <button
            type="button"
            class="k-btn k-btn-ghost k-btn-icon k-btn-sm"
            title={$_('integrations.actions.rename')}
            aria-label="{$_('integrations.actions.rename')}: {connection.name}"
            onclick={() => openRename(connection)}
          >
            <Pencil class="h-4 w-4" />
          </button>
        {/if}
        {#if data.canDelete}
          <button
            type="button"
            class="k-btn k-btn-ghost k-btn-icon k-btn-sm hover:text-red-400"
            title={$_('integrations.actions.remove')}
            aria-label="{$_('integrations.actions.remove')}: {connection.name}"
            onclick={() => openRemove(connection)}
          >
            <Trash2 class="h-4 w-4" />
          </button>
        {/if}
      {/if}
    </div>
  </li>
{/snippet}

<div class="space-y-6">
  <header class="flex flex-wrap items-start justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold text-white">{$_('integrations.title')}</h1>
      <p class="mt-1 max-w-2xl text-sm text-fg-muted">{$_('integrations.description')}</p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      {#if data.canUpdate && visible.some((connection) => connection.status === 'active')}
        <form method="POST" action="?/syncAll" use:enhance={submitSync}>
          <button
            type="submit"
            class="k-btn k-btn-secondary"
            disabled={syncing !== null}
            data-testid="sync-all"
          >
            <RefreshCw class="h-4 w-4 {syncing === 'all' ? 'animate-spin' : ''}" />
            {$_('integrations.sync.all')}
          </button>
        </form>
      {/if}
      {#if data.canCreate}
        <button
          type="button"
          class="k-btn k-btn-primary"
          onclick={() => (addOpen = true)}
          data-testid="add-connection"
        >
          <Plus class="h-4 w-4" />
          {$_('integrations.add')}
        </button>
      {/if}
    </div>
  </header>

  <Tabs items={tabs} value={data.tab} label={$_('integrations.tabs.label')} />

  {#if data.canCreate}
    <!-- without JavaScript the modal cannot open: the plain form does the same -->
    <noscript>
      <form method="POST" action="?/connect">
        <input type="hidden" name="provider" value="github" />
        <button type="submit" class="k-btn k-btn-primary" disabled={!data.githubConfigured}>
          {$_('integrations.add')} · {$_('integrations.providers.github')}
        </button>
      </form>
    </noscript>
  {/if}

  {#if data.tab === 'analysis' && data.analysis}
    <AnalysisDefaultsForm
      defaults={data.analysis}
      tools={data.analysisTools}
      canUpdate={data.canUpdate}
      {form}
    />
  {:else if data.tab === 'repositories'}
    <form method="GET" class="flex flex-wrap items-center gap-3" data-testid="catalog-filters">
      <input type="hidden" name="tab" value="repositories" />
      <label class="relative w-full sm:w-80">
        <Search
          class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle"
        />
        <input
          type="search"
          name="q"
          value={data.filter.q}
          placeholder={$_('integrations.catalog.searchPlaceholder')}
          aria-label={$_('integrations.catalog.searchPlaceholder')}
          class="k-input h-9 pl-9"
        />
      </label>
      <select
        name="connection"
        class="k-input h-9 w-auto"
        aria-label={$_('integrations.catalog.connection')}
        value={data.filter.connectionId}
      >
        <option value="">{$_('integrations.catalog.allConnections')}</option>
        {#each visible as connection (connection.id)}
          <option value={connection.id} selected={connection.id === data.filter.connectionId}
            >{connection.name}</option
          >
        {/each}
      </select>
      <select
        name="status"
        class="k-input h-9 w-auto"
        aria-label={$_('integrations.catalog.status')}
      >
        <option value="">{$_('integrations.catalog.allStatuses')}</option>
        {#each ['available', 'assigned', 'disconnected'] as status (status)}
          <option value={status} selected={status === data.filter.status}
            >{$_(`integrations.catalog.statuses.${status}`)}</option
          >
        {/each}
      </select>
      <button type="submit" class="k-btn k-btn-secondary k-btn-sm">
        {$_('integrations.catalog.filter')}
      </button>
      <span class="ml-auto text-xs text-fg-subtle tabular-nums">{data.catalog.length}</span>
    </form>

    {#if data.catalog.length === 0}
      <div class="k-card border-dashed px-6 py-10 text-center" data-testid="catalog-empty">
        <GitBranch class="mx-auto h-8 w-8 text-fg-subtle" />
        <p class="mt-3 text-sm font-medium text-fg">{$_('integrations.catalog.empty')}</p>
        <p class="mx-auto mt-1 max-w-md text-sm text-fg-muted">
          {$_('integrations.catalog.emptyHelp')}
        </p>
      </div>
    {:else}
      <div class="k-card overflow-x-auto">
        <table class="w-full text-left text-sm" data-testid="catalog">
          <thead class="border-b border-white/8 text-xs text-fg-subtle">
            <tr>
              <th scope="col" class="px-4 py-3 font-medium">{$_('integrations.catalog.repository')}</th>
              <th scope="col" class="px-4 py-3 font-medium">{$_('integrations.catalog.visibility')}</th>
              <th scope="col" class="px-4 py-3 font-medium">{$_('integrations.catalog.branch')}</th>
              <th scope="col" class="px-4 py-3 font-medium">{$_('integrations.catalog.status')}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-white/6">
            {#each data.catalog as entry (entry.id)}
              <tr data-testid="catalog-row" data-status={entry.status}>
                <td class="px-4 py-3">
                  <p class="text-xs text-fg-subtle">{entry.connectionName}</p>
                  <a
                    href={entry.htmlUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-mono text-[13px] text-white hover:text-brand-400"
                    >{entry.owner}/{entry.name}</a
                  >
                </td>
                <td class="px-4 py-3 text-fg-muted">
                  {#if entry.private}
                    <span class="inline-flex items-center gap-1"
                      ><Lock class="h-3.5 w-3.5" />{$_('integrations.catalog.private')}</span
                    >
                  {:else}
                    {$_('integrations.catalog.public')}
                  {/if}
                </td>
                <td class="px-4 py-3 font-mono text-[13px] text-fg-muted">{entry.defaultBranch}</td>
                <td class="px-4 py-3">
                  <div class="flex flex-wrap items-center gap-1.5">
                    {#if entry.status === 'assigned' && entry.project}
                      <a
                        href="/org/{data.orgSlug}/projects/{entry.project.slug}/code-report/services"
                        class="k-badge k-badge-brand"
                        >{$_('integrations.catalog.statuses.assigned')} · {entry.project.name}</a
                      >
                    {:else if entry.status === 'assigned'}
                      <span class="k-badge k-badge-brand"
                        >{$_('integrations.catalog.statuses.assigned')}</span
                      >
                    {:else if entry.status === 'disconnected'}
                      <span class="k-badge k-badge-warn"
                        >{$_('integrations.catalog.statuses.disconnected')}</span
                      >
                    {:else}
                      <span class="k-badge k-badge-ok"
                        >{$_('integrations.catalog.statuses.available')}</span
                      >
                    {/if}
                    {#if entry.archived}
                      <span class="k-badge">{$_('integrations.catalog.archived')}</span>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {:else}
  {#if visible.length === 0}
    <div class="k-card border-dashed px-6 py-10 text-center" data-testid="git-connections-empty">
      <Plug class="mx-auto h-8 w-8 text-fg-subtle" />
      <p class="mt-3 text-sm font-medium text-fg">{$_('integrations.empty.title')}</p>
      <p class="mx-auto mt-1 max-w-md text-sm text-fg-muted">
        {$_('integrations.empty.description')}
      </p>
      {#if data.canCreate}
        <button type="button" class="k-btn k-btn-primary mt-4" onclick={() => (addOpen = true)}>
          <Plus class="h-4 w-4" />
          {$_('integrations.add')}
        </button>
      {/if}
    </div>
  {:else}
    <ul class="space-y-3" data-testid="git-connections">
      {#each visible as connection (connection.id)}
        {@render connectionCard(connection)}
      {/each}
    </ul>
  {/if}

  {#if removed.length > 0}
    <details class="group" data-testid="git-connections-removed">
      <summary class="cursor-pointer text-sm font-medium text-fg-muted hover:text-fg">
        {$_('integrations.removedSection', { values: { count: removed.length } })}
      </summary>
      <ul class="mt-3 space-y-3">
        {#each removed as connection (connection.id)}
          {@render connectionCard(connection)}
        {/each}
      </ul>
    </details>
  {/if}
  {/if}
</div>

{#if data.canCreate}
  <AddConnectionModal bind:open={addOpen} githubConfigured={data.githubConfigured} />
{/if}

{#if data.canUpdate}
  <RenameConnectionModal bind:open={renameOpen} connection={renameTarget} />
{/if}

{#if data.canDelete}
  <Modal
    bind:open={removeOpen}
    role="alertdialog"
    size="sm"
    dismissible={!removing}
    title={$_('integrations.remove.title')}
    description={removeTarget
      ? $_('integrations.remove.description', { values: { name: removeTarget.name } })
      : ''}
  >
    {#snippet icon()}
      <span
        class="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-red-500/10 text-red-400"
        ><Trash2 class="h-5 w-5" /></span
      >
    {/snippet}
    {#if removeTarget}
      <form id="git-connection-remove" method="POST" action="?/remove" use:enhance={confirmRemove}>
        <input type="hidden" name="connectionId" value={removeTarget.id} />
        <Field
          label={$_('integrations.remove.typeToConfirm', { values: { name: removeTarget.name } })}
        >
          {#snippet children(control)}
            <input
              {...control}
              name="confirmName"
              class="k-input font-mono text-[13px]"
              autocomplete="off"
              data-autofocus
              bind:value={removeConfirm}
            />
          {/snippet}
        </Field>
      </form>
    {/if}
    {#snippet footer()}
      <button type="button" class="k-btn k-btn-secondary" onclick={() => (removeOpen = false)}>
        {$_('common.cancel')}
      </button>
      <button
        type="submit"
        form="git-connection-remove"
        class="k-btn k-btn-danger"
        disabled={removing || !removeTarget || removeConfirm !== removeTarget.name}
      >
        {#if removing}<LoaderCircle class="h-4 w-4 animate-spin" />{:else}<Trash2
            class="h-4 w-4"
          />{/if}
        {$_('integrations.remove.confirm')}
      </button>
    {/snippet}
  </Modal>
{/if}
