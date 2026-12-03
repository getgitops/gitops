import { error, fail } from '@sveltejs/kit';
import { codeReportService, codeReportAnalysisService } from '#modules/code-report';
import { projectService } from '#modules/projects';
import { cancanService } from '#modules/auth';
import {
  findServiceForRepository,
  analysisWorkersEnabled,
  readGithubAppConfig,
  gitConnectionService,
  gitRepositoryService,
  repositoryAssignmentService,
} from '#modules/git-providers';
import { emptyAnalysisSummary } from '#lib/code-report/analysis-summary';
import {
  canManageConnections,
  canManageProjectRepositories,
  repositoryErrorCode,
} from '#lib/server/git-connections';

export async function load({ parent, locals }) {
  const { project } = await parent();

  const canRead = await cancanService.canSessionUser(
    locals.user,
    'project:codereport:reports:read',
    {
      scope: 'project',
      projectId: project.id,
      organizationId: project.organization?.id,
    },
  );

  if (!canRead) {
    throw error(403, 'Forbidden');
  }

  const canCreate = await cancanService.canSessionUser(
    locals.user,
    'project:codereport:reports:create',
    {
      scope: 'project',
      projectId: project.id,
      organizationId: project.organization?.id,
    },
  );

  const organizationId = project.organization?.id as string | undefined;
  const [canReadRepositories, canAddRepositories] = await Promise.all([
    canManageProjectRepositories(locals, project, 'read'),
    canManageProjectRepositories(locals, project, 'create'),
  ]);
  const services = await codeReportService.listByProject(project.id);
  const repositories = await loadRepositories({
    locals,
    organizationId,
    projectId: project.id,
    services,
    canRead: canReadRepositories,
    canAdd: canAddRepositories,
  });

  const servicesWithSeverity = await Promise.all(
    services.map(async (service) => {
      const latest = await codeReportAnalysisService.getLatestByTool(service.id, ['trivy']);
      const analysis = latest.trivy;
      const summary =
        analysis?.status === 'completed' ? (analysis.summary ?? emptyAnalysisSummary()) : null;

      return {
        ...service,
        lastScanAt: analysis?.createdAt ?? null,
        severity: summary?.vulnerabilities ?? null,
        repository: repositories.byService[service.id]
          ? { ...repositories.byService[service.id], lastTrigger: analysis?.trigger ?? null }
          : null,
      };
    }),
  );

  return {
    services: servicesWithSeverity,
    canCreate,
    githubEnabled: readGithubAppConfig().enabled,
    repositories: {
      canAdd: canAddRepositories,
      available: repositories.available,
      connections: repositories.connections,
      canReadIntegrations: repositories.canReadIntegrations,
    },
  };
}

type RepositoryView = {
  owner: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  disconnected: boolean;
  provider: string;
  connectionName: string | null;
  defaultBranch: string;
};

/**
 * What the page needs about repositories: the badge of each service that has a `source` and, for
 * who can add, the available repositories of the organization. Needs only the project permissions.
 */
async function loadRepositories(input: {
  locals: App.Locals;
  organizationId: string | undefined;
  projectId: string;
  /** the project's services: those without `source` are what a repository can be linked to */
  services: { slug: string; name: string; source: unknown }[];
  canRead: boolean;
  canAdd: boolean;
}) {
  const empty = {
    byService: {} as Record<string, RepositoryView>,
    available: [] as {
      id: string;
      connectionId: string;
      fullName: string;
      private: boolean;
      defaultBranch: string;
      linkTarget: { name: string; slug: string } | null;
    }[],
    connections: [] as { id: string; name: string }[],
    canReadIntegrations: false,
  };
  if (!input.organizationId || (!input.canRead && !input.canAdd)) return empty;

  const byService: Record<string, RepositoryView> = {};
  if (input.canRead) {
    const names = new Map(
      (await gitConnectionService.listByOrganization(input.organizationId)).map((connection) => [
        connection.id,
        connection.name,
      ]),
    );
    for (const row of await gitRepositoryService.listByProject(
      input.organizationId,
      input.projectId,
    )) {
      if (!row.serviceId) continue;
      byService[row.serviceId] = {
        owner: row.owner,
        name: row.name,
        fullName: row.fullName,
        htmlUrl: row.htmlUrl,
        disconnected: row.status === 'disconnected',
        provider: row.provider,
        connectionName: names.get(row.connectionId) ?? null,
        defaultBranch: row.defaultBranch,
      };
    }
  }
  if (!input.canAdd) return { ...empty, byService };

  const [available, connections, canReadIntegrations] = await Promise.all([
    repositoryAssignmentService.listAvailableForProject(input.organizationId, input.projectId),
    gitConnectionService.listByOrganization(input.organizationId),
    canManageConnections(input.locals, input.organizationId, 'read'),
  ]);
  return {
    byService,
    available: available.map((row) => {
      // adding it links it to this service instead of creating another one (same rule as `assignToProject`)
      const target = findServiceForRepository(
        (value) => codeReportService.normalizeSlug(value),
        row.name,
        input.services,
      );
      return {
        id: row.id,
        connectionId: row.connectionId,
        fullName: row.fullName,
        private: row.private,
        defaultBranch: row.defaultBranch,
        linkTarget: target ? { name: target.name, slug: target.slug } : null,
      };
    }),
    connections: connections
      .filter((connection) => connection.status !== 'removed')
      .map((connection) => ({ id: connection.id, name: connection.name })),
    canReadIntegrations,
  };
}

export const actions = {
  create: async ({ request, params, locals }) => {
    const project = await projectService.getProjectBySlug(params.slug);

    const canCreate = await cancanService.canSessionUser(
      locals.user,
      'project:codereport:reports:create',
      {
        scope: 'project',
        projectId: project.id,
        organizationId: project.organization?.id,
      },
    );

    if (!canCreate) {
      return fail(403, { error: 'Forbidden' });
    }

    const formData = await request.formData();
    const name = String(formData.get('name') || '').trim();
    const slug = String(formData.get('slug') || '').trim();
    const description = String(formData.get('description') || '').trim();
    const tags = formData
      .getAll('tags')
      .map((tag) => String(tag).trim())
      .filter((tag) => tag.length > 0);

    try {
      await codeReportService.createService({
        project: params.slug,
        name,
        slug: slug || undefined,
        description: description || undefined,
        tags,
      });
      return { success: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create service';
      return fail(400, { error: message, name, slug, description, tags });
    }
  },

  /** Creates one service per selected repository; the modal posts here. */
  addRepositories: async ({ request, params, locals }) => {
    const project = await projectService.getProjectBySlug(params.slug);
    if (!(await canManageProjectRepositories(locals, project, 'create')) || !locals.user) {
      return fail(403, { repositoriesError: 'forbidden' });
    }
    const formData = await request.formData();
    const repositoryIds = formData
      .getAll('repositoryId')
      .map((value) => String(value))
      .filter(Boolean);
    if (repositoryIds.length === 0) return fail(400, { repositoriesError: 'no_selection' });

    try {
      const result = await repositoryAssignmentService.assignToProject({
        projectId: project.id,
        repositoryIds,
        actorUserId: locals.user.id,
      });
      return { repositoriesAssigned: result, workersEnabled: analysisWorkersEnabled() };
    } catch (cause) {
      return fail(400, { repositoriesError: repositoryErrorCode(cause) });
    }
  },
};
