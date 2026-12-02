<script lang="ts">
  import { untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { LoaderCircle, Save } from '@lucide/svelte';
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

<form
  method="POST"
  action="?/saveAnalysisSettings"
  use:enhance={submit}
  class="k-card space-y-5 p-5"
  data-testid="service-analysis"
>
  <div>
    <h2 class="text-base font-semibold text-white">{$_('codeReport.analysis.title')}</h2>
    <p class="mt-1 max-w-2xl text-sm text-fg-muted">{$_('codeReport.analysis.description')}</p>
  </div>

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
