<!--
  Perfil del usuario: cuenta (email), contraseña, claves de API personales, idioma y conexiones.
  Una clave "para MCP" se muestra con su snippet de conexión una sola vez, junto al token.
-->
<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import {
    Bot,
    ShieldCheck,
    Languages,
    LoaderCircle,
    LockKeyhole,
    Check,
    Copy,
    KeyRound,
    Mail,
    Plus,
    RefreshCw,
    Save,
    Trash2,
    UserRound,
  } from '@lucide/svelte';
  import { Field, Modal, toast } from '#lib/components/ui';
  import { openConnectAgent } from '#lib/components/mcp/connect-agent.svelte';
  import { _, setLocale, SUPPORTED_LOCALES, type SupportedLocale } from '#lib/i18n';

  type ApiKeyRow = {
    id: string;
    name: string;
    keyPrefix: string;
    expiresAt: string | null;
    lastUsedAt: string | null;
    createdAt: string;
    audience: 'api' | 'mcp';
    oauthClientId?: string | null;
    refreshExpiresAt?: string | null;
  };
  type AgentKeyRow = ApiKeyRow & { active: boolean };

  let {
    data,
    form,
  }: {
    data: {
      user: { id: string; username: string; email: string | null };
      gcpConnected: boolean;
      apiKeys: ApiKeyRow[];
      agentKeys: AgentKeyRow[];
      mcpUrl?: string | null;
    };
    form: {
      section?: string;
      message?: string;
      createdKey?: string;
      createdAudience?: 'api' | 'mcp';
    } | null;
  } = $props();

  const MCP_URL = 'https://mcp.cloud.getgitops.com/mcp';
  // el token solo existe en la respuesta de crear o regenerar; sin JavaScript llega en `form`
  const createdToken = $derived(form?.section === 'apiKeys' ? (form.createdKey ?? null) : null);
  const mcpCommand = $derived(
    `claude mcp add --transport http gitops ${MCP_URL} --header "Authorization: Bearer ${createdToken}"`,
  );
  const mcpJson = $derived(
    JSON.stringify(
      {
        mcpServers: {
          gitops: {
            type: 'http',
            url: MCP_URL,
            headers: { Authorization: `Bearer ${createdToken}` },
          },
        },
      },
      null,
      2,
    ),
  );
  let copiedId = $state<string | null>(null);

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copiedId = id;
      setTimeout(() => (copiedId = null), 2000);
    } catch {
      toast.error($_('common.error'));
    }
  }

  // revocar (claves de API y agentes) siempre pide confirmación
  let revokeTarget = $state<{ id: string; name: string } | null>(null);
  let revokeOpen = $state(false);
  let revoking = $state(false);

  function askRevoke(key: { id: string; name: string }) {
    revokeTarget = { id: key.id, name: key.name };
    revokeOpen = true;
  }

  const submitRevoke: SubmitFunction = () => {
    revoking = true;
    return async ({ result, update }) => {
      revoking = false;
      if (result.type === 'success') {
        revokeOpen = false;
        toast.success($_('profile.apiKeyRevoked'));
        await update();
      } else {
        toast.error($_('profile.keyFailed'));
      }
    };
  };

  function formatDate(value: string | null) {
    return value ? new Date(value).toLocaleDateString(currentLocale) : $_('profile.never');
  }

  // valor inicial; tras guardar, el campo ya tiene lo que se guardó
  let email = $state(untrack(() => data.user.email ?? ''));
  const emailDirty = $derived(email.trim() !== (data.user.email ?? ''));
  let savingEmail = $state(false);
  let savingPassword = $state(false);
  let currentLocale = $state<SupportedLocale>('es');

  onMount(() => {
    try {
      currentLocale = (localStorage.getItem('gitops-locale') as SupportedLocale) ?? 'es';
    } catch {
      // sin almacenamiento: se queda el idioma por defecto
    }
  });

  const initials = $derived(
    data.user.username
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase(),
  );

  function feedback(code: unknown, fallback: unknown) {
    return typeof code === 'string' ? $_(`profile.feedback.${code}`) : String(fallback ?? '');
  }

  const submitEmail: SubmitFunction = () => {
    savingEmail = true;
    return async ({ result, update }) => {
      savingEmail = false;
      if (result.type === 'success') {
        toast.success(feedback(result.data?.code, result.data?.message));
        await update({ reset: false });
      } else if (result.type === 'failure') {
        toast.error(feedback(result.data?.code, result.data?.message));
      } else {
        await update();
      }
    };
  };

  const submitPassword: SubmitFunction = () => {
    savingPassword = true;
    return async ({ result, update }) => {
      savingPassword = false;
      if (result.type === 'success') {
        toast.success(feedback(result.data?.code, result.data?.message));
        await update(); // vacía los campos
      } else if (result.type === 'failure') {
        toast.error(feedback(result.data?.code, result.data?.message));
      } else {
        await update();
      }
    };
  };

  function changeLocale(lang: SupportedLocale) {
    if (lang === currentLocale) return;
    currentLocale = lang;
    setLocale(lang);
    toast.success($_('profile.languageSaved'));
  }
