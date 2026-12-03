import type { EntityRow } from '@getgitops/gitdb';
import {
  emptyAnalysisSummary,
  type StoredAnalysisSummary,
} from '#lib/code-report/analysis-summary';
import { CodeReportAnalysisDomain, summaryOfRow } from '../../domain/code-report-analysis.domain';

type Analysis = ReturnType<CodeReportAnalysisDomain['toJson']>;
export type AnalysisHistoryEntry = Pick<Analysis, 'id' | 'tool' | 'status' | 'createdAt'> & {
  result: null;
  /** counts of the analysis, from its stored summary: never from the raw result */
  visualizationSummary: StoredAnalysisSummary;
};

export class ServiceAnalysisOverview {
  project(rows: readonly Readonly<EntityRow>[], serviceId: string) {
    const analyses = rows
      .filter((row) => row.serviceId === serviceId)
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
    const latestByTool: Record<string, Analysis | null> = {};
    const history: AnalysisHistoryEntry[] = [];
    let latestAnalysis: Analysis | null = null;

    for (const row of analyses) {
      const tool = String(row.tool).toLowerCase();
      if (latestAnalysis === null || !Object.hasOwn(latestByTool, tool)) {
        // a legacy row (result still inside) keeps it for the latest of each tool, as before
        const analysis = new CodeReportAnalysisDomain(row).toJson({ withLegacyResult: true });
        latestAnalysis ??= analysis;
        if (!Object.hasOwn(latestByTool, tool)) {
          Object.defineProperty(latestByTool, tool, {
            value: analysis,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
      }
      if (row.status !== 'completed') continue;
      history.push({
        id: String(row.id),
        tool: String(row.tool),
        status: 'completed',
        createdAt: new Date(String(row.createdAt)),
        result: null,
        visualizationSummary: summaryOfRow(row) ?? emptyAnalysisSummary(),
      });
    }

    return { latestAnalysis, latestByTool, analysisHistory: history };
  }
}
