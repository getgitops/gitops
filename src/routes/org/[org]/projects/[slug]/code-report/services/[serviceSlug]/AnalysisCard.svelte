<!--
  Pestaña "Ajustes" del servicio: análisis automático (ADR 0007).
  Ramas (heredadas de la organización o propias), herramientas y "Analizar ahora".
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { Building2, GitBranch, LoaderCircle, Save } from '@lucide/svelte';
  import BranchPatternsField from '#lib/components/integrations/BranchPatternsField.svelte';
  import ToolCardsField from '#lib/components/integrations/ToolCardsField.svelte';
  import { Field, Switch, toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';
  import AnalyzeNowButton from './AnalyzeNowButton.svelte';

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
    /** Link to the organization defaults; null when the user cannot open them. */
    organizationHref: string | null;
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

  const errorText = (field: string) =>
    fields[field] ? $_(`integrations.analysis.errors.${fields[field]}`) : null;

  // what the next push will use, as the form stands now
  const effectiveBranches = $derived(custom ? customBranches : analysis.organizationBranches);
  const branchLabel = $derived(analysis.defaultBranch ?? '—');

  const submit: SubmitFunction = () => {
    saving = true;
    fields = {};
    return async ({ result }) => {
      saving = false;
      if (result.type === 'success') {
        toast.success($_('codeReport.analysis.saved'));
        await invalidateAll();
      } else if (result.type === 'failure') {
        const data = result.data as {
          analysisError?: string;
          analysisFields?: Record<string, string>;
        };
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

<!-- `tab=settings` keeps the user on this tab after saving, also without JavaScript -->
<form
  method="POST"
  action="?/saveAnalysisSettings&tab=settings"
  use:enhance={submit}
  class="k-card space-y-6 p-5"
  data-testid="service-analysis"
>
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div>
      <h2 class="text-base font-semibold text-white">{$_('codeReport.analysis.title')}</h2>
      <p class="mt-1 max-w-2xl text-sm text-fg-muted">{$_('codeReport.analysis.description')}</p>
    </div>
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

  <Field
    label={$_('codeReport.analysis.autoAnalyze')}
    help={$_('codeReport.analysis.autoAnalyzeHelp')}
  >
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
        <input
          type="radio"
          class="k-checkbox"
          name="branchesChoice"
          checked={!custom}
          onchange={() => (custom = false)}
        />
        {$_('codeReport.analysis.inherit')}
      </label>
      <label class="flex cursor-pointer items-center gap-2">
        <input
          type="radio"
          class="k-checkbox"
          name="branchesChoice"
          checked={custom}
          onchange={() => (custom = true)}
        />
        {$_('codeReport.analysis.custom')}
      </label>
    </div>

    {#if custom}
      <p
        class="flex flex-wrap items-center gap-2 text-xs text-fg-subtle"
        data-testid="branches-own"
      >
        <span class="k-badge">{$_('codeReport.analysis.ownBadge')}</span>
        {$_('codeReport.analysis.ownHelp')}
        {#if canUpdate}
          <button
            type="button"
            class="text-brand-400 hover:underline"
            onclick={() => (custom = false)}
            data-testid="branches-reset"
          >
            {$_('codeReport.analysis.useInherited')}
          </button>
        {/if}
      </p>
      <BranchPatternsField
        bind:values={customBranches}
        label={$_('codeReport.analysis.customBranches')}
        help={$_('integrations.analysis.branchesHelp')}
        error={errorText('branches')}
        disabled={!canUpdate}
      />
    {:else}
      <div
        class="rounded-xl border border-white/10 bg-ink-900/60 p-3 text-sm"
        data-testid="branches-inherited"
      >
        <div class="flex flex-wrap items-center gap-2">
          <Building2 class="h-4 w-4 text-fg-subtle" aria-hidden="true" />
          <span class="k-badge">{$_('codeReport.analysis.inheritedBadge')}</span>
          {#if organizationHref}
            <a href={organizationHref} class="text-xs text-brand-400 hover:underline"
              >{$_('codeReport.analysis.organizationLink')}</a
            >
          {/if}
        </div>
        {#if analysis.organizationBranches.length === 0}
          <p class="mt-2 text-fg-muted" data-testid="branches-default">
            {$_('codeReport.analysis.repoDefaultBranch')}
            <code class="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[13px] text-fg"
              >{branchLabel}</code
            >
          </p>
        {:else}
          <ul class="mt-2 flex flex-wrap gap-1.5" data-testid="branches-patterns">
            {#each analysis.organizationBranches as pattern (pattern)}
              <li>
                <code class="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[13px] text-fg"
                  >{pattern}</code
                >
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}

    <p
      class="flex flex-wrap items-center gap-1.5 text-sm text-fg-muted"
      data-testid="effective-branches"
    >
      <GitBranch class="h-4 w-4 text-fg-subtle" aria-hidden="true" />
      {#if !autoAnalyze}
        {$_('codeReport.analysis.effectiveOff')}
      {:else}
        {$_('codeReport.analysis.effectiveLead')}
        {#each effectiveBranches.length === 0 ? [branchLabel] : effectiveBranches as branch (branch)}
          <code class="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[13px] text-fg"
            >{branch}</code
          >
        {/each}
      {/if}
    </p>
  </fieldset>

  <ToolCardsField
    tools={analysis.tools}
    bind:selected
    error={errorText('tools')}
    help={$_('codeReport.analysis.toolsHelp')}
    disabled={!canUpdate}
  />

  {#if canUpdate}
    <div class="flex flex-wrap items-center justify-between gap-3">
      <span></span>
      <button
        type="submit"
        class="k-btn k-btn-primary"
        disabled={saving}
        data-testid="save-service-analysis"
      >
        {#if saving}<LoaderCircle class="h-4 w-4 animate-spin" />{:else}<Save
            class="h-4 w-4"
          />{/if}
        {$_('common.save')}
      </button>
    </div>
  {:else}
    <p class="text-xs text-fg-subtle">{$_('codeReport.analysis.readOnly')}</p>
  {/if}
</form>

{#if canUpdate && analysis.workersEnabled}
  <div class="mt-3 flex justify-end">
    <AnalyzeNowButton defaultBranch={analysis.defaultBranch} testid="analyze-now-settings" />
  </div>
{/if}
