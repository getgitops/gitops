import { CodeReportService } from './application/code-report.service';
import { CodeReportAnalysisService } from './application/code-report-analysis.service';
import { CodeReportCveService } from './application/code-report-cve.service';
import { CodeReportSecurityPolicyService } from './application/code-report-security-policy.service';
import { CodeReportServiceRepository } from './infrastructure/repositories/code-report-service.repository';
import { CodeReportAnalysisRepository } from './infrastructure/repositories/code-report-analysis.repository';
import { CodeReportSecurityPolicyRepository } from './infrastructure/repositories/code-report-security-policy.repository';
import { AnalysisMigrationRepository } from './infrastructure/repositories/analysis-migration.repository';
import { GitDbAnalysisResultStore } from './infrastructure/analysis-results/gitdb-analysis-result-store';
import {
  readResultsKeep,
  readResultsRepositoryConfig,
} from './infrastructure/analysis-results/results-config';
import { migrateAnalysisResults } from './application/analysis-results-migration';
import { projectService } from '../projects';
import * as env from '$app/env/private';
import { eventBus } from '#lib/server/events';
import { getGitDb } from '#lib/server/gitdb';
import type { CachedGitDb } from '#lib/server/gitdb/cached-client';
import { startSecondaryGitDb } from '#lib/server/gitdb/secondary';
import { createLogger } from '#lib/server/logger';

const log = createLogger('code-report');
const environment = env as unknown as Record<string, string | undefined>;

// An invalid CODE_REPORT_RESULTS_KEEP must not take the server down: log it, use the default
const keepResults = readResultsKeep(environment, (message) => log.warn(`[code-report] ${message}`));
const resultsRepository = readResultsRepositoryConfig(environment);

type ResultsSlot = {
  db: CachedGitDb | null;
  startup: Promise<CachedGitDb> | null;
  migrationScheduled: boolean;
};
// one per process, HMR-safe (same pattern as the CVE feed and the monitoring repositories)
const SLOT_KEY = Symbol.for('gitops.code-report-results');
const slot: ResultsSlot = ((globalThis as { [SLOT_KEY]?: ResultsSlot })[SLOT_KEY] ??= {
  db: null,
  startup: null,
  migrationScheduled: false,
});

function startResultsRepository(): Promise<CachedGitDb> {
  slot.startup ??= startSecondaryGitDb({
    name: 'code-report-results',
    ...resultsRepository!,
  })
    .then((db) => (slot.db = db))
    .catch((error) => {
      slot.startup = null;
      throw error;
    });
  return slot.startup;
}

/**
 * The GitDB that holds the result table: the dedicated repository when
 * CODE_REPORT_RESULTS_GITDB_REPOSITORY_URL is set, the main one otherwise. With a dedicated one
 * configured it never falls back to the main repository (that would put megabytes back into it):
 * if it cannot start, the call fails and the next one tries again.
 */
async function resultsDb(): Promise<CachedGitDb> {
  if (!resultsRepository) return getGitDb();
  return slot.db ?? startResultsRepository();
}

const codeReportAnalysisResultStore = new GitDbAnalysisResultStore(resultsDb);

const codeReportServiceRepository = new CodeReportServiceRepository();
const codeReportAnalysisRepository = new CodeReportAnalysisRepository();
const codeReportSecurityPolicyRepository = new CodeReportSecurityPolicyRepository();

export const codeReportSecurityPolicyService = new CodeReportSecurityPolicyService(
  codeReportSecurityPolicyRepository,
);
export const codeReportAnalysisService = new CodeReportAnalysisService(
  codeReportAnalysisRepository,
  codeReportServiceRepository,
  codeReportSecurityPolicyService,
  {
    events: eventBus,
    projects: projectService,
    results: codeReportAnalysisResultStore,
    keepResults,
  },
);
export const codeReportService = new CodeReportService(
  codeReportServiceRepository,
  projectService,
  codeReportAnalysisService,
  eventBus,
);
export const codeReportCveService = new CodeReportCveService(
  codeReportService,
  codeReportAnalysisService,
);

export type {
  OrganizationCveOccurrence,
  ServicePackageInventory,
} from './application/code-report-cve.service';

export function codeReportResultsInfo() {
  return { dedicatedRepository: resultsRepository !== null, keep: keepResults };
}

const MIGRATION_DELAY_MS = 15_000;

/**
 * Called once GitDB is ready (`hooks.server.ts`), without waiting for it: starts the dedicated
 * results repository if there is one, and schedules, once per process, the move of the raw results
 * still inside the analysis rows to it (see `migrateAnalysisResults`). It does not block the start.
 */
export async function startCodeReportResults(): Promise<void> {
  if (resultsRepository) await startResultsRepository();
  if (slot.migrationScheduled) return;
  slot.migrationScheduled = true;
  const timer = setTimeout(() => {
    migrateAnalysisResults({
      rows: new AnalysisMigrationRepository(() => getGitDb()),
      results: codeReportAnalysisResultStore,
      keep: keepResults,
      log,
    }).catch((error) => {
      // the next start tries again: the migration is idempotent
      log.error({ err: error }, '[code-report] analysis results migration failed');
    });
  }, MIGRATION_DELAY_MS);
  timer.unref?.();
}
