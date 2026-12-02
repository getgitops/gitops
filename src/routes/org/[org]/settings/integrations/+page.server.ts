import { error, fail, redirect } from '@sveltejs/kit';
import {
  ANALYSIS_TOOLS,
  GIT_REPOSITORY_STATUSES,
  analysisSettingsService,
  gitConnectionManageUrl,
  gitConnectionService,
  gitRepositoryService,
  readGithubAppConfig,
  type GitRepositoryStatus,
} from '#modules/git-providers';
import { organizationService } from '#modules/organization';
import { analysisFieldErrors, readBranchPatterns } from '#lib/server/analysis-settings';
import {
  canManageConnections,
  connectionErrorCode,
  connectionErrorStatus,
  repositoryErrorCode,
} from '#lib/server/git-connections';

export async function load({ parent, locals, url }) {
  const { organization } = await parent();
  if (!(await canManageConnections(locals, organization.id, 'read'))) throw error(403, 'Forbidden');

  const requestedTab = url.searchParams.get('tab');
  const tab =
    requestedTab === 'repositories' || requestedTab === 'analysis' ? requestedTab : 'connections';
  const status = url.searchParams.get('status');
  const filter = {
    connectionId: url.searchParams.get('connection') || undefined,
    search: url.searchParams.get('q') || undefined,
    status: GIT_REPOSITORY_STATUSES.includes(status as GitRepositoryStatus)
      ? (status as GitRepositoryStatus)
      : undefined,
  };

  const [connections, counts, catalog, analysis, canCreate, canUpdate, canDelete] = await Promise.all([
    gitConnectionService.listByOrganization(organization.id),
    gitRepositoryService.countByConnection(organization.id),
    tab === 'repositories'
      ? gitRepositoryService.listCatalog(organization.id, filter)
      : Promise.resolve([]),
    tab === 'analysis'
      ? analysisSettingsService.getOrganizationDefaults(organization.id)
      : Promise.resolve(null),
    canManageConnections(locals, organization.id, 'create'),
    canManageConnections(locals, organization.id, 'update'),
    canManageConnections(locals, organization.id, 'delete'),
  ]);

  return {
    organizationId: organization.id as string,
    orgSlug: organization.slug as string,
    tab,
    filter: { connectionId: filter.connectionId ?? '', q: filter.search ?? '', status: filter.status ?? '' },
    connections: connections.map((connection) => ({
      ...connection.toJson(),
      manageUrl: gitConnectionManageUrl(connection),
      repositoryCount: counts[connection.id] ?? 0,
    })),
    catalog,
    analysis,
    analysisTools: [...ANALYSIS_TOOLS],
    githubConfigured: readGithubAppConfig().enabled,
    canCreate,
    canUpdate,
    canDelete,
    // where the setup route sends the user back to
    outcome: {
      connected: url.searchParams.get('connected'),
      error: url.searchParams.get('error'),
    },
  };
}

async function organizationOf(slug: string) {
  const organization = await organizationService.tryFindBySlug(slug);
  if (!organization) throw error(404, 'Organization not found');
  return organization;
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '');

export const actions = {
  /** Plain form post (works without JavaScript): leaves for the provider's install page. */
  async connect({ request, locals, params, url }) {
    const organization = await organizationOf(params.org);
    if (!(await canManageConnections(locals, organization.id, 'create'))) {
      return fail(403, { error: 'forbidden' });
    }
    const form = await request.formData();
    if (text(form, 'provider') !== 'github' || !locals.user) {
      return fail(400, { error: 'not_configured' });
    }

    let installUrl: string;
    try {
      installUrl = gitConnectionService.beginConnect({
        organizationId: organization.id,
        userId: locals.user.id,
        provider: 'github',
      });
    } catch (cause) {
      const code = connectionErrorCode(cause);
      throw redirect(303, `${url.pathname}?error=${encodeURIComponent(code)}`);
    }
    // La URL se construye en el servidor a partir de GITHUB_WEB_URL: no viene del usuario.
    throw redirect(303, installUrl, { external: true });
  },

  async rename({ request, locals, params }) {
    const organization = await organizationOf(params.org);
    if (!(await canManageConnections(locals, organization.id, 'update'))) {
      return fail(403, { error: 'forbidden' });
    }
    const form = await request.formData();
    const id = text(form, 'connectionId');
    try {
      await gitConnectionService.rename(id, organization.id, text(form, 'name'));
    } catch (cause) {
      const code = connectionErrorCode(cause);
      return fail(connectionErrorStatus(code), { error: code, connectionId: id });
    }
    return { renamed: id };
  },

  async remove({ request, locals, params }) {
    const organization = await organizationOf(params.org);
    if (!(await canManageConnections(locals, organization.id, 'delete'))) {
      return fail(403, { error: 'forbidden' });
    }
    const form = await request.formData();
    const id = text(form, 'connectionId');
    // removing asks to type the name: checked here too, not only in the browser
    const current = (await gitConnectionService.listByOrganization(organization.id)).find(
      (connection) => connection.id === id,
    );
    if (!current) return fail(404, { error: 'not_found', connectionId: id });
    if (text(form, 'confirmName') !== current.name) {
      return fail(400, { error: 'confirm_name', connectionId: id });
    }
    try {
      await gitConnectionService.remove(id, organization.id);
    } catch (cause) {
      const code = connectionErrorCode(cause);
      return fail(connectionErrorStatus(code), { error: code, connectionId: id });
    }
    return { removed: id };
  },

  /** Syncs one connection and waits for it: the page answers with the summary. */
  async sync({ request, locals, params }) {
    const organization = await organizationOf(params.org);
    if (!(await canManageConnections(locals, organization.id, 'update'))) {
      return fail(403, { error: 'forbidden' });
    }
    const form = await request.formData();
    const id = text(form, 'connectionId');
    const current = (await gitConnectionService.listByOrganization(organization.id)).find(
      (connection) => connection.id === id,
    );
    if (!current) return fail(404, { error: 'not_found', connectionId: id });
    try {
      const summary = await gitRepositoryService.syncConnection(id);
      return { synced: { connectionId: id, name: current.name, summary } };
    } catch (cause) {
      return fail(400, { error: repositoryErrorCode(cause), connectionId: id });
    }
  },

  async syncAll({ locals, params }) {
    const organization = await organizationOf(params.org);
    if (!(await canManageConnections(locals, organization.id, 'update'))) {
      return fail(403, { error: 'forbidden' });
    }
    const results = await gitRepositoryService.syncOrganization(organization.id);
    return { syncedAll: results };
  },

  /** Organization defaults for analysis; a plain form post, so it works without JavaScript. */
  async saveAnalysisDefaults({ request, locals, params }) {
    const organization = await organizationOf(params.org);
    if (!(await canManageConnections(locals, organization.id, 'update'))) {
      return fail(403, { analysisError: 'forbidden' });
    }
    const form = await request.formData();
    const branches = readBranchPatterns(form);
    const tools = form.getAll('tools').map(String);
    try {
      await analysisSettingsService.updateOrganizationDefaults(organization.id, { branches, tools });
    } catch (cause) {
      const { fields } = analysisFieldErrors(cause);
      return fail(400, { analysisError: 'invalid', analysisFields: fields, branches, tools });
    }
    return { analysisSaved: true };
  },
};
