import { Domain } from '#lib/server/domain/domain';
import { ProjectDomain } from '../../projects/domain/project.domain';

/** Where a service comes from when it was created from a connected repository (ADR 0007). */
export type CodeReportServiceSource = {
  provider: string;
  connectionId: string;
  /** id of the `git_repositories` row, not the provider's id */
  repositoryId: string;
};

export function normalizeServiceSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function readSource(value: unknown): CodeReportServiceSource | null {
  if (!value || typeof value !== 'object') return null;
  const { provider, connectionId, repositoryId } = value as Record<string, unknown>;
  if (
    typeof provider !== 'string' ||
    typeof connectionId !== 'string' ||
    typeof repositoryId !== 'string'
  ) {
    return null;
  }
  return { provider, connectionId, repositoryId };
}

export class CodeReportServiceDomain extends Domain {
  public projectId: string = '';
  public slug: string = '';
  public name: string = '';
  public description?: string | null = null;
  public tags: string[] = [];
  public tools: string[] = [];
  public project: ProjectDomain | null = null;
  public source: CodeReportServiceSource | null = null;

  constructor(data: any) {
    super(data);
    this.projectId = data.projectId;
    this.slug = data.slug;
    this.name = data.name;
    this.description = data.description;
    this.tags = Array.isArray(data.tags) ? data.tags : [];
    this.project = data.project ? new ProjectDomain(data.project) : null;
    this.tools = Array.isArray(data.tools) ? data.tools : [];
    this.source = readSource(data.source);
  }

  toJson() {
    return {
      id: this.id,
      projectId: this.projectId,
      slug: this.slug,
      name: this.name,
      description: this.description,
      tags: this.tags,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      project: this.project ? this.project.toJson() : null,
      tools: this.tools,
      source: this.source,
    };
  }
}
