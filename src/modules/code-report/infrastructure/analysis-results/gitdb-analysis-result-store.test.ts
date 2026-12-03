import { describe, expect, it } from 'vitest';
import { CodeReportAnalysisResultEntity } from '#lib/database/schemas';
import { InMemoryGitDb } from '#lib/server/gitdb/testing';
import { GitDbAnalysisResultStore } from './gitdb-analysis-result-store';

const TABLE = CodeReportAnalysisResultEntity.name;

function setup() {
  const db = new InMemoryGitDb();
  const store = new GitDbAnalysisResultStore(async () => db as never);
  return { db, store };
}

const trivy = (marker: string) => ({
  Results: [{ Vulnerabilities: [{ VulnerabilityID: marker, Severity: 'HIGH' }] }],
});

describe('GitDbAnalysisResultStore', () => {
  it('stores the result compressed and gets it back', async () => {
    const { db, store } = setup();
    await store.put('a1', { serviceId: 's1', tool: 'trivy' }, trivy('CVE-1'));

    const [row] = db.rows(TABLE);
    expect(row).toMatchObject({
      analysisId: 'a1',
      serviceId: 's1',
      tool: 'trivy',
      encoding: 'gzip-base64',
    });
    expect(typeof row.data).toBe('string');
    expect(row.rawBytes).toBe(Buffer.byteLength(JSON.stringify(trivy('CVE-1'))));
    expect(await store.get('a1')).toEqual(trivy('CVE-1'));
    expect(await store.get('missing')).toBeNull();
  });

  it('gets only the requested results, in one read', async () => {
    const { store } = setup();
    for (const id of ['a1', 'a2', 'a3'])
      await store.put(id, { serviceId: 's1', tool: 'trivy' }, trivy(id));
    const results = await store.getMany(['a1', 'a3', 'nope']);
    expect([...results.keys()].sort()).toEqual(['a1', 'a3']);
    expect(results.get('a3')).toEqual(trivy('a3'));
    expect((await store.getMany([])).size).toBe(0);
  });

  it('keeps the latest N per service and tool, in the same write that stores the new one', async () => {
    const { db, store } = setup();
    const meta = { serviceId: 's1', tool: 'trivy' };
    for (const id of ['a1', 'a2', 'a3']) await store.put(id, meta, trivy(id), { keep: 3 });
    // another tool and another service are not touched by the retention of this one
    await store.put('g1', { serviceId: 's1', tool: 'gitleaks' }, [], { keep: 3 });
    await store.put('o1', { serviceId: 's2', tool: 'trivy' }, trivy('o1'), { keep: 3 });
    db.resetWrites();

    await store.put('a4', meta, trivy('a4'), { keep: 3 });
    expect(db.writes(TABLE)).toBe(1);
    expect([...(await store.listIds())].sort()).toEqual(['a2', 'a3', 'a4', 'g1', 'o1']);

    await store.put('a5', meta, trivy('a5'), { keep: 3 });
    expect([...(await store.listIds())].sort()).toEqual(['a3', 'a4', 'a5', 'g1', 'o1']);
    expect(db.writes(TABLE)).toBe(2);
    expect(await store.get('a2')).toBeNull();
  });

  it('treats tool names case-insensitively for the retention', async () => {
    const { store } = setup();
    await store.put('a1', { serviceId: 's1', tool: 'Trivy' }, trivy('1'), { keep: 1 });
    await store.put('a2', { serviceId: 's1', tool: 'trivy' }, trivy('2'), { keep: 1 });
    expect([...(await store.listIds())]).toEqual(['a2']);
  });

  it('needs a second write only when the table holds more than the setting allows', async () => {
    const { db, store } = setup();
    const meta = { serviceId: 's1', tool: 'trivy' };
    for (const id of ['a1', 'a2', 'a3', 'a4']) await store.put(id, meta, trivy(id));
    db.resetWrites();
    await store.put('a5', meta, trivy('a5'), { keep: 2 });
    expect(db.writes(TABLE)).toBe(2);
    expect([...(await store.listIds())].sort()).toEqual(['a4', 'a5']);
  });

  it('replaces the result of an analysis stored twice without dropping anything', async () => {
    const { db, store } = setup();
    const meta = { serviceId: 's1', tool: 'trivy' };
    await store.put('a1', meta, trivy('old'), { keep: 1 });
    await store.put('a1', meta, trivy('new'), { keep: 1 });
    expect(db.rows(TABLE)).toHaveLength(1);
    expect(await store.get('a1')).toEqual(trivy('new'));
  });

  it('putMany stores everything in one write and skips what is already there', async () => {
    const { db, store } = setup();
    await store.put('a1', { serviceId: 's1', tool: 'trivy' }, trivy('a1'));
    db.resetWrites();
    const stored = await store.putMany([
      { analysisId: 'a1', serviceId: 's1', tool: 'trivy', result: trivy('changed') },
      { analysisId: 'a2', serviceId: 's1', tool: 'trivy', result: trivy('a2') },
      {
        analysisId: 'a3',
        serviceId: 's1',
        tool: 'syft',
        result: { artifacts: [] },
        createdAt: '2020-01-01T00:00:00.000Z',
      },
    ]);
    expect(stored).toBe(2);
    expect(db.writes(TABLE)).toBe(1);
    expect(await store.get('a1')).toEqual(trivy('a1'));
    expect(db.rows(TABLE).find((row) => row.analysisId === 'a3')?.createdAt).toBe(
      '2020-01-01T00:00:00.000Z',
    );
    db.resetWrites();
    expect(await store.putMany([])).toBe(0);
    expect(db.writes()).toBe(0);
  });

  it('deleteMany is one write, and none when there is nothing to delete', async () => {
    const { db, store } = setup();
    await store.put('a1', { serviceId: 's1', tool: 'trivy' }, trivy('a1'));
    await store.put('a2', { serviceId: 's1', tool: 'trivy' }, trivy('a2'));
    db.resetWrites();
    await store.deleteMany(['a1', 'ghost']);
    expect(db.writes(TABLE)).toBe(1);
    await store.deleteMany(['ghost']);
    await store.deleteMany([]);
    expect(db.writes(TABLE)).toBe(1);
    expect([...(await store.listIds())]).toEqual(['a2']);
  });
});
