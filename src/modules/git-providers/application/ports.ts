/**
 * What the repository catalog needs from other modules. The composition root (`index.ts`) wires the
 * real ones (projects, code report); tests pass fakes.
 */

export type ServiceSource = { provider: string; connectionId: string; repositoryId: string };

export type ServiceRef = {
  id: string;
  projectId: string;
  slug: string;
  name: string;
  source: ServiceSource | null;
};

/** Code Report services, as far as repositories are concerned. */
export interface ServiceGateway {
  find(id: string): Promise<ServiceRef | null>;
  /** The slug rule of the services (`api-gateway`), so a derived slug is valid. */
  normalizeSlug(value: string): string;
  /** Slugs are unique across every project, not only inside one. */
  slugTaken(slug: string): Promise<boolean>;
  create(input: {
    projectId: string;
    name: string;
    slug: string;
    description?: string;
    source: ServiceSource;
  }): Promise<{ id: string; slug: string }>;
  setSource(id: string, source: ServiceSource | null): Promise<void>;
  delete(id: string): Promise<void>;
}

export type ProjectRef = { id: string; name: string; slug: string; organizationId: string | null };

export interface ProjectGateway {
  find(id: string): Promise<ProjectRef | null>;
}
