import { Domain } from '#lib/server/domain/domain';
import type { PolicyComplianceReport } from '#lib/code-report/policy-evaluation';

export type CodeReportAnalysisStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

export interface CodeReportGitInfo {
  repositoryUrl?: string | null;
  branch?: string | null;
  commit?: string | null;
  commitMessage?: string | null;
  author?: string | null;
  committer?: string | null;
  version?: string | null;
  scannedAt?: string | null;
  artifactName?: string | null;
  artifactType?: string | null;
}

export class CodeReportAnalysisDomain extends Domain {
  public serviceId: string = '';
  public tool: string = '';
  public status: CodeReportAnalysisStatus = 'in_progress';
  public result: unknown = null;
  public summary?: unknown = null;
  public securityPolicies: PolicyComplianceReport | null = null;
  public error?: string | null = null;
  public gitInfo?: CodeReportGitInfo | null = null;
  /** push | manual | initial_sync (analysis queue) or ci (CLI / Action); null on legacy rows */
  public trigger?: string | null = null;

  constructor(data: any) {
    super(data);
    this.serviceId = data.serviceId;
    this.tool = data.tool;
    this.status = data.status;
    this.result = data.result ?? null;
    this.summary = data.summary ?? null;
    this.securityPolicies = data.securityPolicies ?? null;
    this.error = data.error ?? null;
    this.gitInfo = data.gitInfo ?? null;
    this.trigger = data.trigger ?? null;
  }

  toJson() {
    return {
      id: this.id,
      serviceId: this.serviceId,
      tool: this.tool,
      status: this.status,
      result: this.result,
      summary: this.summary,
      securityPolicies: this.securityPolicies,
      error: this.error,
      gitInfo: this.gitInfo,
      trigger: this.trigger,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}
