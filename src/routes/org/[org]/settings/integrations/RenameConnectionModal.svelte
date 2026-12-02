<script lang="ts">
  import { enhance } from '$app/forms';
  import type { SubmitFunction } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { LoaderCircle } from '@lucide/svelte';
  import { Field, Modal, toast } from '#lib/components/ui';
  import { _ } from '#lib/i18n';
  import type { ConnectionView } from './types';

  type Props = {
    open: boolean;
    connection: ConnectionView | null;
  };
  let { open = $bindable(false), connection }: Props = $props();

  let name = $state('');
  let error = $state<string | null>(null);
  let saving = $state(false);

  // each opening starts from the current name
  $effect(() => {
    if (!open) return;
    name = connection?.name ?? '';
    error = null;
  });

  const submit: SubmitFunction = () => {
    saving = true;
    return async ({ result }) => {
      saving = false;
      if (result.type === 'success') {
        open = false;
        toast.success($_('integrations.rename.saved'));
        await invalidateAll();
      } else if (result.type === 'failure') {
        const code = String(result.data?.error ?? '');
        const key = `integrations.errors.${code}`;
        const text = $_(key);
        error = text === key ? $_('integrations.errors.actionFailed') : text;
      } else {
        error = $_('integrations.errors.actionFailed');
      }
    };
  };
</script>

<Modal
  bind:open
  size="sm"
  dismissible={!saving}
  title={$_('integrations.rename.title')}
  description={$_('integrations.rename.description')}
>
  {#if connection}
    <form id="git-connection-rename" method="POST" action="?/rename" use:enhance={submit}>
      <input type="hidden" name="connectionId" value={connection.id} />
      <Field
        label={$_('integrations.rename.nameLabel')}
        help={$_('integrations.rename.nameHelp')}
        {error}
        required
      >
        {#snippet children(control)}
          <input
            {...control}
            name="name"
            class="k-input"
            maxlength="80"
            autocomplete="off"
            data-autofocus
            bind:value={name}
          />
        {/snippet}
      </Field>
    </form>
  {/if}
  {#snippet footer()}
    <button type="button" class="k-btn k-btn-secondary" onclick={() => (open = false)}>
      {$_('common.cancel')}
    </button>
    <button
      type="submit"
      form="git-connection-rename"
      class="k-btn k-btn-primary"
      disabled={saving || !name.trim()}
    >
      {#if saving}<LoaderCircle class="h-4 w-4 animate-spin" />{/if}
      {$_('integrations.rename.save')}
    </button>
  {/snippet}
</Modal>
