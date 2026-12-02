<script lang="ts">
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ExternalLink,
    GitBranch,
    LoaderCircle,
    Pencil,
    Plug,
    Plus,
    Trash2,
  } from '@lucide/svelte';
  import { onMount } from 'svelte';
  import { Field, Modal, toast } from '#lib/components/ui';
  import { _, locale } from '#lib/i18n';
  import AddConnectionModal from './AddConnectionModal.svelte';
  import RenameConnectionModal from './RenameConnectionModal.svelte';
  import type { ConnectionView } from './types';

  type Props = {
    data: {
      connections: ConnectionView[];
      githubConfigured: boolean;
      canCreate: boolean;
      canUpdate: boolean;
      canDelete: boolean;
      outcome: { connected: string | null; error: string | null };
    };
  };
  let { data }: Props = $props();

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
      {#if connection.lastError}
        <p class="mt-1 text-xs text-red-300">
          {$_('integrations.lastError', { values: { error: errorText(connection.lastError) } })}
        </p>
      {/if}
    </div>
    <div class="flex items-center gap-1">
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
    {#if data.canCreate}
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="k-btn k-btn-primary"
          onclick={() => (addOpen = true)}
          data-testid="add-connection"
        >
          <Plus class="h-4 w-4" />
          {$_('integrations.add')}
        </button>
      </div>
    {/if}
  </header>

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
