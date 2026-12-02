import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/env/private', () => ({}));

const { parseAnalysisWorkersConfig } = await import('./analysis-workers.config');

describe('parseAnalysisWorkersConfig', () => {
  it('defaults to enabled, 2 initial analyses and 1000 pending jobs', () => {
    expect(parseAnalysisWorkersConfig({})).toEqual({
      enabled: true,
      initialSyncConcurrency: 2,
      queueMax: 1000,
    });
  });

  it('reads the values and ignores invalid ones', () => {
    expect(
      parseAnalysisWorkersConfig({ enabled: 'false', initialSyncConcurrency: '5', queueMax: '50' }),
    ).toEqual({ enabled: false, initialSyncConcurrency: 5, queueMax: 50 });
    expect(
      parseAnalysisWorkersConfig({ enabled: 'TRUE', initialSyncConcurrency: '0', queueMax: 'abc' }),
    ).toEqual({
      enabled: true,
      initialSyncConcurrency: 2,
      queueMax: 1000,
    });
  });
});
