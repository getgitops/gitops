import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gitDb } from '@getgitops/gitdb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CachedGitDb } from '#lib/server/gitdb/cached-client';
import { GitDbAnalysisResultStore } from './gitdb-analysis-result-store';

vi.mock('#lib/server/logger', () => ({
  createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }),
}));

const exec = promisify(execFile);

// the store against the real GitDB (a local clone): what the in-memory fake cannot prove, namely
// that the retention really is one write that GitDB accepts (the new result takes the old row)
describe('GitDbAnalysisResultStore on a real GitDB', () => {
  let root: string;
  let dataPath: string;
  let db: CachedGitDb;
  let store: GitDbAnalysisResultStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'gitops-results-'));
    const remote = path.join(root, 'remote');
    dataPath = path.join(root, 'data');
    await mkdir(remote);
    await exec('git', ['init', '-b', 'main', remote]);
    await exec('git', ['-C', remote, 'config', 'user.name', 'Results test']);
    await exec('git', ['-C', remote, 'config', 'user.email', 'results@test.local']);
    await writeFile(path.join(remote, 'code_report_analysis_results.json'), '[]');
    await exec('git', ['-C', remote, 'add', '-A']);
    await exec('git', ['-C', remote, 'commit', '-m', 'Seed']);
    const origin = path.join(root, 'origin.git');
    await exec('git', ['clone', '--bare', remote, origin]);
    const raw = gitDb(origin, {
      dataPath,
      syncPollSeconds: 0,
      autoCommitIntervalMs: 60_000,
      immediateCommitDelayMs: 60_000,
      logger: { info() {}, error() {} },
    });
    db = new CachedGitDb(raw, dataPath);
    await db.ready();
    store = new GitDbAnalysisResultStore(async () => db);
  });

  afterEach(async () => {
    try {
      await db.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('round-trips results through the table file and applies the retention', async () => {
    const meta = { serviceId: 'service-1', tool: 'trivy' };
    const result = (marker: string) => ({
      Results: [{ Target: marker, Vulnerabilities: [{ VulnerabilityID: marker }] }],
    });
    for (const id of ['a1', 'a2', 'a3']) await store.put(id, meta, result(id), { keep: 2 });

    expect([...(await store.listIds())].sort()).toEqual(['a2', 'a3']);
    expect(await store.get('a1')).toBeNull();
    expect(await store.get('a3')).toEqual(result('a3'));

    // on disk: compact text rows, the raw result is not readable inside
    const file = await readFile(path.join(dataPath, 'code_report_analysis_results.json'), 'utf8');
    const rows = JSON.parse(file) as Record<string, unknown>[];
    expect(rows.map((row) => row.analysisId).sort()).toEqual(['a2', 'a3']);
    expect(rows[0]).toMatchObject({ encoding: 'gzip-base64', serviceId: 'service-1' });
    expect(file).not.toContain('VulnerabilityID');

    expect(await store.putMany([{ ...meta, analysisId: 'a9', result: result('a9') }])).toBe(1);
    await store.deleteMany(['a2']);
    expect([...(await store.listIds())].sort()).toEqual(['a3', 'a9']);
  });
});
