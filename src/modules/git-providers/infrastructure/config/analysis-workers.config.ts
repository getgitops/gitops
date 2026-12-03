import * as env from '$app/env/private';

export type AnalysisWorkersConfig = {
  /** `false`: nothing is queued and the UI says so */
  enabled: boolean;
  initialSyncConcurrency: number;
  queueMax: number;
};

export const DEFAULT_INITIAL_SYNC_CONCURRENCY = 2;
export const DEFAULT_QUEUE_MAX = 1000;

function positiveInteger(raw: string | undefined, fallback: number): number {
  const value = Number.parseInt(raw?.trim() ?? '', 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Parses the `ANALYSIS_*` variables; anything missing or invalid falls back to its default. */
export function parseAnalysisWorkersConfig(raw: {
  enabled?: string;
  initialSyncConcurrency?: string;
  queueMax?: string;
}): AnalysisWorkersConfig {
  const enabled = raw.enabled?.trim().toLowerCase();
  return {
    enabled: !(enabled === 'false' || enabled === '0' || enabled === 'no' || enabled === 'off'),
    initialSyncConcurrency: positiveInteger(
      raw.initialSyncConcurrency,
      DEFAULT_INITIAL_SYNC_CONCURRENCY,
    ),
    queueMax: positiveInteger(raw.queueMax, DEFAULT_QUEUE_MAX),
  };
}

export function readAnalysisWorkersConfig(): AnalysisWorkersConfig {
  return parseAnalysisWorkersConfig({
    enabled: env.ANALYSIS_WORKERS_ENABLED,
    initialSyncConcurrency: env.ANALYSIS_INITIAL_SYNC_CONCURRENCY,
    queueMax: env.ANALYSIS_QUEUE_MAX,
  });
}
