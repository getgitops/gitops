import type { EventBus } from '#lib/server/events';
export { resolveProjectScope, type ProjectScopeLookup } from '#lib/server/events/scope';
import type { CodeReportAnalysisTrigger, CodeReportEventGitInfo } from '#lib/events/domain-events';
import type { CodeReportGitInfo } from '../domain/code-report-analysis.domain';

/** What the code-report services need from the bus. */
export type CodeReportEventPublisher = Pick<EventBus, 'publish'>;

/** Only the identifying git fields travel in events (no commit messages or author emails). */
export function eventGitInfo(
  gitInfo: CodeReportGitInfo | null | undefined,
): CodeReportEventGitInfo {
  return {
    repositoryUrl: gitInfo?.repositoryUrl ?? null,
    branch: gitInfo?.branch ?? null,
    commit: gitInfo?.commit ?? null,
    version: gitInfo?.version ?? null,
  };
}

const TRIGGERS: readonly CodeReportAnalysisTrigger[] = ['manual', 'push', 'initial_sync', 'ci'];

/** What started the analysis; rows without a (known) trigger come from the CLI / Action reports. */
export function eventTrigger(trigger: string | null | undefined): CodeReportAnalysisTrigger {
  return TRIGGERS.find((candidate) => candidate === trigger) ?? 'ci';
}
