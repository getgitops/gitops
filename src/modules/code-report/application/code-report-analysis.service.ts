import crypto from 'crypto';
import { CodeReportAnalysisRepository } from '../infrastructure/repositories/code-report-analysis.repository';
import type { CodeReportAnalysisDomain } from '../domain/code-report-analysis.domain';
import type { CodeReportGitInfo } from '../domain/code-report-analysis.domain';
import {
  buildStoredSummary,
  extractSecrets,
  extractVulnerabilities,
  type StoredAnalysisSummary,
} from '#lib/code-report/analysis-summary';
import type { AnalysisResultStore } from './analysis-result-store';
import { evaluatePolicies, type PolicyComplianceReport } from '#lib/code-report/policy-evaluation';
import type { SecurityPolicy } from '#lib/code-report/security-policy';
import { TOOL_POLICY_TYPES, DEFAULT_POLICY_TYPES } from '../domain/tool-policy-types.data';
import { createLogger } from '#lib/server/logger';
import {
  eventGitInfo,
  eventTrigger,
  resolveProjectScope,
  type CodeReportEventPublisher,
  type ProjectScopeLookup,
} from './code-report-events';

const log = createLogger('code-report-analysis');

type ServiceLookup = {
  findById(id: string): Promise<{ id: string; projectId?: string; tags?: string[] } | null>;
};

type PolicyLookup = {
  listByProject(projectId: string): Promise<SecurityPolicy[]>;
};

type AnalysisOptions = {
  events?: CodeReportEventPublisher;
  projects?: ProjectScopeLookup;
  /** where the raw results live (the analysis rows only keep the summary) */
  results: AnalysisResultStore;
  /** raw results kept per service and tool (CODE_REPORT_RESULTS_KEEP) */
  keepResults?: number;
};

/** An analysis as lists see it: summary and compliance, never the raw result. */
export type AnalysisJson = ReturnType<CodeReportAnalysisDomain['toJson']>;

/** An analysis for a detail view: its raw result is attached when it is still stored. */
export type AnalysisDetail = AnalysisJson & {
  /** completed, but its raw result is no longer kept (retention): only the summary remains */
  resultExpired: boolean;
};

export class CodeReportAnalysisService {
  private readonly events?: CodeReportEventPublisher;
  private readonly projects?: ProjectScopeLookup;
  private readonly results: AnalysisResultStore;
  private readonly keepResults?: number;

  constructor(
    private readonly repository: CodeReportAnalysisRepository,
    private readonly serviceLookup: ServiceLookup,
    private readonly policyLookup: PolicyLookup | undefined,
    options: AnalysisOptions,
  ) {
    this.events = options.events;
    this.projects = options.projects;
    this.results = options.results;
    this.keepResults = options.keepResults;
  }

  async listByService(serviceId: string) {
    const analyses = await this.repository.findByServiceId(serviceId);
    return analyses.map((analysis) => analysis.toJson());
  }

  /** Newest analyses of a service, light (no results), for the job history. */
  listRunRows(serviceId: string, limit: number) {
    return this.repository.findRunRows(serviceId, limit);
  }

  /**
   * Latest analysis of each tool plus the light history of a service (service detail view). The
   * latest of each tool carries its raw result, read from the result store (one read).
   */
  async getServiceOverview(serviceId: string) {
    const overview = await this.repository.findServiceOverview(serviceId);
    await this.attachResults(Object.values(overview.latestByTool));
    return overview;
  }

  /** The light history of a service (one entry per completed analysis, summary only): trends. */
  async getAnalysisHistory(serviceId: string) {
    return (await this.repository.findServiceOverview(serviceId)).analysisHistory;
  }

  /**
   * Fills `result` of the completed analyses that do not carry it (one read of the store for all
   * of them). Those whose result is no longer kept stay `null`. Lists must not call this.
   */
  async attachResults<T extends AnalysisJson>(analyses: readonly (T | null | undefined)[]) {
    const pending = analyses.filter(
      (analysis): analysis is T =>
        analysis?.status === 'completed' && (analysis.result ?? null) === null,
    );
    if (pending.length === 0) return;
    const results = await this.results.getMany(pending.map((analysis) => analysis.id));
    for (const analysis of pending) {
      const result = results.get(analysis.id);
      if (result !== undefined) analysis.result = result;
    }
  }