</script>

<svelte:head>
  <title>{$_('profile.title')} - GitOps</title>
</svelte:head>

<div class="mx-auto max-w-4xl space-y-6">
  <header class="flex flex-wrap items-center gap-4">
    <span
      class="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-linear-to-br from-brand-400 to-brand-700 text-lg font-semibold text-white"
      aria-hidden="true">{initials}</span
    >
    <div class="min-w-0">
      <h1 class="truncate text-2xl font-semibold tracking-tight text-white">
        {data.user.username}
      </h1>
      <p class="mt-0.5 text-sm text-fg-muted">{data.user.email || $_('profile.notSet')}</p>
    </div>
  </header>

  <div class="grid gap-6 lg:grid-cols-2">
    <!-- Cuenta -->
    <form
      method="POST"
      action="?/updateProfile"
      use:enhance={submitEmail}
      class="k-card flex flex-col"
    >
      <div class="flex items-start gap-3 border-b border-white/8 px-5 py-4">
        <UserRound class="mt-0.5 h-4 w-4 text-brand-400" />
        <div>
          <h2 class="text-sm font-semibold text-white">{$_('profile.accountInformation')}</h2>
          <p class="mt-0.5 text-xs text-fg-subtle">{$_('profile.subtitle')}</p>
        </div>
      </div>
      <div class="flex-1 space-y-5 p-5">
        <div>
          <p class="k-label">{$_('profile.username')}</p>
          <p class="font-mono text-sm text-fg">{data.user.username}</p>
        </div>
        <Field id="email" label={$_('profile.email')}>
          {#snippet children(control)}
            <input
              {...control}
              name="email"
              type="email"
              autocomplete="email"
              class="k-input"
              placeholder="you@example.com"
              bind:value={email}
            />
          {/snippet}
        </Field>
      </div>
      <div class="flex justify-end rounded-b-2xl border-t border-white/8 bg-ink-900/60 px-5 py-3">
        <button type="submit" class="k-btn k-btn-primary" disabled={savingEmail || !emailDirty}>
          {#if savingEmail}<LoaderCircle class="h-4 w-4 animate-spin" />{:else}<Save
              class="h-4 w-4"
            />{/if}
          {$_('profile.saveChanges')}
        </button>
      </div>
    </form>

    <!-- Contraseña -->
    <form
      method="POST"
      action="?/updatePassword"
      use:enhance={submitPassword}
      class="k-card flex flex-col"
    >
      <div class="flex items-start gap-3 border-b border-white/8 px-5 py-4">
        <LockKeyhole class="mt-0.5 h-4 w-4 text-brand-400" />
        <h2 class="text-sm font-semibold text-white">{$_('profile.password')}</h2>
      </div>
      <div class="flex-1 space-y-5 p-5">
        <Field id="currentPassword" label={$_('profile.currentPassword')}>
          {#snippet children(control)}
            <input
              {...control}
              name="currentPassword"
              type="password"
              autocomplete="current-password"
              class="k-input"
            />
          {/snippet}
        </Field>
        <div class="grid gap-5 sm:grid-cols-2">
          <Field
            id="newPassword"
            label={$_('profile.newPassword')}
            help={$_('profile.passwordHint')}
          >
            {#snippet children(control)}
              <input
                {...control}
                name="newPassword"
                type="password"
                autocomplete="new-password"
                minlength="8"
                class="k-input"
              />
            {/snippet}
          </Field>
          <Field id="confirmPassword" label={$_('profile.confirmPassword')}>
            {#snippet children(control)}
              <input
                {...control}
                name="confirmPassword"
                type="password"
                autocomplete="new-password"
                class="k-input"
              />
            {/snippet}
          </Field>
        </div>
      </div>
      <div class="flex justify-end rounded-b-2xl border-t border-white/8 bg-ink-900/60 px-5 py-3">
        <button type="submit" class="k-btn k-btn-secondary" disabled={savingPassword}>
          {#if savingPassword}<LoaderCircle class="h-4 w-4 animate-spin" />{/if}
          {$_('profile.updatePassword')}
        </button>
      </div>
    </form>
  </div>

  <!-- Agentes IA conectados -->
  {#if data.mcpUrl || data.agentKeys.length > 0}
    <section class="k-card" aria-labelledby="agents-title" id="agents">
      <div class="flex items-start gap-3 border-b border-white/8 px-5 py-4">
        <Bot class="mt-0.5 h-4 w-4 text-brand-400" />
        <div>
          <h2 id="agents-title" class="text-sm font-semibold text-white">
            {$_('profile.agents.title')}
          </h2>
          <p class="text-xs text-fg-subtle">{$_('profile.agents.description')}</p>
        </div>
      </div>

      {#if data.mcpUrl}
        <div
          class="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 px-5 py-4"
        >
          <div>
            <p class="text-sm font-medium text-white">{$_('profile.agents.connectTitle')}</p>
            <p class="text-xs text-fg-subtle">{$_('profile.agents.connectDescription')}</p>
          </div>
          <button
            type="button"
            class="k-btn k-btn-primary"
            data-testid="connect-agent"
            onclick={openConnectAgent}
          >
            <Plus class="h-4 w-4" />{$_('profile.agents.connectButton')}
          </button>
        </div>
      {/if}

      {#if data.agentKeys.length === 0}
        <p class="px-5 py-6 text-sm text-fg-muted">{$_('profile.agents.empty')}</p>
      {:else}
        <ul class="divide-y divide-white/5" data-testid="agent-connections">
          {#each data.agentKeys as key (key.id)}
            <li class="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div class="min-w-0">
                <p class="flex items-center gap-2 font-medium text-white">
                  <span class="truncate">{key.name}</span>
                  <span class="k-badge"
                    >{key.oauthClientId ? $_('profile.oauthBadge') : $_('profile.mcpBadge')}</span
                  >
                  {#if key.active}<span class="k-badge k-badge-ok"
                      >{$_('profile.agents.connectedBadge')}</span
                    >{:else}<span class="k-badge k-badge-warn"
                      >{$_('profile.agents.expiredBadge')}</span
                    >{/if}
                </p>
                <p class="mt-0.5 font-mono text-xs text-fg-subtle">
                  {#if key.oauthClientId}
                    {$_('profile.agents.client')}
                    {key.oauthClientId.slice(0, 8)}… · {$_('profile.agents.createdAt')}
                    {formatDate(key.createdAt)} · {$_('profile.lastUsed')}
                    {formatDate(key.lastUsedAt)} · {$_('profile.oauthConnectedUntil')}
                    {formatDate(key.refreshExpiresAt ?? null)}
                  {:else}
                    {key.keyPrefix}… · {$_('profile.agents.createdAt')}
                    {formatDate(key.createdAt)} · {$_('profile.lastUsed')}
                    {formatDate(key.lastUsedAt)} · {$_('profile.expires')}
                    {formatDate(key.expiresAt)}
                  {/if}
                </p>
              </div>
              <button
                type="button"
                class="k-btn k-btn-ghost k-btn-sm hover:text-red-400"
                aria-label={$_('profile.agents.revokeAria', { values: { name: key.name } })}
                onclick={() => askRevoke(key)}
              >
                <Trash2 class="h-3.5 w-3.5" />{$_('profile.revoke')}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}

  <!-- Claves de API -->
  <section class="k-card" aria-labelledby="api-keys-title" id="api-keys">
    <div class="flex items-start gap-3 border-b border-white/8 px-5 py-4">
      <KeyRound class="mt-0.5 h-4 w-4 text-fg-subtle" />
      <div>
        <h2 id="api-keys-title" class="text-sm font-semibold text-white">
          {$_('profile.apiKeys')}
        </h2>
        <p class="text-xs text-fg-subtle">{$_('profile.apiKeysDescription')}</p>
      </div>
    </div>

    {#if createdToken}
      <div class="space-y-4 border-b border-white/8 px-5 py-4" role="status">
        <p class="flex items-center gap-2 text-sm font-medium text-white">
          <Check class="h-4 w-4 text-ok" />{$_('profile.copyNow')}
        </p>
        <div class="flex gap-2">
          <input
            class="k-input font-mono text-xs"
            readonly
            value={createdToken}
            aria-label={$_('profile.token')}
          />
          <button
            type="button"
            class="k-btn k-btn-secondary shrink-0"
            onclick={() => copyText('token', createdToken)}
          >
            {#if copiedId === 'token'}<Check class="h-4 w-4 text-ok" />{$_(
                'profile.copied',
              )}{:else}<Copy class="h-4 w-4" />{$_('profile.copy')}{/if}
          </button>
        </div>
        {#if form?.createdAudience === 'mcp'}
          <div class="space-y-3">
            <p class="text-sm font-medium text-white">{$_('profile.mcpSnippetTitle')}</p>
            <p class="text-xs text-fg-subtle">{$_('profile.mcpSnippetOnce')}</p>
            {#each [{ id: 'cli', label: $_('profile.mcpSnippetCli'), text: mcpCommand }, { id: 'json', label: $_('profile.mcpSnippetJson'), text: mcpJson }] as snippet (snippet.id)}
              <div>
                <div class="mb-1 flex items-center justify-between gap-2">
                  <p class="k-label mb-0">{snippet.label}</p>
                  <button
                    type="button"
                    class="k-btn k-btn-ghost k-btn-sm"
                    onclick={() => copyText(snippet.id, snippet.text)}
                  >
                    {#if copiedId === snippet.id}<Check class="h-3.5 w-3.5 text-ok" />{$_(
                        'profile.copied',
                      )}{:else}<Copy class="h-3.5 w-3.5" />{$_('profile.copy')}{/if}
                  </button>
                </div>
                <pre
                  class="overflow-x-auto rounded-lg border border-white/8 bg-ink-950 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-fg">{snippet.text}</pre>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <form
      method="POST"
      action="?/createApiKey"
      use:enhance
      class="grid gap-4 border-b border-white/8 px-5 py-4 sm:grid-cols-[1fr_10rem]"
    >
      <Field id="api-key-name" label={$_('profile.name')} required>
        {#snippet children(control)}
          <input
            {...control}
            name="name"
            class="k-input"
            placeholder={$_('profile.namePlaceholder')}
          />
        {/snippet}
      </Field>
      <Field id="api-key-expires" label={$_('profile.expiration')}>
        {#snippet children(control)}
          <select {...control} name="expiresInDays" class="k-input">
            <option value="30">30 {$_('profile.days')}</option>
            <option value="90" selected>90 {$_('profile.days')}</option>
            <option value="365">365 {$_('profile.days')}</option>
            <option value="">{$_('profile.never')}</option>
          </select>
        {/snippet}
      </Field>
      <Field id="api-key-mcp" label={$_('profile.mcpOption')} help={$_('profile.mcpOptionHelp')}>
        {#snippet children(control)}
          <input {...control} type="checkbox" name="mcp" class="k-checkbox" />
        {/snippet}
      </Field>
      <div class="flex items-end sm:col-start-2">
        <button class="k-btn k-btn-primary w-full">
          <Plus class="h-4 w-4" />{$_('profile.createApiKey')}
        </button>
      </div>
    </form>

    {#if data.apiKeys.length === 0}
      <p class="px-5 py-6 text-sm text-fg-muted">{$_('profile.noApiKeys')}</p>
    {:else}
      <ul class="divide-y divide-white/5">
        {#each data.apiKeys as key (key.id)}
          <li class="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <div class="min-w-0">
              <p class="flex items-center gap-2 font-medium text-white">
                <span class="truncate">{key.name}</span>
                {#if key.oauthClientId}<span class="k-badge">{$_('profile.oauthBadge')}</span
                  >{:else if key.audience === 'mcp'}<span class="k-badge"
                    >{$_('profile.mcpBadge')}</span
                  >{/if}
              </p>
              <p class="mt-0.5 font-mono text-xs text-fg-subtle">
                {#if key.oauthClientId}
                  {$_('profile.oauthConnectedUntil')}
                  {formatDate(key.refreshExpiresAt ?? null)} · {$_('profile.lastUsed')}
                  {formatDate(key.lastUsedAt)}
                {:else}
                  {key.keyPrefix}… · {$_('profile.expires')}
                  {formatDate(key.expiresAt)} · {$_('profile.lastUsed')}
                  {formatDate(key.lastUsedAt)}
                {/if}
              </p>
            </div>
            <div class="flex items-center gap-1">
              {#if !key.oauthClientId}
                <form method="POST" action="?/regenerateApiKey" use:enhance>
                  <input type="hidden" name="keyId" value={key.id} />
                  <button class="k-btn k-btn-ghost k-btn-sm">
                    <RefreshCw class="h-3.5 w-3.5" />{$_('profile.regenerate')}
                  </button>
                </form>
              {/if}
              <button
                type="button"
                class="k-btn k-btn-ghost k-btn-sm hover:text-red-400"
                aria-label={$_('profile.agents.revokeAria', { values: { name: key.name } })}
                onclick={() => askRevoke(key)}
              >
                <Trash2 class="h-3.5 w-3.5" />{$_('profile.revoke')}
              </button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <!-- Preferencias -->
  <section class="k-card" aria-labelledby="preferences-title">
    <h2
      id="preferences-title"
      class="border-b border-white/8 px-5 py-4 text-sm font-semibold text-white"
    >
      {$_('profile.preferences')}
    </h2>
    <div class="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
      <div class="flex items-start gap-3">
        <Languages class="mt-0.5 h-4 w-4 text-fg-subtle" />
        <div>
          <p class="text-sm font-medium text-white">{$_('profile.language')}</p>
          <p class="text-xs text-fg-subtle">{$_('profile.languageDescription')}</p>
        </div>
      </div>
      <div
        class="inline-flex rounded-[0.625rem] border border-white/10 bg-ink-900 p-0.5"
        role="radiogroup"
        aria-label={$_('profile.language')}
      >
        {#each SUPPORTED_LOCALES as lang (lang)}
          <button
            type="button"
            role="radio"
            aria-checked={currentLocale === lang}
            class="h-8 rounded-md px-3 text-sm font-medium transition-colors {currentLocale === lang
              ? 'bg-white/10 text-white'
              : 'text-fg-subtle hover:text-fg'}"
            onclick={() => changeLocale(lang)}
          >
            {lang === 'es' ? $_('profile.spanish') : $_('profile.english')}
          </button>
        {/each}
      </div>
    </div>
  </section>

  <!-- Conexiones -->
  <section class="k-card" aria-labelledby="connections-title">
    <h2
      id="connections-title"
      class="border-b border-white/8 px-5 py-4 text-sm font-semibold text-white"
    >
      {$_('profile.connections')}
    </h2>
    <div class="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
      <div class="flex items-start gap-3">
        <ShieldCheck class="mt-0.5 h-4 w-4 text-fg-subtle" />
        <div>
          <p class="text-sm font-medium text-white">{$_('profile.googleSso')}</p>
          <p class="text-xs text-fg-subtle">{$_('profile.gcpDescription')}</p>
        </div>
      </div>
      <span class="k-badge {data.gcpConnected ? 'k-badge-ok' : ''}">
        <span class="h-1.5 w-1.5 rounded-full {data.gcpConnected ? 'bg-ok' : 'bg-fg-subtle'}"
        ></span>
        {data.gcpConnected ? $_('profile.connected') : $_('profile.notConnected')}
      </span>
    </div>
    <div class="flex items-center gap-3 border-t border-white/8 px-5 py-3 text-xs text-fg-subtle">
      <Mail class="h-3.5 w-3.5" />{data.user.email || $_('profile.notSet')}
    </div>
  </section>
</div>

<Modal
  bind:open={revokeOpen}
  role="alertdialog"
  size="sm"
  title={$_('profile.agents.revokeTitle')}
  description={revokeTarget
    ? $_('profile.agents.revokeDescription', { values: { name: revokeTarget.name } })
    : undefined}
  dismissible={!revoking}
>
  <form id="revoke-key-form" method="POST" action="?/revokeApiKey" use:enhance={submitRevoke}>
    <input type="hidden" name="keyId" value={revokeTarget?.id ?? ''} />
  </form>
  {#snippet footer()}
    <button
      type="button"
      class="k-btn k-btn-secondary"
      data-autofocus
      disabled={revoking}
      onclick={() => (revokeOpen = false)}>{$_('profile.cancel')}</button
    >
    <button type="submit" form="revoke-key-form" class="k-btn k-btn-danger" disabled={revoking}>
      {#if revoking}<LoaderCircle class="h-4 w-4 animate-spin" />{/if}
      {$_('profile.agents.revokeConfirm')}
    </button>
  {/snippet}
</Modal>
