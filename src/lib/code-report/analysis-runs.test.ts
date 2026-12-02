import { describe, expect, it } from 'vitest';
import {
  analysisErrorKey,
  analysisTriggerKey,
  groupAnalysisRuns,
  shortCommit,
  type RunAnalysisRow,
} from './analysis-runs';

const at = (minutes: number, seconds = 0) =>
  new Date(Date.UTC(2026, 0, 1, 12, minutes, seconds)).toISOString();

function row(over: Partial<RunAnalysisRow> & { id: string }): RunAnalysisRow {
  return {
    tool: 'trivy',
    status: 'completed',
    trigger: 'push',
    gitInfo: { branch: 'main', commit: 'a'.repeat(40) },
    createdAt: at(0),
    ...over,
  };
}

describe('groupAnalysisRuns', () => {
  it('groups the tools of one job into one run', () => {
    const runs = groupAnalysisRuns([
      row({ id: '1', tool: 'trivy', createdAt: at(0) }),
      row({ id: '2', tool: 'syft', createdAt: at(0, 1) }),
      row({ id: '3', tool: 'gitleaks', createdAt: at(0, 1) }),
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: 'completed',
      partial: false,
      tools: ['gitleaks', 'syft', 'trivy'],
      branch: 'main',
      trigger: 'push',
    });
  });

  it('separates runs by commit, trigger and branch', () => {
    const runs = groupAnalysisRuns([
      row({ id: '1', createdAt: at(0) }),
      row({ id: '2', createdAt: at(0), gitInfo: { branch: 'main', commit: 'b'.repeat(40) } }),
      row({ id: '3', createdAt: at(0), trigger: 'manual' }),
      row({ id: '4', createdAt: at(0), gitInfo: { branch: 'dev', commit: 'a'.repeat(40) } }),
    ]);
    expect(runs).toHaveLength(4);
  });

  it('separates runs far apart in time and runs that repeat a tool', () => {
    const far = groupAnalysisRuns([
      row({ id: '1', createdAt: at(0) }),
      row({ id: '2', tool: 'syft', createdAt: at(30) }),
    ]);
    expect(far).toHaveLength(2);
    const repeated = groupAnalysisRuns([
      row({ id: '1', createdAt: at(0) }),
      row({ id: '2', createdAt: at(1) }),
    ]);
    expect(repeated).toHaveLength(2);
  });

  it('treats a commit that is not resolved yet as compatible', () => {
    const runs = groupAnalysisRuns([
      row({
        id: '1',
        tool: 'trivy',
        trigger: 'initial_sync',
        gitInfo: { branch: 'main', commit: null },
        status: 'queued',
      }),
      row({
        id: '2',
        tool: 'syft',
        trigger: 'initial_sync',
        gitInfo: { branch: 'main', commit: 'c'.repeat(40) },
      }),
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0].commit).toBe('c'.repeat(40));
    expect(runs[0].status).toBe('queued');
  });

  it('derives the status of the run from its analyses', () => {
    const status = (...statuses: string[]) =>
      groupAnalysisRuns(
        statuses.map((s, i) =>
          row({
            id: String(i),
            tool: `t${i}`,
            status: s,
            error: s === 'failed' ? 'tool_failed' : null,
          }),
        ),
      )[0];
    expect(status('completed', 'in_progress').status).toBe('in_progress');
    expect(status('completed', 'queued').status).toBe('queued');
    expect(status('failed', 'failed')).toMatchObject({
      status: 'failed',
      partial: false,
      error: 'tool_failed',
    });
    expect(status('completed', 'failed')).toMatchObject({ status: 'failed', partial: true });
    expect(status('completed', 'completed').status).toBe('completed');
  });

  it('groups CI uploads of a pipeline over a longer window and sorts newest first', () => {
    const runs = groupAnalysisRuns([
      row({ id: '1', trigger: 'ci', tool: 'trivy', createdAt: at(0) }),
      row({ id: '2', trigger: 'ci', tool: 'syft', createdAt: at(5) }),
      row({ id: '3', trigger: null, gitInfo: null, createdAt: at(50) }),
    ]);
    expect(runs.map((run) => run.id)).toEqual(['3', '2']);
    expect(runs[1].tools).toEqual(['syft', 'trivy']);
  });

  it('limits the runs', () => {
    const rows = Array.from({ length: 30 }, (_, i) => row({ id: String(i), createdAt: at(i * 3) }));
    expect(groupAnalysisRuns(rows, 20)).toHaveLength(20);
    expect(groupAnalysisRuns(rows, 20)[0].id).toBe('29');
  });
});

describe('failure codes', () => {
  it('maps the known codes and falls back to unknown', () => {
    for (const code of [
      'interrupted',
      'repo_too_large',
      'lease_expired',
      'ref_not_found',
      'job_timeout',
      'no_result',
      'dropped',
      'superseded',
      'repository_unavailable',
      'worker_shutdown',
    ]) {
      expect(analysisErrorKey(code)).toBe(`codeReport.runs.errors.${code}`);
    }
    expect(analysisErrorKey('Something exploded: /tmp/x')).toBe('codeReport.runs.errors.unknown');
    expect(analysisErrorKey(null)).toBeNull();
  });

  it('maps triggers and short commits', () => {
    expect(analysisTriggerKey('initial_sync')).toBe('codeReport.runs.triggers.initial_sync');
    expect(analysisTriggerKey('weird')).toBe('codeReport.runs.triggers.unknown');
    expect(analysisTriggerKey(null)).toBeNull();
    expect(shortCommit('abcdef1234567')).toBe('abcdef1');
    expect(shortCommit(null)).toBeNull();
  });
});
