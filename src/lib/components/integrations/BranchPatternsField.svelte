<!--
  Patrones de rama para el análisis (ADR 0007): `main`, `release/*`, `feat/**`.
  - Con JavaScript es un `TagInput` y cada patrón viaja como un `<input type="hidden" name={name}>`.
  - Sin JavaScript (y antes de hidratar) es un campo de texto `{name}Text` con los patrones separados
    por comas: el servidor acepta los dos (`readBranchPatterns`). Es más simple que un <noscript>
    y el formulario sigue funcionando mientras carga la página.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { Field, TagInput } from '#lib/components/ui';
  import { _ } from '#lib/i18n';

  type Props = {
    name?: string;
    values: string[];
    label: string;
    help?: string;
    error?: string | null;
    disabled?: boolean;
  };

  let { name = 'branches', values = $bindable([]), label, help, error, disabled = false }: Props =
    $props();

  let hydrated = $state(false);
  onMount(() => (hydrated = true));

  // the server validates again; this only keeps obviously wrong text out of the tags
  const parse = (text: string) => {
    const pattern = text.trim();
    return pattern && pattern.length <= 100 && !/[\s\\?[\]~^:!{}]/.test(pattern) ? pattern : null;
  };
</script>

<Field {label} {help} {error}>
  {#snippet children(control)}
    {#if hydrated}
      <TagInput
        id={control.id}
        aria-describedby={control['aria-describedby']}
        aria-invalid={control['aria-invalid']}
        bind:values
        {parse}
        {disabled}
        invalidMessage={$_('integrations.analysis.branchesInvalid')}
        placeholder={$_('integrations.analysis.branchesPlaceholder')}
      />
      {#each values as value (value)}
        <input type="hidden" {name} {value} />
      {/each}
    {:else}
      <input
        {...control}
        class="k-input font-mono text-[13px]"
        name="{name}Text"
        value={values.join(', ')}
        placeholder={$_('integrations.analysis.branchesPlaceholder')}
        autocomplete="off"
        spellcheck="false"
        {disabled}
      />
    {/if}
  {/snippet}
</Field>
