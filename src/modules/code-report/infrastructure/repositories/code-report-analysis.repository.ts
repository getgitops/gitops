import { Repository } from '#lib/server/infra/repository';
import {
  CodeReportAnalysisDomain,
  type CodeReportAnalysisStatus,
  type CodeReportGitInfo,
} from '../../domain/code-report-analysis.domain';
import { CodeReportAnalysisEntity } from '#lib/database/schemas';
import type { StoredAnalysisSummary } from '#lib/code-report/analysis-summary';
import { ServiceAnalysisOverview } from './service-analysis-overview';

// a GitDB row predicate (`where` takes `{ kind, test, debug }`, not a bare function)
const predicate = (debug: string, test: (row: Record<string, unknown>) => boolean) => ({
  kind: 'predicate' as const,
  test,
  debug,
});
const idIn = (ids: string[]) => {
  const wanted = new Set(ids);
  return predicate('id in ids', (row) => wanted.has(String(row.id)));
};

const OPEN_STATUSES: readonly string[] = ['queued', 'in_progress'];

type AnalysisChanges = {
  status?: CodeReportAnalysisStatus;
  summary?: StoredAnalysisSummary;
  securityPolicies?: unknown;
  error?: string | null;
  gitInfo?: CodeReportGitInfo;
  trigger?: string;
};

export class CodeReportAnalysisRepository extends Repository {
  private readonly overview = new ServiceAnalysisOverview();

  findServiceOverview(serviceId: string) {
    return this.db.projectRows(CodeReportAnalysisEntity, (rows) =>
      this.overview.project(rows, serviceId),
    );
  }

  /** The newest analyses of a service without their results (grouped into runs by the caller). */
  findRunRows(serviceId: string, limit: number) {
    return this.db.projectRows(CodeReportAnalysisEntity, (rows) =>
      rows
        .filter((row) => row.serviceId === serviceId)
        .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
        .slice(0, limit)
        .map((row) => ({
          id: String(row.id),
          tool: String(row.tool),
          status: String(row.status),
          error: (row.error as string | null | undefined) ?? null,
          trigger: (row.trigger as string | null | undefined) ?? null,
          gitInfo: (row.gitInfo as { branch?: string | null; commit?: string | null } | null) ?? null,
          createdAt: String(row.createdAt),
        })),
    );
  }

  async findByServiceId(serviceId: string): Promise<CodeReportAnalysisDomain[]> {
    const result = await this.db
      .select()
      .from(CodeReportAnalysisEntity)
      .where({ serviceId })
      .orderBy('createdAt', 'desc');
    return result.rows.map((row: any) => new CodeReportAnalysisDomain(row));
  }

  async findById(id: string): Promise<CodeReportAnalysisDomain | null> {
    const result = await this.db.select().from(CodeReportAnalysisEntity).where({ id }).limit(1);
    const row = result.rows[0];
    return row ? new CodeReportAnalysisDomain(row) : null;
  }

  async findLatestByServiceIdAndTool(
    serviceId: string,
    tool: string,
  ): Promise<CodeReportAnalysisDomain | null> {
    const result = await this.db
      .select()
      .from(CodeReportAnalysisEntity)
      .where({ serviceId, tool })
      .orderBy('createdAt', 'desc')
      .limit(1);
    const row = result.rows[0];
    return row ? new CodeReportAnalysisDomain(row) : null;
  }

  async create(input: {
    id: string;
    serviceId: string;
    tool: string;
    status: CodeReportAnalysisStatus;
    gitInfo?: CodeReportGitInfo;
    trigger?: string;
  }): Promise<void> {
    await this.createMany([input]);
  }

  /** One GitDB commit for the whole batch. */
  async createMany(
    inputs: {
      id: string;
      serviceId: string;
      tool: string;
      status: CodeReportAnalysisStatus;
      gitInfo?: CodeReportGitInfo;
      trigger?: string;
    }[],
  ): Promise<void> {
    if (inputs.length === 0) return;
    const now = new Date().toISOString();
    await this.db.insert(CodeReportAnalysisEntity).values(
      inputs.map((input) => ({
        id: input.id,
        serviceId: input.serviceId,
        tool: input.tool,
        status: input.status,
        gitInfo: input.gitInfo,
        trigger: input.trigger,
        createdAt: now,
        updatedAt: now,
      })),
    );
  }

  /** The same changes on several rows, in one GitDB commit. */
  async updateMany(ids: string[], changes: AnalysisChanges): Promise<void> {
    if (ids.length === 0) return;
    await this.db
      .update(CodeReportAnalysisEntity)
      .set({ ...changes, updatedAt: new Date().toISOString() })
      .where(idIn(ids));
  }

  async deleteMany(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.delete(CodeReportAnalysisEntity).where(idIn(ids));
  }

  /** Rows still `queued` / `in_progress` among `ids`. */
  async findUnfinished(ids: string[]): Promise<CodeReportAnalysisDomain[]> {
    if (ids.length === 0) return [];
    const result = await this.db
      .select()
      .from(CodeReportAnalysisEntity)
      .where(idIn(ids));
    return result.rows
      .map((row: any) => new CodeReportAnalysisDomain(row))
      .filter((analysis: CodeReportAnalysisDomain) => OPEN_STATUSES.includes(analysis.status));
  }

  /** Open (`queued` / `in_progress`) rows started by any of `triggers`. */
  async findOpenByTriggers(triggers: readonly string[]): Promise<CodeReportAnalysisDomain[]> {
    const result = await this.db
      .select()
      .from(CodeReportAnalysisEntity)
      .where(
        predicate(
          'open rows of the queue',
          (row) =>
            OPEN_STATUSES.includes(String(row.status)) && triggers.includes(String(row.trigger ?? '')),
        ),
      );
    return result.rows.map((row: any) => new CodeReportAnalysisDomain(row));
  }

  async update(
    id: string,
    changes: AnalysisChanges,
  ): Promise<void> {
    await this.db
      .update(CodeReportAnalysisEntity)
      .set({ ...changes, updatedAt: new Date().toISOString() })
      .where({ id });
  }

  async deleteById(id: string): Promise<void> {
    await this.db.delete(CodeReportAnalysisEntity).where({ id });
  }
}
