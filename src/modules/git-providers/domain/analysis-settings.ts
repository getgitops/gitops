import { minimatch } from 'minimatch';
import type { PushEvent } from './git-events';
import type { GitRepositoryRow } from './git-repository.domain';

/**
 * Analysis settings (docs/adr/0007-repo-discovery.md): organization defaults, per-service
 * overrides and `shouldAnalyze`, the pure decision of whether a push gets analyzed.
 */

/** Tools the workers can run. Services created before may also hold `sbom`, the alias of `syft`. */
export const ANALYSIS_TOOLS = ['trivy', 'syft', 'gitleaks'] as const;
export type AnalysisTool = (typeof ANALYSIS_TOOLS)[number];

export const MAX_BRANCH_PATTERNS = 20;
export const MAX_BRANCH_PATTERN_LENGTH = 100;

/** Organization defaults (`git_provider_settings`). Empty `branches` = each repository's default branch. */
export type OrganizationAnalysisSettings = {
  branches: string[];
  tools: AnalysisTool[];
};

export const DEFAULT_ORGANIZATION_ANALYSIS_SETTINGS: OrganizationAnalysisSettings = {
  branches: [],
  tools: [...ANALYSIS_TOOLS],
};

/** Per-service override stored in `code_report_services.analysisSettings`; null inherits the organization. */
export type ServiceAnalysisSettings = {
  autoAnalyze: boolean;
  /** null inherits the organization's patterns; an empty list means the default branch */
  branches: string[] | null;
};

/** What the service contributes: its own tools (the `tools` column) and its override. */
export type ServiceAnalysisInput = {
  tools: string[];
  analysisSettings: ServiceAnalysisSettings | null;
};

export type EffectiveAnalysisSettings = {
  autoAnalyze: boolean;
  /** empty = the repository's default branch */
  branches: string[];
  tools: AnalysisTool[];
  /** where the branches come from, for the UI */
  branchesSource: 'organization' | 'service';
};

export type AnalysisSettingsField = 'branches' | 'tools';
/** Error codes are `integrations.analysis.errors.<code>` in the UI. */
export type AnalysisSettingsErrorCode =
  | 'branches_too_many'
  | 'branch_empty'
  | 'branch_too_long'
  | 'branch_invalid'
  | 'tools_invalid'
  | 'tools_empty';

export type AnalysisSettingsErrors = Partial<Record<AnalysisSettingsField, AnalysisSettingsErrorCode>>;

export class AnalysisSettingsError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found',
    readonly fields: AnalysisSettingsErrors = {},
  ) {
    super(code);
    this.name = 'AnalysisSettingsError';
  }
}

// no whitespace and none of the characters git forbids in a ref or a glob would give a new meaning
const INVALID_PATTERN_CHARACTERS = /[\s\\?[\]~^:!{}]/;

/** Branch names or globs (`*` stays inside a segment, `**` crosses `/`); trimmed and deduplicated. */
export function validateBranchPatterns(
  input: unknown,
): { value: string[] } | { error: AnalysisSettingsErrorCode } {
  if (!Array.isArray(input)) return { error: 'branch_invalid' };
  const patterns: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string') return { error: 'branch_invalid' };
    const pattern = raw.trim();
    if (!pattern) return { error: 'branch_empty' };
    if (pattern.length > MAX_BRANCH_PATTERN_LENGTH) return { error: 'branch_too_long' };
    if (INVALID_PATTERN_CHARACTERS.test(pattern)) return { error: 'branch_invalid' };
    if (!patterns.includes(pattern)) patterns.push(pattern);
  }
  if (patterns.length > MAX_BRANCH_PATTERNS) return { error: 'branches_too_many' };
  return { value: patterns };
}

const isAnalysisTool = (tool: unknown): tool is AnalysisTool =>
  ANALYSIS_TOOLS.includes(tool as AnalysisTool);

