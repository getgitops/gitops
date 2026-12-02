<script lang="ts">
  import { GitBranch } from '@lucide/svelte';
  import {
    analysisErrorKey,
    analysisTriggerKey,
    shortCommit,
    type AnalysisRun,
  } from '#lib/code-report/analysis-runs';
  import { _, locale } from '#lib/i18n';

  type Props = {
    runs: AnalysisRun[];
    hasMore: boolean;
    limit: number;
    /** step of "show more" */
    step: number;
    /** `…/code-report/history`, runs that completed link to their analysis there */
    historyBase: string;
  };
  let { runs, hasMore, limit, step, historyBase }: Props = $props();

  const statusClass: Record<string, string> = {
    queued: 'k-badge',
    in_progress: 'k-badge k-badge-info',
    completed: 'k-badge k-badge-ok',
    failed: 'k-badge k-badge-danger',
  };

  const formatDate = (value: string) =>
    new Intl.DateTimeFormat($locale ?? 'es', { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(value),
    );
</script>

<section class="k-card space-y-4 p-5" data-testid="analysis-runs">
  <div>
    <h2 class="text-base font-semibold text-white">{$_('codeReport.runs.title')}</h2>
    <p class="mt-1 max-w-2xl text-sm text-fg-muted">{$_('codeReport.runs.description')}</p>
  </div>

  {#if runs.length === 0}
    <p
      class="rounded-xl border border-dashed border-white/16 px-4 py-6 text-center text-sm text-fg-muted"
    >
      {$_('codeReport.runs.empty')}
    </p>
  {:else}
    <div class="overflow-x-auto">
      <table class="w-full text-left text-sm">
        <thead>
          <tr class="border-b border-white/8 text-xs uppercase tracking-wide text-fg-subtle">
            <th class="px-3 py-2 font-medium">{$_('codeReport.runs.status')}</th>
            <th class="px-3 py-2 font-medium">{$_('codeReport.runs.branch')}</th>
            <th class="px-3 py-2 font-medium">{$_('codeReport.runs.commit')}</th>
            <th class="px-3 py-2 font-medium">{$_('codeReport.runs.trigger')}</th>
            <th class="px-3 py-2 font-medium">{$_('codeReport.runs.date')}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-white/6" data-testid="analysis-runs-rows">
          {#each runs as run (run.id)}
            {@const errorKey = analysisErrorKey(run.error)}
            {@const triggerKey = analysisTriggerKey(run.trigger)}
            <tr data-testid="analysis-run" data-status={run.status}>
              <td class="px-3 py-2.5 align-top">
                <span class={statusClass[run.status] ?? 'k-badge'}>
                  {$_(`codeReport.runs.statuses.${run.status}`)}
                </span>
                {#if run.partial}
                  <span class="mt-1 block text-xs text-fg-subtle"
                    >{$_('codeReport.runs.partial')}</span
                  >
                {/if}
                {#if run.status === 'failed' && errorKey}
                  <span
                    class="mt-1 block max-w-xs text-xs text-red-300"
                    data-testid="analysis-run-error"
                  >
                    {$_(errorKey)}
                  </span>
                {/if}
              </td>
              <td class="px-3 py-2.5 align-top">
                {#if run.branch}
                  <span class="inline-flex items-center gap-1 font-mono text-[13px] text-white">
                    <GitBranch class="h-3 w-3 text-fg-subtle" />{run.branch}
                  </span>
                {:else}
                  <span class="text-fg-subtle">—</span>
                {/if}
              </td>
              <td class="px-3 py-2.5 align-top font-mono text-[13px] text-fg-muted">
                {shortCommit(run.commit) ?? '—'}
              </td>
              <td class="px-3 py-2.5 align-top text-fg-muted">
                {triggerKey ? $_(triggerKey) : '—'}
                <span class="block text-xs text-fg-subtle">{run.tools.join(', ')}</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2.5 align-top text-fg-muted tabular-nums">
                {#if run.status === 'completed'}
                  <a href="{historyBase}/{run.id}" class="hover:text-white hover:underline"
                    >{formatDate(run.createdAt)}</a
                  >
                {:else}
                  {formatDate(run.createdAt)}
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if hasMore}
      <!-- a plain link: works without JavaScript -->
      <div class="flex justify-center">
        <a
          href="?runs={limit + step}"
          class="k-btn k-btn-secondary k-btn-sm"
          data-sveltekit-noscroll
          data-testid="analysis-runs-more">{$_('codeReport.runs.more')}</a
        >
      </div>
    {/if}
  {/if}
</section>
