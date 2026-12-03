<!--
  "Analizar ahora": encola la rama por defecto del repositorio. Lleva su propio formulario
  (los formularios no se anidan), así que se puede usar en la cabecera y dentro de Ajustes.
-->
<script lang="ts">
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { LoaderCircle, Play } from '@lucide/svelte';
  import { toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';

  type Props = { defaultBranch: string | null; testid?: string };
  let { defaultBranch, testid = 'analyze-now' }: Props = $props();

  let analyzing = $state(false);
  const analyzeErrors: Record<string, string> = {
    forbidden: 'integrations.errors.forbidden',
    rate_limited: 'codeReport.analysis.analyzeRateLimited',
    queue_full: 'codeReport.analysis.analyzeQueueFull',
    disabled: 'codeReport.analysis.workersDisabled',
  };

  const submit: SubmitFunction = () => {
    analyzing = true;
    return async ({ result }) => {
      analyzing = false;
      if (result.type === 'success') {
        toast.success($_('codeReport.analysis.analyzeQueued'));
        await invalidateAll();
      } else if (result.type === 'failure') {
        const code = (result.data as { analyzeError?: string } | undefined)?.analyzeError ?? '';
        toast.error($_(analyzeErrors[code] ?? 'codeReport.analysis.analyzeFailed'));
      } else {
        toast.error($_('integrations.errors.actionFailed'));
      }
    };
  };
</script>

<form method="POST" action="?/analyzeNow" use:enhance={submit} class="inline-flex">
  <button
    type="submit"
    class="k-btn k-btn-secondary k-btn-sm"
    disabled={analyzing}
    title={$_('codeReport.analysis.analyzeNowHelp', { values: { branch: defaultBranch ?? '—' } })}
    data-testid={testid}
  >
    {#if analyzing}<LoaderCircle class="h-3.5 w-3.5 animate-spin" />{:else}<Play
        class="h-3.5 w-3.5"
      />{/if}
    {$_('codeReport.analysis.analyzeNow')}
  </button>
</form>