/** At least one supported tool; order follows `ANALYSIS_TOOLS`, duplicates are dropped. */
export function validateAnalysisTools(
  input: unknown,
): { value: AnalysisTool[] } | { error: AnalysisSettingsErrorCode } {
  if (!Array.isArray(input) || !input.every(isAnalysisTool)) return { error: 'tools_invalid' };
  const value = ANALYSIS_TOOLS.filter((tool) => input.includes(tool));
  return value.length === 0 ? { error: 'tools_empty' } : { value };
}

/** Stored tools to supported ones: `sbom` is `syft`, unknown tools (grype…) are not run by workers. */
export function normalizeStoredTools(tools: unknown): AnalysisTool[] {
  if (!Array.isArray(tools)) return [];
  const mapped = tools.map((tool) => (tool === 'sbom' ? 'syft' : tool));
  return ANALYSIS_TOOLS.filter((tool) => mapped.includes(tool));
}

/** Reads the stored organization row defensively (a hand-edited repository must not break pages). */
export function readOrganizationSettings(row: {
  branches?: unknown;
  tools?: unknown;
} | null): OrganizationAnalysisSettings {
  if (!row) return { ...DEFAULT_ORGANIZATION_ANALYSIS_SETTINGS, branches: [], tools: [...ANALYSIS_TOOLS] };
  const branches = validateBranchPatterns(row.branches);
  const tools = normalizeStoredTools(row.tools);
  return {
    branches: 'value' in branches ? branches.value : [],
    tools: tools.length > 0 ? tools : [...ANALYSIS_TOOLS],
  };
}

/**
 * The settings that apply to a service: the service's `tools` rule (they were copied from the
 * organization defaults when the service was created, from then on the service decides; with none
 * left the organization's apply), its override of `autoAnalyze` and its branches, else the organization's.
 */
export function resolveAnalysisSettings(
  organization: OrganizationAnalysisSettings,
  service: ServiceAnalysisInput,
): EffectiveAnalysisSettings {
  const override = service.analysisSettings;
  const ownTools = normalizeStoredTools(service.tools);
  const ownBranches = override?.branches ?? null;
  return {
    autoAnalyze: override ? override.autoAnalyze : true,
    branches: ownBranches ?? organization.branches,
    tools: ownTools.length > 0 ? ownTools : organization.tools,
    branchesSource: ownBranches === null ? 'organization' : 'service',
  };
}

/** Does a branch name match a pattern? `*` does not cross `/`, `**` does; no braces, extglobs or negation. */
export function branchMatches(pattern: string, branch: string): boolean {
  return minimatch(branch, pattern, {
    dot: true,
    nobrace: true,
    noext: true,
    nonegate: true,
    nocomment: true,
  });
}

export type AnalyzeReason =
  | 'ok'
  | 'auto_disabled'
  | 'branch_not_matched'
  | 'archived'
  | 'not_assigned'
  | 'disconnected';

export type AnalyzeDecision = { analyze: boolean; reason: AnalyzeReason };

/**
 * Whether a push is analyzed. `repository` is the catalog row (null = unknown to the catalog, so
 * `not_assigned`); the branch is compared with `push.repository.defaultBranch` (the payload's, which
 * already reflects a renamed default branch) when no patterns apply.
 */
export function shouldAnalyze(
  push: Pick<PushEvent, 'branch' | 'repository'>,
  repository: Pick<GitRepositoryRow, 'status' | 'archived' | 'serviceId'> | null,
  settings: Pick<EffectiveAnalysisSettings, 'autoAnalyze' | 'branches'>,
): AnalyzeDecision {
  if (!repository || repository.status === 'available' || !repository.serviceId) {
    return { analyze: false, reason: 'not_assigned' };
  }
  if (repository.status === 'disconnected') return { analyze: false, reason: 'disconnected' };
  if (repository.archived) return { analyze: false, reason: 'archived' };
  if (!settings.autoAnalyze) return { analyze: false, reason: 'auto_disabled' };

  const matched =
    settings.branches.length === 0
      ? push.branch === push.repository.defaultBranch
      : settings.branches.some((pattern) => branchMatches(pattern, push.branch));
  return matched ? { analyze: true, reason: 'ok' } : { analyze: false, reason: 'branch_not_matched' };
}
