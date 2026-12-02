<!-- Solo se ve cuando la GitHub App se instaló desde github.com sin pasar por GitOps. -->
<script lang="ts">
  import { ArrowRight } from '@lucide/svelte';
  import AuthShell from '#lib/components/AuthShell.svelte';
  import { _ } from '#lib/i18n';
</script>

<svelte:head>
  <title>{$_('integrations.setup.title')} - GitOps</title>
</svelte:head>

<AuthShell eyebrow="GitOps" title={$_('integrations.setup.title')}>
  <p class="mb-6 text-sm text-fg-muted" data-testid="github-setup-no-state">
    {$_('integrations.setup.description')}
  </p>
  <a href="/org" class="k-btn k-btn-primary w-full">
    {$_('integrations.setup.back')}
    <ArrowRight class="h-4 w-4" />
  </a>
</AuthShell>
