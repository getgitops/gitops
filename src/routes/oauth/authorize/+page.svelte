<!--
  Pantalla de consentimiento OAuth del conector MCP (ADR 0006). Formulario POST normal: funciona
  sin JavaScript. Los parámetros viajan en campos ocultos y la action los revalida en servidor.
-->
<script lang="ts">
  import { Check, ShieldAlert, X } from '@lucide/svelte';
  import AuthShell from '#lib/components/AuthShell.svelte';
  import AuthNotice from '#lib/components/AuthNotice.svelte';
  import { _ } from '#lib/i18n';

  type Data =
    | { invalid: string }
    | {
        invalid: null;
        clientName: string;
        redirectHost: string;
        params: Record<string, string | null>;
      };

  let { data }: { data: Data & { user?: { username: string; email: string | null } | null } } =
    $props();
</script>

<svelte:head>
  <title>{$_('oauth.title')} - GitOps</title>
</svelte:head>

{#if data.invalid !== null}
  <AuthShell eyebrow={$_('oauth.eyebrow')} title={$_('oauth.errorTitle')}>
    <AuthNotice tone="error">
      {data.invalid === 'invalid_redirect_uri'
        ? $_('oauth.errorInvalidRedirect')
        : $_('oauth.errorUnknownClient')}
    </AuthNotice>
    <a href="/" class="k-btn k-btn-secondary mt-6 w-full">{$_('oauth.backToGitops')}</a>
  </AuthShell>
{:else}
  <AuthShell
    eyebrow={$_('oauth.eyebrow')}
    title={$_('oauth.title')}
    subtitle={$_('oauth.consentSubtitle')}
  >
    <dl class="space-y-4 text-sm">
      <div>
        <dt class="k-label">{$_('oauth.clientName')}</dt>
        <dd class="text-base font-semibold text-white">{data.clientName}</dd>
        <dd class="mt-1 text-xs text-fg-subtle">{$_('oauth.clientNameNote')}</dd>
      </div>
      <div>
        <dt class="k-label">{$_('oauth.redirectsTo')}</dt>
        <dd class="font-mono text-base font-semibold text-brand-300 break-all">
          {data.redirectHost}
        </dd>
      </div>
      {#if data.user}
        <div>
          <dt class="k-label">{$_('oauth.signedInAs')}</dt>
          <dd class="text-fg">
            {data.user.username}{data.user.email ? ` (${data.user.email})` : ''}
          </dd>
        </div>
      {/if}
    </dl>

    <div
      class="mt-6 flex items-start gap-3 rounded-lg border border-white/10 bg-white/4 p-3 text-sm text-fg"
    >
      <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0 text-brand-400" />
      <p>{$_('oauth.warning')}</p>
    </div>

    <form method="POST" action="?/decision" class="mt-6 grid grid-cols-2 gap-3">
      {#each Object.entries(data.params) as [name, value] (name)}
        {#if value !== null}<input type="hidden" {name} {value} />{/if}
      {/each}
      <button type="submit" name="decision" value="deny" class="k-btn k-btn-secondary">
        <X class="h-4 w-4" />{$_('oauth.deny')}
      </button>
      <button type="submit" name="decision" value="allow" class="k-btn k-btn-primary">
        <Check class="h-4 w-4" />{$_('oauth.allow')}
      </button>
    </form>
  </AuthShell>
{/if}
