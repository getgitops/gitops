import { error, fail, redirect } from '@sveltejs/kit';
import { codeReportService, codeReportAnalysisService } from '#modules/code-report';
import { projectService } from '#modules/projects';
import { cancanService } from '#modules/auth';
import {
  ANALYSIS_TOOLS,
  gitConnectionService,
  analysisSettingsService,
  analysisWorkersEnabled,
  gitRepositoryService,
  manualAnalysisService,
  repositoryAssignmentService,
  suggestRepositoryForService,
} from '#modules/git-providers';
import { analysisFieldErrors, readBranchPatterns } from '#lib/server/analysis-settings';
import {
  canManageConnections,
  canManageProjectRepositories,
  repositoryErrorCode,
} from '#lib/server/git-connections';
import {
  DEFAULT_RUNS_LIMIT,
  MAX_RUNS_LIMIT,
  groupAnalysisRuns,
} from '#lib/code-report/analysis-runs';
import { loadServiceMonitors } from '#lib/server/monitoring/service-monitors';

const CODE_REPORT_TOOLS = ['trivy', 'syft', 'sbom', 'gitleaks'];

export async function load({ parent, params, locals, url }) {
  const startedAt = performance.now();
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

  const [canCreate, canDelete, canUpdate] = await Promise.all([
    cancanService.canSessionUser(locals.user, 'project:codereport:reports:create', {
      scope: 'project',
      projectId: project.id,
      organizationId: project.organization?.id,
    }),
    cancanService.canSessionUser(locals.user, 'project:codereport:reports:delete', {
      scope: 'project',
      projectId: project.id,
      organizationId: project.organization?.id,
    }),
    cancanService.canSessionUser(locals.user, 'project:codereport:reports:update', {
      scope: 'project',
      projectId: project.id,
      organizationId: project.organization?.id,
    }),
  ]);

  let service;
  try {
    service = await codeReportService.getByProjectIdAndSlug(project.id, params.serviceSlug);
  } catch (err) {
    if (err instanceof Error && err.message === 'Service not found') {
      throw error(404, 'Service not found');
    }
    throw err;
  }
  const analysesStartedAt = performance.now();
  const requested = Number.parseInt(url.searchParams.get('runs') ?? '', 10);
  const runsLimit = Number.isFinite(requested)
    ? Math.min(Math.max(requested, DEFAULT_RUNS_LIMIT), MAX_RUNS_LIMIT)
    : DEFAULT_RUNS_LIMIT;
  try {
    const [overview, riskWeights, monitoring, runRows] = await Promise.all([
      codeReportAnalysisService.getServiceOverview(service.id),
      codeReportService.getRiskWeightsByProjectId(project.id),
      loadServiceMonitors(locals, project, service.id),
      codeReportAnalysisService.listRunRows(service.id, (runsLimit + 1) * 6),
    ]);
    const allRuns = groupAnalysisRuns(runRows, runsLimit + 1);
    const runs = allRuns.slice(0, runsLimit);
    const { latestAnalysis, latestByTool, analysisHistory } = overview;
    for (const tool of [...(service.tools ?? []), ...CODE_REPORT_TOOLS]) {
      if (!Object.hasOwn(latestByTool, tool)) latestByTool[tool] = null;
    }
    locals.logger.debug(
      {
        serviceId: service.id,
        historyEntries: analysisHistory.length,
        analysesDurationMs: performance.now() - analysesStartedAt,
        durationMs: performance.now() - startedAt,
      },
      'code report service detail loaded',
    );

    // the repository behind the service (only for services created from one)
    const repository = service.source
      ? await gitRepositoryService.findByService(service.id)
      : null;
    const [canReadRepository, canRemoveRepository] = repository
      ? await Promise.all([
          canManageProjectRepositories(locals, project, 'read'),
          canManageProjectRepositories(locals, project, 'delete'),
        ])
      : [false, false];

    const connection =
      repository && canReadRepository && project.organization?.id
        ? (await gitConnectionService.listByOrganization(project.organization.id)).find(
            (candidate) => candidate.id === repository.connectionId,
          )
        : undefined;

    // analysis on push only applies to services connected to a repository
    const organizationId = project.organization?.id;
    const analysis =
      service.source && organizationId
        ? await analysisSettingsService
            .getOrganizationDefaults(organizationId)
            .then(async (defaults) => {
              const canReadOrganization = await canManageConnections(
                locals,
                organizationId,
                'read',
              );
              const effective = await analysisSettingsService.effectiveForService(
                organizationId,
                service,
              );
              return {
                effective,
                organizationBranches: defaults.branches,
                override: service.analysisSettings ?? null,
                tools: [...ANALYSIS_TOOLS],
                defaultBranch: repository?.defaultBranch ?? null,
                workersEnabled: analysisWorkersEnabled(),
                canReadOrganization,
              };
            })
        : null;

    const linking = service.source
      ? null
      : await loadLinking({ locals, project, service, organizationId });

    return {
      analysis,
      linking,
      // tab to open (kept by the settings form action so saving without JavaScript stays there)
      tab: url.searchParams.get('tab'),
      canUpdate,
      repository:
        repository && canReadRepository
          ? {
              id: repository.id,
              owner: repository.owner,
              name: repository.name,
              fullName: repository.fullName,
              htmlUrl: repository.htmlUrl,
              disconnected: repository.status === 'disconnected',
              provider: repository.provider,
              connectionName: connection?.name ?? null,
              defaultBranch: repository.defaultBranch,
              lastTrigger: runs[0]?.trigger ?? null,
            }
          : null,
      runs,
      runsLimit,
      hasMoreRuns: allRuns.length > runsLimit && runsLimit < MAX_RUNS_LIMIT,
      canRemoveRepository: Boolean(repository && canReadRepository && canRemoveRepository),
      service,
      latestAnalysis,
      latestByTool,
      analysisHistory,
      riskWeights,
      canCreate,
      canDelete,
      monitoring,
    };
  } catch (err) {
    locals.logger.error({ err, serviceId: service.id }, 'code report service detail failed');
    throw err;
  }
}

