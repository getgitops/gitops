export type ResultsRepositoryConfig = {
  repositoryUrl: string;
  branch: string;
  dataPath: string | null;
  token: string | null;
};

export const DEFAULT_RESULTS_KEEP = 10;

type Env = Record<string, string | undefined>;

function value(env: Env, name: string): string | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  const quote = raw[0];
  return (quote === '"' || quote === "'") && raw.endsWith(quote)
    ? raw.slice(1, -1).trim() || null
    : raw;
}

/** The dedicated results repository, or `null` to keep the table in the main GitDB. */
export function readResultsRepositoryConfig(env: Env): ResultsRepositoryConfig | null {
  const repositoryUrl = value(env, 'CODE_REPORT_RESULTS_GITDB_REPOSITORY_URL');
  if (!repositoryUrl) return null;
  return {
    repositoryUrl,
    branch: value(env, 'CODE_REPORT_RESULTS_GITDB_BRANCH') ?? 'main',
    dataPath: value(env, 'CODE_REPORT_RESULTS_GITDB_DATA_PATH'),
    token: value(env, 'CODE_REPORT_RESULTS_GITDB_TOKEN'),
  };
}

/**
 * CODE_REPORT_RESULTS_KEEP: raw results kept per service and tool. An invalid value (not an
 * integer >= 1) logs via `warn` and falls back to the default: a typo must not take the server down.
 */
export function readResultsKeep(env: Env, warn: (message: string) => void = () => {}): number {
  const raw = value(env, 'CODE_REPORT_RESULTS_KEEP');
  if (!raw) return DEFAULT_RESULTS_KEEP;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    warn(
      `CODE_REPORT_RESULTS_KEEP="${raw}" must be an integer >= 1, using ${DEFAULT_RESULTS_KEEP}`,
    );
    return DEFAULT_RESULTS_KEEP;
  }
  return parsed;
}
