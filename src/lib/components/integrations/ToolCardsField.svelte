<!--
  Herramientas de análisis como cards seleccionables (Trivy, Syft, Gitleaks).
  Cada card es un <label> que envuelve un checkbox real (`sr-only peer`): funciona sin JavaScript,
  se maneja con teclado y el estado marcado sale del propio checkbox.
-->
<script lang="ts">
  import { Check } from '@lucide/svelte';
  import { _ } from '#lib/i18n';

  type Props = {
    name?: string;
    /** Tools to offer. */
    tools: string[];
    selected: string[];
    label?: string;
    help?: string | null;
    error?: string | null;
    disabled?: boolean;
  };

  let {
    name = 'tools',
    tools,
    selected = $bindable([]),
    label,
    help = null,
    error = null,
    disabled = false,
  }: Props = $props();
</script>

<fieldset class="space-y-2" {disabled} data-testid="tool-cards">
  <legend class="text-sm font-medium text-fg">{label ?? $_('integrations.analysis.tools')}</legend>
  <div class="grid gap-3 sm:grid-cols-3">
    {#each tools as tool (tool)}
      <label class="relative block {disabled ? 'cursor-default' : 'cursor-pointer'}">
        <input
          type="checkbox"
          class="peer sr-only"
          {name}
          value={tool}
          bind:group={selected}
          data-testid="tool-{tool}"
        />
        <span
          class="k-card k-card-hover flex h-full flex-col gap-1.5 p-4 transition-colors peer-checked:border-brand-500/70 peer-checked:bg-brand-500/[0.06] peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/50 peer-disabled:opacity-70"
        >
          <span class="flex items-center justify-between gap-2">
            <span class="text-sm font-medium text-white"
              >{$_(`integrations.analysis.toolNames.${tool}`)}</span
            >
            <span
              class="grid h-5 w-5 shrink-0 place-items-center rounded-full border border-white/20 text-transparent {selected.includes(
                tool,
              )
                ? 'border-brand-500 bg-brand-500 text-white'
                : ''}"
              aria-hidden="true"><Check class="h-3 w-3" strokeWidth={3} /></span
            >
          </span>
          <span class="text-xs text-fg-muted">{$_(`integrations.analysis.toolHelp.${tool}`)}</span>
        </span>
      </label>
    {/each}
  </div>
  {#if error}
    <p class="text-xs text-red-300" role="alert">{error}</p>
  {:else if help}
    <p class="k-help">{help}</p>
  {/if}
</fieldset>
