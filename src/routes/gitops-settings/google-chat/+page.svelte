<script lang="ts">
  import { Bot, CircleAlert, CircleCheck, Copy, Info, MessageSquare } from '@lucide/svelte';
  import { toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success($_('clusterSettings.slack.copied'));
    } catch {
      toast.error($_('alerts.wizard.failed'));
    }
  }
</script>

<svelte:head>
  <title>{$_('clusterSettings.googleChat.title')} - {$_('clusterSettings.title')}</title>
</svelte:head>

<div class="space-y-6">
  <header class="max-w-2xl">
    <h1 class="text-2xl font-semibold tracking-tight text-white">
      {$_('clusterSettings.googleChat.title')}
    </h1>
    <p class="mt-1 text-sm text-fg-muted">{$_('clusterSettings.googleChat.description')}</p>
  </header>

  <section class="k-card">
    <div class="flex items-start gap-4 px-6 py-5">
      <span
        class="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-brand-500/30 bg-brand-500/10 text-brand-400"
        ><MessageSquare class="h-5 w-5" /></span
      >
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="font-semibold text-white">{$_('clusterSettings.googleChat.statusTitle')}</h2>
          {#if data.enabled}
            <span class="k-badge k-badge-ok" data-testid="google-chat-status">
              <CircleCheck class="h-3.5 w-3.5" />{$_('clusterSettings.googleChat.enabled')}
            </span>
          {:else}
            <span class="k-badge" data-testid="google-chat-status">
              {$_('clusterSettings.googleChat.disabled')}
            </span>
          {/if}
        </div>
        <p class="mt-1 text-sm text-fg-muted">
          {data.enabled
            ? $_('clusterSettings.googleChat.enabledHelp')
            : $_('clusterSettings.googleChat.disabledHelp')}
        </p>
      </div>
    </div>
  </section>

  <section class="k-card">
    <div class="flex items-start gap-4 px-6 py-5">
      <span
        class="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-brand-500/30 bg-brand-500/10 text-brand-400"
        ><Bot class="h-5 w-5" /></span
      >
      <div class="min-w-0 flex-1 space-y-3">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="font-semibold text-white">{$_('clusterSettings.googleChat.appTitle')}</h2>
          {#if data.app.configured}
            <span class="k-badge k-badge-ok" data-testid="google-chat-app-status">
              <CircleCheck class="h-3.5 w-3.5" />{$_('clusterSettings.googleChat.appConfigured')}
            </span>
          {:else if data.app.reason === 'invalid'}
            <span class="k-badge k-badge-danger" data-testid="google-chat-app-status">
              <CircleAlert class="h-3.5 w-3.5" />{$_('clusterSettings.googleChat.appInvalid')}
            </span>
          {:else}
            <span class="k-badge" data-testid="google-chat-app-status">
              {$_('clusterSettings.googleChat.appNotConfigured')}
            </span>
          {/if}
        </div>
        <p class="text-sm text-fg-muted">{$_('clusterSettings.googleChat.appHelp')}</p>
        {#if data.app.configured}
          <p class="text-xs text-fg-subtle">
            {$_('clusterSettings.googleChat.appProject', {
              values: { project: data.app.projectNumber },
            })}
          </p>
        {/if}
        <div class="space-y-1.5">
          <p class="text-xs text-fg-subtle">{$_('clusterSettings.googleChat.appEndpoint')}</p>
          <div class="flex items-center gap-2">
            <code
              class="min-w-0 flex-1 truncate rounded-lg bg-ink-900 px-3 py-2 font-mono text-xs text-white"
              data-testid="google-chat-events-url">{data.eventsUrl}</code
            >
            <button
              type="button"
              class="k-btn k-btn-ghost k-btn-icon k-btn-sm"
              aria-label={$_('clusterSettings.slack.copy')}
              title={$_('clusterSettings.slack.copy')}
              onclick={() => copy(data.eventsUrl)}><Copy class="h-4 w-4" /></button
            >
          </div>
        </div>
        <p
          class="flex items-start gap-1.5 text-xs text-warn"
          data-testid="google-chat-addon-warning"
        >
          <CircleAlert class="mt-0.5 h-3.5 w-3.5 shrink-0" />{$_(
            'clusterSettings.googleChat.appAddonWarning',
          )}
        </p>
        <p class="text-xs text-fg-subtle">{$_('clusterSettings.googleChat.appCommand')}</p>
        <pre
          class="overflow-auto rounded-lg bg-ink-900 p-3 font-mono text-xs text-white">GOOGLE_CHAT_APP_CREDENTIALS=/ruta/clave.json
GOOGLE_CHAT_APP_PROJECT_NUMBER=…</pre>
      </div>
    </div>
  </section>

  <section class="k-card space-y-5 px-6 py-5">
    <h2 class="font-semibold text-white">{$_('clusterSettings.googleChat.setupTitle')}</h2>
    <ol class="list-decimal space-y-5 pl-5 text-sm text-fg-muted marker:text-fg-subtle">
      <li class="space-y-2">
        <p>{$_('clusterSettings.googleChat.step1')}</p>
        <pre
          class="overflow-auto rounded-lg bg-ink-900 p-3 font-mono text-xs text-white">GOOGLE_CHAT_ENABLED=true</pre>
      </li>
      <li class="space-y-2">
        <p>{$_('clusterSettings.googleChat.step2')}</p>
      </li>
      <li class="space-y-2">
        <p>{$_('clusterSettings.googleChat.step3')}</p>
      </li>
    </ol>
    <p class="flex items-start gap-1.5 border-t border-white/8 pt-4 text-xs text-fg-subtle">
      <Info class="mt-0.5 h-3.5 w-3.5 shrink-0" />{$_('clusterSettings.googleChat.disableNote')}
    </p>
  </section>
</div>
