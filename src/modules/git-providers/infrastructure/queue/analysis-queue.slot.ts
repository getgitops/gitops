import { createLogger } from '#lib/server/logger';
import type { AnalysisQueue, FailOutcome } from '../../domain/analysis-job';
import type { AnalysisWorkersConfig } from '../config/analysis-workers.config';
import { InMemoryAnalysisQueue } from './in-memory-analysis-queue';

const log = createLogger('analysis-jobs');

/** How often expired leases are looked for (they are also checked lazily on claim / stats). */
export const LEASE_SWEEP_INTERVAL_MS = 15_000;

type QueueSlot = {
  queue: AnalysisQueue;
  /** set by the composition root on each (re)evaluation, so HMR never leaves a stale callback */
  onReaped: ((outcomes: FailOutcome[]) => void) | null;
  sweep: (() => Promise<unknown>) | null;
  timer: ReturnType<typeof setInterval> | null;
};

const SLOT_KEY = Symbol.for('gitops.analysis-queue');
type GlobalWithQueue = typeof globalThis & { [SLOT_KEY]?: QueueSlot };

/**
 * The one queue of this process, kept on `globalThis` like the GitDB client so HMR re-evaluating
 * modules neither drops pending jobs nor starts a second sweeper.
 */
export function getAnalysisQueueSlot(config: AnalysisWorkersConfig): QueueSlot {
  const scope = globalThis as GlobalWithQueue;
  if (scope[SLOT_KEY]) return scope[SLOT_KEY];

  const slot: QueueSlot = {
    queue: null as never,
    onReaped: null,
    sweep: null,
    timer: null,
  };
  slot.queue = new InMemoryAnalysisQueue({
    initialSyncConcurrency: config.initialSyncConcurrency,
    maxPending: config.queueMax,
    onReaped: (outcomes) => slot.onReaped?.(outcomes),
  });
  slot.timer = setInterval(() => {
    slot
      .sweep?.()
      .catch((error) => log.error({ err: error }, '[analysis-jobs] lease sweep failed'));
  }, LEASE_SWEEP_INTERVAL_MS);
  slot.timer.unref();
  scope[SLOT_KEY] = slot;
  return slot;
}