  /** Like `getLatestByTool`, for several services, with the raw results (CVEs, inventory). */
  async getLatestWithResults(serviceIds: string[], tools: string[]) {
    const bySerice = new Map<string, Record<string, AnalysisJson | null>>();
    const all: (AnalysisJson | null)[] = [];
    await Promise.all(
      serviceIds.map(async (serviceId) => {
        const latest = await this.getLatestByTool(serviceId, tools);
        bySerice.set(serviceId, latest);
        all.push(...Object.values(latest));
      }),
    );
    await this.attachResults(all);
    return bySerice;
  }

  /** The latest analysis of each tool, without raw results. */
  async getLatestByTool(serviceId: string, tools: string[]) {
    const analyses = await Promise.all(
      tools.map((tool) => this.repository.findLatestByServiceIdAndTool(serviceId, tool)),
    );

    return tools.reduce<Record<string, ReturnType<CodeReportAnalysisDomain['toJson']> | null>>(
      (accumulator, tool, index) => {
        const analysis = analyses[index];
        accumulator[tool] = analysis ? analysis.toJson() : null;
        return accumulator;
      },
      {},
    );
  }

  async listByProject(serviceIds: string[]) {
    const analyses = await Promise.all(
      serviceIds.map((serviceId) => this.listByService(serviceId)),
    );
    return analyses
      .flat()
      .sort(
        (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
      );
  }

  /** One analysis without its raw result (use `getDetail` for a detail view). */
  async getById(id: string) {
    log.debug({ analysisId: id }, 'fetching analysis by id');
    const analysis = await this.repository.findById(id);
    if (!analysis) {
      throw new Error('Analysis not found');
    }
    return analysis.toJson();
  }

  /** One analysis with its raw result: from the store, or from the row when not migrated yet. */
  async getDetail(id: string): Promise<AnalysisDetail> {
    const analysis = await this.repository.findById(id);
    if (!analysis) {
      throw new Error('Analysis not found');
    }
    const json = analysis.toJson({ withLegacyResult: true });
    await this.attachResults([json]);
    return { ...json, resultExpired: json.status === 'completed' && json.result === null };
  }

  // called when a scan tool starts running against a service, reports 'in_progress' with no result yet
  async startAnalysis(input: {
    serviceId: string;
    tool: string;
    gitInfo?: CodeReportGitInfo;
    trigger?: string;
  }) {
    // const serviceId = input.serviceId?.trim();
    // if (!serviceId) {
    //   throw new Error('Service is required');
    // }

    // const service = await this.serviceLookup.findById(serviceId);
    // if (!service) {
    //   throw new Error('Service not found');
    // }

    const tool = input.tool?.trim();
    if (!tool) {
      throw new Error('Tool is required');
    }

    const id = crypto.randomUUID();
    await this.repository.create({
      id,
      serviceId: input.serviceId,
      tool,
      status: 'in_progress',
      gitInfo: input.gitInfo,
      trigger: input.trigger,
    });
    return {
      id,
      serviceId: input.serviceId,
      tool,
      status: 'in_progress',
      gitInfo: input.gitInfo,
      trigger: input.trigger,
    };
    // return this.getById(id);
  }

  // called when the tool finishes successfully with the raw JSON result
  async completeAnalysis(
    id: string,
    input: { result: unknown; gitInfo?: CodeReportGitInfo },
  ) {
    const analysis = await this.repository.findById(id);
    if (!analysis) {
      throw new Error('Analysis not found');
    }
    return this.complete(analysis, input);
  }

  private async complete(
    analysis: CodeReportAnalysisDomain,
    input: { result: unknown; gitInfo?: CodeReportGitInfo },
  ) {
    const id = analysis.id;
    if (input.result === undefined || input.result === null) {
      throw new Error('Result is required to complete an analysis');
    }

    const securityPolicies = await this.evaluateSecurityPolicies(
      analysis.serviceId,
      analysis.tool,
      input.result,
    );
    const gitInfo = this.resolveGitInfo(analysis.gitInfo, input.gitInfo, input.result);
    // counts and compliance come from the result in memory: the row only keeps them, not the result
    const summary = buildStoredSummary(input.result);

    // result store first (one write, retention included); if it fails the analysis stays open
    await this.results.put(
      id,
      { serviceId: analysis.serviceId, tool: analysis.tool },
      input.result,
      { keep: this.keepResults },
    );
    await this.repository.update(id, {
      status: 'completed',
      summary,
      securityPolicies,
      gitInfo,
      error: null,
    });

    await this.publishCompleted(
      { id, serviceId: analysis.serviceId, tool: analysis.tool, trigger: analysis.trigger },
      summary,
      gitInfo,
      securityPolicies,
    );

    return this.getById(id);
  }

  // events never break the write that already succeeded: failures are only logged
  private async publishCompleted(
    analysis: { id: string; serviceId: string; tool: string; trigger?: string | null },
    counts: StoredAnalysisSummary,
    gitInfo: CodeReportGitInfo | undefined,
    report: PolicyComplianceReport | null,
  ) {
    if (!this.events) return;
    try {
      const scope = await this.scopeForService(analysis.serviceId);

      this.events.publish(
        'code_report.analysis.completed',
        {
          analysisId: analysis.id,
          serviceId: analysis.serviceId,
          tool: analysis.tool,
          trigger: eventTrigger(analysis.trigger),
          gitInfo: eventGitInfo(gitInfo),
          summary: {
            ...counts.vulnerabilities,
            total: counts.totalVulnerabilities,
            secrets: counts.exposedSecrets,
          },
          policies: {
            status: report?.status ?? 'no_policies',
            totalViolations: report?.totalViolations ?? 0,
            blockingFailures: report?.blockingFailures ?? 0,
            failedPolicyIds: report?.failed.map((evaluation) => evaluation.policyId) ?? [],
          },
        },
        { scope },
      );

      for (const evaluation of report?.failed ?? []) {
        this.events.publish(
          'code_report.policy.violated',
          {
            analysisId: analysis.id,
            serviceId: analysis.serviceId,
            tool: analysis.tool,
            policyId: evaluation.policyId,
            policyName: evaluation.policyName,
            policyType: evaluation.type,
            enforcement: evaluation.enforcement,
            violations: evaluation.violations.length,
          },
          { scope },
        );
      }
    } catch (error) {
      log.error({ err: error, analysisId: analysis.id }, 'failed to publish analysis events');
    }
  }

  private async publishFailed(
    analysis: { id: string; serviceId: string; tool: string; trigger?: string | null },
    gitInfo: CodeReportGitInfo | null | undefined,
    error: string,
  ) {
    if (!this.events) return;
    try {
      const scope = await this.scopeForService(analysis.serviceId);
      this.events.publish(
        'code_report.analysis.failed',
        {
          analysisId: analysis.id,
          serviceId: analysis.serviceId,
          tool: analysis.tool,
          trigger: eventTrigger(analysis.trigger),
          gitInfo: eventGitInfo(gitInfo),
          error,
        },
        { scope },
      );
    } catch (publishError) {
      log.error(
        { err: publishError, analysisId: analysis.id },
        'failed to publish analysis events',
      );
    }
  }

  private async scopeForService(serviceId: string) {
    const service = await this.serviceLookup.findById(serviceId);
    return resolveProjectScope(service?.projectId, this.projects);
  }

  private resolveGitInfo(
    current: CodeReportGitInfo | null | undefined,
    incoming: CodeReportGitInfo | null | undefined,
    result: unknown,
  ): CodeReportGitInfo | undefined {
    const resolved: CodeReportGitInfo = { ...(current ?? {}), ...(incoming ?? {}) };

    if (result && typeof result === 'object' && !Array.isArray(result)) {
      const root = result as Record<string, unknown>;
      const metadata = root.Metadata;
      if (metadata && typeof metadata === 'object') {
        const row = metadata as Record<string, unknown>;
        resolved.repositoryUrl =
          resolved.repositoryUrl ?? (row.RepoURL ? String(row.RepoURL) : null);
        resolved.commit = resolved.commit ?? (row.Commit ? String(row.Commit) : null);
        resolved.commitMessage =
          resolved.commitMessage ?? (row.CommitMsg ? String(row.CommitMsg) : null);
        resolved.author = resolved.author ?? (row.Author ? String(row.Author) : null);
        resolved.committer = resolved.committer ?? (row.Committer ? String(row.Committer) : null);
      }
      resolved.scannedAt = resolved.scannedAt ?? (root.CreatedAt ? String(root.CreatedAt) : null);
      resolved.artifactName =
        resolved.artifactName ?? (root.ArtifactName ? String(root.ArtifactName) : null);
      resolved.artifactType =
        resolved.artifactType ?? (root.ArtifactType ? String(root.ArtifactType) : null);
    }

    return Object.values(resolved).some(
      (value) => value !== undefined && value !== null && value !== '',
    )
      ? resolved
      : undefined;
  }

  // compliance is frozen at completion time so the UI never re-evaluates on read
  private async evaluateSecurityPolicies(
    serviceId: string,
    tool: string,
    result: unknown,
  ): Promise<PolicyComplianceReport | null> {
    if (!this.policyLookup) return null;

    const service = await this.serviceLookup.findById(serviceId);
    if (!service?.projectId) return null;

    const policies = await this.policyLookup.listByProject(service.projectId);
    const types = TOOL_POLICY_TYPES[tool.toLowerCase()] ?? DEFAULT_POLICY_TYPES;
    const scopedPolicies = policies.filter((policy) => types.includes(policy.type));
    if (scopedPolicies.length === 0) return null;

    const checksVulnerabilities = types.includes('vulnerabilities');
    const checksSecrets = types.includes('secrets');

    return evaluatePolicies(scopedPolicies, {
      serviceId: service.id,
      serviceTags: service.tags ?? [],
      vulnerabilities: checksVulnerabilities ? extractVulnerabilities(result) : [],
      secrets: checksSecrets ? extractSecrets(result) : [],
      hasVulnerabilityScan: checksVulnerabilities,
      hasSecretScan: checksSecrets,
    });
  }

  // re-runs the policy evaluation over the latest stored analysis of each service. Needs the raw
  // results (one read of the store for all of them) and only writes the analyses whose report changed
  async revalidateLatestByServices(services: { id: string; tools?: string[] }[]) {
    let analysesUpdated = 0;
    const reports: { serviceId: string; report: PolicyComplianceReport }[] = [];

    const latestByService = new Map<string, AnalysisJson[]>();
    for (const service of services) {
      const tools = service.tools?.length ? service.tools : ['trivy'];
      const latest = await this.getLatestByTool(service.id, tools);
      latestByService.set(
        service.id,
        Object.values(latest).filter(
          (analysis): analysis is AnalysisJson => analysis?.status === 'completed',
        ),
      );
    }
    await this.attachResults([...latestByService.values()].flat());

    for (const [serviceId, analyses] of latestByService) {
      for (const analysis of analyses) {
        // without its result (no longer kept) the compliance it already has is all there is
        if (analysis.result === null) continue;
        const report = await this.evaluateSecurityPolicies(
          analysis.serviceId,
          analysis.tool,
          analysis.result,
        );
        if (!report) continue;

        reports.push({ serviceId, report });
        if (JSON.stringify(report) === JSON.stringify(analysis.securityPolicies)) continue;
        await this.repository.update(analysis.id, { securityPolicies: report });
        analysesUpdated += 1;
      }
    }

    return {
      servicesEvaluated: new Set(reports.map((entry) => entry.serviceId)).size,
      analysesUpdated,
      reports,
    };
  }

  // called when the tool could not run/complete, records the reason instead of a result
  async failAnalysis(id: string, input: { error: string; gitInfo?: CodeReportGitInfo }) {
    const analysis = await this.repository.findById(id);
    if (!analysis) {
      throw new Error('Analysis not found');
    }

    const error = input.error?.trim();
    if (!error) {
      throw new Error('Error reason is required to fail an analysis');
    }

    await this.repository.update(id, {
      status: 'failed',
      error,
      gitInfo: input.gitInfo,
    });

    await this.publishFailed(analysis, input.gitInfo ?? analysis.gitInfo, error);

    return this.getById(id);
  }

  // --- analysis queue (ADR 0007): one `queued` row per tool of a job, moved by the job's lifecycle ---

  /** Creates the `queued` rows of a job, in one GitDB commit. */
  async createQueued(
    items: {
      id: string;
      serviceId: string;
      tool: string;
      gitInfo: CodeReportGitInfo;
      trigger: string;
    }[],
  ) {
    await this.repository.createMany(items.map((item) => ({ ...item, status: 'queued' as const })));
  }

  /** Back to `queued` (a retry, or a coalesced push), with the git info of the newest request. */
  async markQueued(ids: string[], changes: { gitInfo?: CodeReportGitInfo; trigger?: string } = {}) {
    await this.repository.updateMany(ids, { ...changes, status: 'queued', error: null });
  }

  async markInProgress(ids: string[]) {
    await this.repository.updateMany(ids, { status: 'in_progress', error: null });
  }

  /** Definitive failure of a job: `error` is a short code. Publishes `code_report.analysis.failed`. */
  async failMany(ids: string[], error: string) {
    const open = await this.repository.findUnfinished(ids);
    await this.repository.updateMany(
      open.map((analysis) => analysis.id),
      { status: 'failed', error },
    );
    for (const analysis of open) {
      await this.publishFailed(analysis, analysis.gitInfo, error);
    }
  }

  /**
   * Sets `gitInfo.commit` on the open analyses among `ids` (the worker resolved HEAD): one write
   * per distinct resulting `gitInfo` (normally one for the whole job), none when nothing changes.
   */
  async setCommit(ids: string[], commit: string) {
    const open = await this.repository.findUnfinished(ids);
    const groups = new Map<string, { gitInfo: CodeReportGitInfo; ids: string[] }>();
    for (const analysis of open) {
      if (analysis.gitInfo?.commit === commit) continue;
      const gitInfo = { ...(analysis.gitInfo ?? {}), commit };
      const key = JSON.stringify(gitInfo);
      const group = groups.get(key) ?? { gitInfo, ids: [] };
      group.ids.push(analysis.id);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      await this.repository.updateMany(group.ids, { gitInfo: group.gitInfo });
    }
  }

  async deleteMany(ids: string[]) {
    await this.repository.deleteMany(ids);
    await this.results.deleteMany(ids);
  }

  /** Startup: rows the queue owned that a restart left open can never finish. Returns how many. */
  async failInterruptedJobAnalyses(triggers: readonly string[]) {
    const open = await this.repository.findOpenByTriggers(triggers);
    await this.repository.updateMany(
      open.map((analysis) => analysis.id),
      { status: 'failed', error: 'interrupted' },
    );
    return open.length;
  }

  /**
   * What the internal worker API (#159) calls to store the result of one tool of a job. Same path
   * as the CLI's `completed` report (summary, frozen security policies, events), but only for rows
   * that belong to the queue and are still open.
   */
  async saveJobResult(
    analysisId: string,
    input: { result: unknown; gitInfo?: CodeReportGitInfo },
  ) {
    const analysis = await this.repository.findById(analysisId);
    if (!analysis) throw new Error('Analysis not found');
    if (analysis.trigger === 'ci' || !analysis.trigger) {
      throw new Error('Analysis does not belong to a job');
    }
    if (analysis.status !== 'queued' && analysis.status !== 'in_progress') {
      throw new Error('Analysis is not open');
    }
    return this.complete(analysis, input);
  }

  async deleteAnalysis(id: string) {
    const analysis = await this.repository.findById(id);
    if (!analysis) {
      throw new Error('Analysis not found');
    }
    await this.repository.deleteById(id);
    await this.results.deleteMany([id]);
  }

  async deleteAllByService(serviceId: string) {
    const analyses = await this.repository.findByServiceId(serviceId);
    await this.deleteMany(analyses.map((analysis) => analysis.id));
  }

  // manual upload path: paste/drop an already-finished report, skips the in_progress step
  async uploadAnalysis(input: { serviceId: string; tool?: string; result: unknown }) {
    const created = await this.startAnalysis({
      serviceId: input.serviceId,
      tool: input.tool?.trim() || 'manual-upload',
    });
    return this.completeAnalysis(created.id, { result: input.result });
  }

  // single entry point for the CI/CD-facing API: always creates a new analysis event
  // (each call is one report, not a resumable transition of a previous one)
  async reportAnalysis(input: {
    serviceId: string;
    status: 'in_progress' | 'completed' | 'failed';
    tool?: string;
    gitInfo?: CodeReportGitInfo;
    result?: unknown;
    error?: string;
  }) {
    const created = await this.startAnalysis({
      serviceId: input.serviceId,
      tool: input.tool?.trim() || 'api',
      gitInfo: input.gitInfo,
      trigger: 'ci',
    });

    if (input.status === 'completed') {
      return this.completeAnalysis(created.id, { result: input.result, gitInfo: input.gitInfo });
    }

    if (input.status === 'failed') {
      return this.failAnalysis(created.id, {
        error: input.error || 'Unknown error',
        gitInfo: input.gitInfo,
      });
    }

    return created;
  }
}
