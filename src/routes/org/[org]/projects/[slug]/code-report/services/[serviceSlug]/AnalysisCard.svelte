<script lang="ts">
  import { untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { LoaderCircle, Play, Save } from '@lucide/svelte';
  import BranchPatternsField from '#lib/components/integrations/BranchPatternsField.svelte';
  import { Field, Switch, toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';

  type Props = {
    analysis: {
      effective: {
        autoAnalyze: boolean;
        branches: string[];
        tools: string[];
        branchesSource: 'organization' | 'service';
      };
      organizationBranches: string[];
      override: { autoAnalyze: boolean; branches: string[] | null } | null;
      tools: string[];
      defaultBranch: string | null;
      workersEnabled: boolean;
    };
    canUpdate: boolean;
    organizationHref: string;
  };
  let { analysis, canUpdate, organizationHref }: Props = $props();

  // the form edits a copy; it starts from what the server sent
  const initial = untrack(() => analysis);
  let autoAnalyze = $state(initial.effective.autoAnalyze);
  let custom = $state(initial.override?.branches != null);
  let customBranches = $state<string[]>([...(initial.override?.branches ?? [])]);
  let selected = $state<string[]>([...initial.effective.tools]);
  let saving = $state(false);
  let fields = $state<Record<string, string>>({});

  const fieldError = (field: string) =>
    fields[field] ? $_(`integrations.analysis.errors.${fields[field]}`) : null;

  // what the next push will use, as the form stands now
  const effectiveBranches = $derived(custom ? customBranches : analysis.organizationBranches);

  let analyzing = $state(false);
  const analyzeErrors: Record<string, string> = {
    forbidden: 'integrations.errors.forbidden',
    rate_limited: 'codeReport.analysis.analyzeRateLimited',
    queue_full: 'codeReport.analysis.analyzeQueueFull',
    disabled: 'codeReport.analysis.workersDisabled',
  };

  const analyzeNow: SubmitFunction = () => {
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

  const submit: SubmitFunction = () => {
    saving = true;
    fields = {};
    return async ({ result }) => {
      saving = false;
      if (result.type === 'success') {
        toast.success($_('codeReport.analysis.saved'));
        await invalidateAll();
      } else if (result.type === 'failure') {
        const data = result.data as { analysisError?: string; analysisFields?: Record<string, string> };
        fields = data?.analysisFields ?? {};
        toast.error(
          data?.analysisError === 'forbidden'
            ? $_('integrations.errors.forbidden')
            : $_('integrations.analysis.errors.invalid'),
        );
      } else {
        toast.error($_('integrations.errors.actionFailed'));
      }
    };
  };
</script>

<!-- outside the settings form (forms do not nest); the button below points at it with `form` -->
<form id="analyze-now" method="POST" action="?/analyzeNow" use:enhance={analyzeNow}></form>

<form
  method="POST"
  action="?/saveAnalysisSettings"
  use:enhance={submit}
  class="k-card space-y-5 p-5"
  data-testid="service-analysis"
>
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div>
      <h2 class="text-base font-semibold text-white">{$_('codeReport.analysis.title')}</h2>
      <p class="mt-1 max-w-2xl text-sm text-fg-muted">{$_('codeReport.analysis.description')}</p>
    </div>
    {#if analysis.workersEnabled && canUpdate}
      <button
        type="submit"
        form="analyze-now"
        class="k-btn k-btn-secondary"
        disabled={analyzing}
        title={$_('codeReport.analysis.analyzeNowHelp', {
          values: { branch: analysis.defaultBranch ?? '—' },
        })}
        data-testid="analyze-now"
      >
        {#if analyzing}<LoaderCircle class="h-4 w-4 animate-spin" />{:else}<Play class="h-4 w-4" />{/if}
        {$_('codeReport.analysis.analyzeNow')}
      </button>
    {/if}
  </div>

  {#if !analysis.workersEnabled}
    <div
      class="rounded-xl border border-white/10 bg-white/[0.02] p-3 text-sm"
      role="status"
      data-testid="workers-disabled"
    >
      <p class="font-medium text-fg">{$_('codeReport.analysis.workersDisabled')}</p>
      <p class="mt-1 text-xs text-fg-muted">{$_('codeReport.analysis.workersDisabledHelp')}</p>
    </div>
  {/if}

  <Field label={$_('codeReport.analysis.autoAnalyze')} help={$_('codeReport.analysis.autoAnalyzeHelp')}>
    {#snippet children(control)}
      <Switch
        id={control.id}
        aria-describedby={control['aria-describedby']}
        name="autoAnalyze"
        bind:checked={autoAnalyze}
        disabled={!canUpdate}
      />
    {/snippet}
  </Field>

  <fieldset class="space-y-3" disabled={!canUpdate}>
    <legend class="text-sm font-medium text-fg">{$_('integrations.analysis.branches')}</legend>
    <input type="hidden" name="branchesMode" value={custom ? 'custom' : 'inherit'} />
    <div class="flex flex-wrap gap-4 text-sm text-fg-muted">
      <label class="flex cursor-pointer items-center gap-2">
        <input type="radio" class="k-checkbox" name="branchesChoice" checked={!custom} onchange={() => (custom = false)} />
        {$_('codeReport.analysis.inherit')}
      </label>
      <label class="flex cursor-pointer items-center gap-2">
        <input type="radio" class="k-checkbox" name="branchesChoice" checked={custom} onchange={() => (custom = true)} />
        {$_('codeReport.analysis.custom')}
      </label>
    </div>
    {#if custom}
      <BranchPatternsField
        bind:values={customBranches}
        label={$_('codeReport.analysis.customBranches')}
        help={$_('integrations.analysis.branchesHelp')}
        error={fieldError('branches')}
        disabled={!canUpdate}
      />
    {/if}
    <p class="text-xs text-fg-subtle" data-testid="effective-branches">
      {#if !autoAnalyze}
        {$_('codeReport.analysis.effectiveOff')}
      {:else if effectiveBranches.length === 0}
        {$_('codeReport.analysis.effectiveDefault', {
          values: { branch: analysis.defaultBranch ?? '—' },
        })}
      {:else}
        {$_('codeReport.analysis.effective', { values: { branches: effectiveBranches.join(', ') } })}
      {/if}
      {#if !custom}
        <a href={organizationHref} class="text-brand-400 hover:underline"
          >{$_('codeReport.analysis.organizationLink')}</a
        >
      {/if}
    </p>
  </fieldset>

  <fieldset class="space-y-2" disabled={!canUpdate}>
    <legend class="text-sm font-medium text-fg">{$_('integrations.analysis.tools')}</legend>
    {#each analysis.tools as tool (tool)}
      <label class="flex cursor-pointer items-start gap-3 text-sm text-fg-muted">
        <input type="checkbox" class="k-checkbox mt-0.5" name="tools" value={tool} bind:group={selected} />
        <span>
          <span class="text-fg">{$_(`integrations.analysis.toolNames.${tool}`)}</span>
          <span class="block text-xs text-fg-subtle">{$_(`integrations.analysis.toolHelp.${tool}`)}</span>
        </span>
      </label>
    {/each}
    {#if fieldError('tools')}
      <p class="text-xs text-red-300" role="alert">{fieldError('tools')}</p>
    {/if}
  </fieldset>

  {#if canUpdate}
    <div class="flex justify-end">
      <button type="submit" class="k-btn k-btn-primary" disabled={saving} data-testid="save-service-analysis">
        {#if saving}<LoaderCircle class="h-4 w-4 animate-spin" />{:else}<Save class="h-4 w-4" />{/if}
        {$_('common.save')}
      </button>
    </div>
  {/if}
</form>
