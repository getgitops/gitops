import { describe, expect, it } from 'vitest';
import { findServiceForRepository, suggestRepositoryForService } from './service-match';

const normalize = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
const SOURCE = { provider: 'github' };
const service = (slug: string, name = slug, source: unknown = null) => ({ slug, name, source });

describe('findServiceForRepository', () => {
  it('prefers the slug and falls back to the normalized name', () => {
    const byName = service('legacy', 'My API');
    expect(findServiceForRepository(normalize, 'My-API', [byName])).toBe(byName);
    const bySlug = service('my-api', 'Something else');
    expect(findServiceForRepository(normalize, 'My-API', [byName, bySlug])).toBe(bySlug);
  });

  it('ignores services with a source, also as a name fallback', () => {
    expect(findServiceForRepository(normalize, 'api', [service('api', 'api', SOURCE)])).toBeNull();
    expect(
      findServiceForRepository(normalize, 'api', [
        service('api', 'api', SOURCE),
        service('other', 'Api'),
      ]),
    ).toBeNull();
    expect(findServiceForRepository(normalize, 'api', [service('x', 'api', SOURCE)])).toBeNull();
  });

  it('does not guess between several services with the same name', () => {
    expect(
      findServiceForRepository(normalize, 'api', [service('a', 'Api'), service('b', 'API')]),
    ).toBeNull();
  });
});

describe('suggestRepositoryForService', () => {
  const repos = [{ name: 'api' }, { name: 'Web App' }, { name: 'worker' }];

  it('suggests the repository named like the slug or the name of the service', () => {
    expect(suggestRepositoryForService(normalize, service('api'), repos)).toBe(repos[0]);
    expect(suggestRepositoryForService(normalize, service('x', 'Web app'), repos)).toBe(repos[1]);
    expect(suggestRepositoryForService(normalize, service('billing'), repos)).toBeNull();
  });

  it('suggests nothing when several repositories match', () => {
    expect(
      suggestRepositoryForService(normalize, service('api'), [{ name: 'api' }, { name: 'API' }]),
    ).toBeNull();
  });
});
