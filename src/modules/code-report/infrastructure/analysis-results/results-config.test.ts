import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESULTS_KEEP,
  readResultsKeep,
  readResultsRepositoryConfig,
} from './results-config';

describe('code report results configuration', () => {
  it('uses the main repository unless CODE_REPORT_RESULTS_GITDB_REPOSITORY_URL is set', () => {
    expect(readResultsRepositoryConfig({})).toBeNull();
    expect(
      readResultsRepositoryConfig({ CODE_REPORT_RESULTS_GITDB_REPOSITORY_URL: '  ' }),
    ).toBeNull();
  });

  it('reads the dedicated repository the way the CVE feed does', () => {
    expect(
      readResultsRepositoryConfig({
        CODE_REPORT_RESULTS_GITDB_REPOSITORY_URL: '"git@github.com:org/results.git"',
      }),
    ).toEqual({
      repositoryUrl: 'git@github.com:org/results.git',
      branch: 'main',
      dataPath: null,
      token: null,
    });
    expect(
      readResultsRepositoryConfig({
        CODE_REPORT_RESULTS_GITDB_REPOSITORY_URL: 'https://example.com/r.git',
        CODE_REPORT_RESULTS_GITDB_BRANCH: 'data',
        CODE_REPORT_RESULTS_GITDB_DATA_PATH: '/data/results',
        CODE_REPORT_RESULTS_GITDB_TOKEN: 'secret',
      }),
    ).toEqual({
      repositoryUrl: 'https://example.com/r.git',
      branch: 'data',
      dataPath: '/data/results',
      token: 'secret',
    });
  });

  it('keeps 10 results per service and tool by default', () => {
    expect(readResultsKeep({})).toBe(DEFAULT_RESULTS_KEEP);
    expect(DEFAULT_RESULTS_KEEP).toBe(10);
    expect(readResultsKeep({ CODE_REPORT_RESULTS_KEEP: '25' })).toBe(25);
  });

  it('falls back to the default, with a warning, on an invalid CODE_REPORT_RESULTS_KEEP', () => {
    const warn = vi.fn();
    for (const raw of ['0', '-3', '2.5', 'many']) {
      expect(readResultsKeep({ CODE_REPORT_RESULTS_KEEP: raw }, warn)).toBe(10);
    }
    expect(warn).toHaveBeenCalledTimes(4);
  });
});
