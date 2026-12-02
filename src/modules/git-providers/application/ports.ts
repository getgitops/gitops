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
  /** the service's tools (`tools` column) */
  tools?: string[];
  /** per-service override of the organization's analysis defaults; null inherits */
  analysisSettings?: { autoAnalyze: boolean; branches: string[] | null } | null;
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
    /** the organization's default tools are copied here (ADR 0007); omitted = the service default */
    tools?: string[];
  }): Promise<{ id: string; slug: string }>;
  setSource(id: string, source: ServiceSource | null): Promise<void>;
  delete(id: string): Promise<void>;
}

export type ProjectRef = { id: string; name: string; slug: string; organizationId: string | null };

export interface ProjectGateway {
  find(id: string): Promise<ProjectRef | null>;
}

/** What the analysis settings need to write on a service. */
export interface ServiceAnalysisGateway extends Pick<ServiceGateway, 'find'> {
  updateAnalysis(
    id: string,
    input: {
      analysisSettings: { autoAnalyze: boolean; branches: string[] | null };
      tools: string[];
    },
  ): Promise<void>;
}