type LinkingData = {
  /** can the user connect the service to a repository (`project:codereport:repositories:create`) */
  canLink: boolean;
  repositories: {
    id: string;
    connectionId: string;
    fullName: string;
    private: boolean;
    defaultBranch: string;
  }[];
  connections: { id: string; name: string }[];
  canReadIntegrations: boolean;
  /** id of the repository whose name matches the service's slug or name, if there is exactly one */
  suggestedId: string | null;
};

/**
 * What the settings tab of a service without `source` needs to offer "Link to a repository": the
 * `available` repositories of the organization. Without permission only the explanation is shown.
 */
async function loadLinking(input: {
  locals: App.Locals;
  project: { id: string; organization?: { id?: string | null } | null };
  service: { slug: string; name: string };
  organizationId: string | undefined;
}): Promise<LinkingData> {
  const empty: LinkingData = {
    canLink: false,
    repositories: [],
    connections: [],
    canReadIntegrations: false,
    suggestedId: null,
  };
  const { locals, project, service, organizationId } = input;
  if (!organizationId || !(await canManageProjectRepositories(locals, project, 'create'))) {
    return empty;
  }
  const [available, connections, canReadIntegrations] = await Promise.all([
    repositoryAssignmentService.listAvailableForProject(organizationId, project.id),
    gitConnectionService.listByOrganization(organizationId),
    canManageConnections(locals, organizationId, 'read'),
  ]);
  const suggested = suggestRepositoryForService(
    (value) => codeReportService.normalizeSlug(value),
    service,
    available,
  );
  return {
    canLink: true,
    repositories: available.map((row) => ({
      id: row.id,
      connectionId: row.connectionId,
      fullName: row.fullName,
      private: row.private,
      defaultBranch: row.defaultBranch,
    })),
    connections: connections
      .filter((connection) => connection.status !== 'removed')
      .map((connection) => ({ id: connection.id, name: connection.name })),
    canReadIntegrations,
    suggestedId: suggested?.id ?? null,
  };
}

