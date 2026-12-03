/**
 * Which service of a project a repository belongs to by name (ADR 0007). Used when repositories
 * are added to a project (the repository is linked instead of creating a duplicate service) and to
 * suggest a repository on a service that is not connected yet.
 *
 * The criterion is the repository's `name` (the `repo` of `owner/repo`) normalized with the slug
 * rule of the services:
 * 1. the service whose **slug** equals it;
 * 2. otherwise the only service whose **name**, normalized to a slug, equals it.
 */

export type MatchableService = { slug: string; name: string; source: unknown };

type Normalize = (value: string) => string;

/** The slug a repository would get as a new service. */
export function repositorySlug(normalize: Normalize, repositoryName: string): string {
  return normalize(repositoryName) || 'repository';
}

/**
 * The service without `source` that `repositoryName` links to. A service with that slug that is
 * already connected counts as taken: the repository then gets a new service with a suffix, it is
 * not linked to another one by name. Ambiguous name matches link nothing.
 */
export function findServiceForRepository<T extends MatchableService>(
  normalize: Normalize,
  repositoryName: string,
  services: T[],
): T | null {
  const base = repositorySlug(normalize, repositoryName);
  const bySlug = services.find((service) => service.slug === base);
  if (bySlug) return bySlug.source ? null : bySlug;
  const byName = services.filter((service) => !service.source && normalize(service.name) === base);
  return byName.length === 1 ? byName[0] : null;
}

/** The repository suggested for a service: the only one whose name matches its slug or name. */
export function suggestRepositoryForService<T extends { name: string }>(
  normalize: Normalize,
  service: { slug: string; name: string },
  repositories: T[],
): T | null {
  const serviceName = normalize(service.name);
  const matches = repositories.filter((repository) => {
    const name = repositorySlug(normalize, repository.name);
    return name === service.slug || name === serviceName;
  });
  return matches.length === 1 ? matches[0] : null;
}
