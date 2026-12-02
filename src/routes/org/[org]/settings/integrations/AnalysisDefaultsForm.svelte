<script lang="ts">
  import { untrack } from 'svelte';
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { LoaderCircle, Save } from '@lucide/svelte';
  import BranchPatternsField from '#lib/components/integrations/BranchPatternsField.svelte';
  import { toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';

  type Props = {
    defaults: { branches: string[]; tools: string[] };
    tools: string[];
    canUpdate: boolean;
    form?: {
      analysisError?: string;
      analysisFields?: Record<string, string>;
      branches?: string[];
      tools?: string[];
    } | null;
  };
  let { defaults, tools: supported, canUpdate, form }: Props = $props();

  // the form edits a copy; a failed save without JavaScript comes back with what was sent
  const initial = untrack(() => ({ defaults, form }));
  let branches = $state<string[]>([...(initial.form?.branches ?? initial.defaults.branches)]);
  let selected = $state<string[]>([...(initial.form?.tools ?? initial.defaults.tools)]);
  let saving = $state(false);
  let fields = $state<Record<string, string>>(initial.form?.analysisFields ?? {});

  const fieldError = (field: string) =>
    fields[field] ? $_(`integrations.analysis.errors.${fields[field]}`) : null;

  const submit: SubmitFunction = () => {
    saving = true;
    fields = {};
    return async ({ result }) => {
      saving = false;
      if (result.type === 'success') {
        toast.success($_('integrations.analysis.saved'));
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
  action="?/saveAnalysisDefaults"
  use:enhance={submit}
  class="k-card space-y-5 p-5"
  data-testid="analysis-defaults"
>
  <div>
    <h2 class="text-base font-semibold text-white">{$_('integrations.analysis.title')}</h2>
    <p class="mt-1 max-w-2xl text-sm text-fg-muted">{$_('integrations.analysis.description')}</p>
  </div>

  <BranchPatternsField
    bind:values={branches}
    label={$_('integrations.analysis.branches')}
    help={$_('integrations.analysis.branchesHelp')}
    error={fieldError('branches')}
    disabled={!canUpdate}
  />

  <fieldset class="space-y-2" disabled={!canUpdate}>
    <legend class="text-sm font-medium text-fg">{$_('integrations.analysis.tools')}</legend>
    {#each supported as tool (tool)}
      <label class="flex cursor-pointer items-start gap-3 text-sm text-fg-muted">
        <input
          type="checkbox"
          class="k-checkbox mt-0.5"
          name="tools"
          value={tool}
          bind:group={selected}
        />
        <span>
          <span class="text-fg">{$_(`integrations.analysis.toolNames.${tool}`)}</span>
          <span class="block text-xs text-fg-subtle"
            >{$_(`integrations.analysis.toolHelp.${tool}`)}</span
          >
        </span>
      </label>
    {/each}
    {#if fieldError('tools')}
      <p class="text-xs text-red-300" role="alert">{fieldError('tools')}</p>
    {:else}
      <p class="k-help">{$_('integrations.analysis.toolsHelp')}</p>
    {/if}
  </fieldset>

  {#if canUpdate}
    <div class="flex justify-end">
      <button type="submit" class="k-btn k-btn-primary" disabled={saving} data-testid="save-analysis">
        {#if saving}<LoaderCircle class="h-4 w-4 animate-spin" />{:else}<Save class="h-4 w-4" />{/if}
        {$_('common.save')}
      </button>
    </div>
  {:else}
    <p class="text-xs text-fg-subtle">{$_('integrations.analysis.readOnly')}</p>
  {/if}
</form>