export const actions = {
  deleteService: async ({ params, locals }) => {
    const project = await projectService.getProjectBySlug(params.slug);

    const canDelete = await cancanService.canSessionUser(
      locals.user,
      'project:codereport:reports:delete',
      {
        scope: 'project',
        projectId: project.id,
        organizationId: project.organization?.id,
      },
    );

    if (!canDelete) {
      return fail(403, { error: 'Forbidden' });
    }

    try {
      const service = await codeReportService.getByProjectIdAndSlug(project.id, params.serviceSlug);
      await codeReportService.deleteService(service.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete service';
      return fail(400, { error: message });
    }

    throw redirect(303, `/org/${params.org}/projects/${params.slug}/code-report/services`);
  },

  /** Detaches the repository from the service; optionally deletes the service as well. */
  removeRepository: async ({ request, params, locals }) => {
    const project = await projectService.getProjectBySlug(params.slug);
    if (!(await canManageProjectRepositories(locals, project, 'delete'))) {
      return fail(403, { repositoryError: 'forbidden' });
    }
    const formData = await request.formData();
    const deleteService = formData.get('deleteService') === 'on';

    try {
      const service = await codeReportService.getByProjectIdAndSlug(project.id, params.serviceSlug);
      const repository = await gitRepositoryService.findByService(service.id);
      if (!repository) return fail(404, { repositoryError: 'not_found' });
      await repositoryAssignmentService.unassign({
        projectId: project.id,
        repositoryId: repository.id,
        deleteService,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'Service not found') {
        return fail(404, { repositoryError: 'service_not_found' });
      }
      return fail(400, { repositoryError: repositoryErrorCode(err) });
    }

    if (deleteService) {
      throw redirect(303, `/org/${params.org}/projects/${params.slug}/code-report/services`);
    }
    return { repositoryRemoved: true };
  },

  /**
   * Connects a service without `source` (created by the CLI) to a repository of the catalog.
   * `?/linkRepository&tab=settings` keeps the user on the settings tab, also without JavaScript.
   */
  linkRepository: async ({ request, params, locals }) => {
    const project = await projectService.getProjectBySlug(params.slug);
    if (!(await canManageProjectRepositories(locals, project, 'create')) || !locals.user) {
      return fail(403, { linkError: 'forbidden' });
    }
    let service;
    try {
      service = await codeReportService.getByProjectIdAndSlug(project.id, params.serviceSlug);
    } catch {
      return fail(404, { linkError: 'service_not_found' });
    }
    const repositoryId = String((await request.formData()).get('repositoryId') ?? '').trim();
    if (!repositoryId) return fail(400, { linkError: 'no_selection' });

    try {
      const linked = await repositoryAssignmentService.linkExistingService(
        project.id,
        service.id,
        repositoryId,
        locals.user.id,
      );
      return {
        repositoryLinked: true,
        analysisQueued: linked.analysisQueued,
        workersEnabled: analysisWorkersEnabled(),
      };
    } catch (cause) {
      return fail(400, { linkError: repositoryErrorCode(cause) });
    }
  },

  /** Analysis on push of a service connected to a repository (ADR 0007). */
  saveAnalysisSettings: async ({ request, params, locals }) => {
    const project = await projectService.getProjectBySlug(params.slug);
    const canUpdate = await cancanService.canSessionUser(
      locals.user,
      'project:codereport:reports:update',
      {
        scope: 'project',
        projectId: project.id,
        organizationId: project.organization?.id,
      },
    );
    if (!canUpdate) return fail(403, { analysisError: 'forbidden' });

    let service;
    try {
      service = await codeReportService.getByProjectIdAndSlug(project.id, params.serviceSlug);
    } catch {
      return fail(404, { analysisError: 'not_found' });
    }
    if (!service.source) return fail(400, { analysisError: 'not_connected' });

    const form = await request.formData();
    const custom = form.get('branchesMode') === 'custom';
    const branches = readBranchPatterns(form);
    const tools = form.getAll('tools').map(String);
    try {
      await analysisSettingsService.updateServiceSettings(service.id, {
        autoAnalyze: form.get('autoAnalyze') === 'on',
        branches: custom ? branches : null,
        tools,
      });
    } catch (cause) {
      const { code, fields } = analysisFieldErrors(cause);
      return fail(code === 'not_found' ? 404 : 400, {
        analysisError: code,
        analysisFields: fields,
      });
    }
    return { analysisSaved: true };
  },

  /** "Analyze now": queues the default branch of a service connected to a repository (1 per minute). */
  analyzeNow: async ({ params, locals }) => {
    const project = await projectService.getProjectBySlug(params.slug);
    const canUpdate = await cancanService.canSessionUser(
      locals.user,
      'project:codereport:reports:update',
      {
        scope: 'project',
        projectId: project.id,
        organizationId: project.organization?.id,
      },
    );
    if (!canUpdate) return fail(403, { analyzeError: 'forbidden' });

    let service;
    try {
      service = await codeReportService.getByProjectIdAndSlug(project.id, params.serviceSlug);
    } catch {
      return fail(404, { analyzeError: 'not_found' });
    }
    if (!service.source) return fail(400, { analyzeError: 'not_connected' });

    const result = await manualAnalysisService.analyzeNow(service.id);
    if (result.queued) return { analyzeQueued: true };
    switch (result.reason) {
      case 'rate_limited':
        return fail(429, { analyzeError: 'rate_limited' });
      case 'queue_full':
        return fail(503, { analyzeError: 'queue_full' });
      case 'disabled':
        return fail(409, { analyzeError: 'disabled' });
      case 'not_found':
        return fail(404, { analyzeError: 'not_found' });
      case 'not_connected':
        return fail(400, { analyzeError: 'not_connected' });
      default:
        return fail(500, { analyzeError: 'failed' });
    }
  },

  uploadAnalysis: async ({ request, params, locals }) => {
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
      return fail(403, { uploadError: 'Forbidden' });
    }

    const formData = await request.formData();
    const raw = String(formData.get('json') || '').trim();

    if (!raw) {
      return fail(400, { uploadError: 'Pega o sube un archivo JSON.', json: raw });
    }

    let result: unknown;
    try {
      result = JSON.parse(raw);
    } catch {
      return fail(400, { uploadError: 'El contenido no es un JSON válido.', json: raw });
    }

    try {
      const service = await codeReportService.getByProjectIdAndSlug(project.id, params.serviceSlug);
      await codeReportAnalysisService.uploadAnalysis({ serviceId: service.id, result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to upload analysis';
      return fail(400, { uploadError: message, json: raw });
    }

    return { uploadSuccess: true };
  },
};
