/**
 * One-off, offline version of the migration that the server also runs in the background on start:
 * moves the raw scanner results still inside `code_report_analyses` to the result store
 * (`code_report_analysis_results`, in the CODE_REPORT_RESULTS_GITDB_* repository when set, in the
 * main one otherwise) and leaves a summary in each analysis row. Idempotent.
 *
 *   bun run code-report:migrate-results                # migrate and push
 *   bun run code-report:migrate-results -- --dry-run   # only count what there is to move
 *
 * Run it with the server STOPPED (or with its own GITDB_DATA_PATH): it opens the same GitDB clones
 * as the server, and two processes on one clone would step on each other. It reads the same
 * environment as the server (GITDB_*, CODE_REPORT_RESULTS_GITDB_*, CODE_REPORT_RESULTS_KEEP), from
 * `.env` when present. It needs bun: bun resolves the `#lib` / `#modules` aliases.
 */
import { gitDb } from '@getgitops/gitdb';
import { migrateAnalysisResults } from '#modules/code-report/application/analysis-results-migration';
import { GitDbAnalysisResultStore } from '#modules/code-report/infrastructure/analysis-results/gitdb-analysis-result-store';
import {
  readResultsKeep,
  readResultsRepositoryConfig,
} from '#modules/code-report/infrastructure/analysis-results/results-config';
import { AnalysisMigrationRepository } from '#modules/code-report/infrastructure/repositories/analysis-migration.repository';
import { CachedGitDb } from '#lib/server/gitdb/cached-client';

const env = process.env as Record<string, string | undefined>;
const dryRun = process.argv.includes('--dry-run');

function required(name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function open(options: {
  repositoryUrl: string;
  branch: string;
  dataPath: string;
  token: string | null;
  username: string | null;
}) {
  const raw = gitDb(options.repositoryUrl, {
    branch: options.branch,
    dataPath: options.dataPath,
    gitUserName: env.GITDB_AUTHOR_NAME?.trim() || 'gitops',
    gitUserEmail: env.GITDB_AUTHOR_EMAIL?.trim() || 'gitops@getgitops.local',
    authUsername: options.username ?? '',
    authToken: options.token ?? '',
    // the migration is one burst of writes: close() commits and pushes them at the end
    syncPollSeconds: 0,
  });
  const db = new CachedGitDb(raw, options.dataPath);
  await db.ready();
  return db;
}

const mainToken = env.GITDB_TOKEN?.trim() || env.GITDB_PASSWORD?.trim() || null;
const mainUsername = env.GITDB_TOKEN?.trim()
  ? env.GITDB_USERNAME?.trim() || 'git'
  : env.GITDB_USERNAME?.trim() || null;
const mainPath = (env.GITDB_DATA_PATH?.trim() || '/data/gitdb').replace(/\/+$/, '');

const main = await open({
  repositoryUrl: required('GITDB_REPOSITORY_URL'),
  branch: env.GITDB_BRANCH?.trim() || 'main',
  dataPath: mainPath,
  token: mainToken,
  username: mainUsername,
});

const dedicated = readResultsRepositoryConfig(env);
const resultsDb = dedicated
  ? await open({
      repositoryUrl: dedicated.repositoryUrl,
      branch: dedicated.branch,
      dataPath: dedicated.dataPath ?? `${mainPath}-code-report-results`,
      token: dedicated.token ?? mainToken,
      username: dedicated.token ? 'git' : mainUsername,
    })
  : main;

const keep = readResultsKeep(env, (message) => console.warn(message));
const rows = new AnalysisMigrationRepository(() => main);

try {
  if (dryRun) {
    const legacy = await rows.listLegacy();
    console.log(
      `${legacy.length} analyses still carry their raw result (keep=${keep} per service and tool).`,
    );
  } else {
    const report = await migrateAnalysisResults({
      rows,
      results: new GitDbAnalysisResultStore(async () => resultsDb),
      keep,
      log: { info: (data, message) => console.log(message, data) },
    });
    console.log('done', report);
  }
} finally {
  // commits and pushes what is pending
  await main.close();
  if (resultsDb !== main) await resultsDb.close();
}
