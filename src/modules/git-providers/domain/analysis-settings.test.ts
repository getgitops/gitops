import { describe, expect, it } from 'vitest';
import {
  branchMatches,
  resolveAnalysisSettings,
  shouldAnalyze,
  validateAnalysisTools,
  validateBranchPatterns,
  type OrganizationAnalysisSettings,
} from './analysis-settings';

const push = (branch: string, defaultBranch = 'main') => ({
  branch,
  repository: { externalId: '1', fullName: 'acme/api', defaultBranch },
});
const assigned = { status: 'assigned', archived: false, serviceId: 'svc-1' } as const;
const on = { autoAnalyze: true, branches: [] as string[] };

describe('branchMatches', () => {
  it('matches exact names', () => {
    expect(branchMatches('main', 'main')).toBe(true);
    expect(branchMatches('main', 'main2')).toBe(false);
    expect(branchMatches('main', 'feature/main')).toBe(false);
  });

  it('`*` stays inside one segment', () => {
    expect(branchMatches('release/*', 'release/1.0')).toBe(true);
    expect(branchMatches('release/*', 'release/a/b')).toBe(false);
    expect(branchMatches('release/*', 'release')).toBe(false);
    expect(branchMatches('*', 'main')).toBe(true);
    expect(branchMatches('*', 'feat/x')).toBe(false);
    expect(branchMatches('v*', 'v1.2.3')).toBe(true);
  });

  it('`**` crosses `/`', () => {
    expect(branchMatches('**', 'feat/x/y')).toBe(true);
    expect(branchMatches('release/**', 'release/a/b')).toBe(true);
    expect(branchMatches('release/**', 'release/1.0')).toBe(true);
    expect(branchMatches('feat/**/done', 'feat/a/b/done')).toBe(true);
    expect(branchMatches('release/**', 'hotfix/a')).toBe(false);
  });

  it('is case sensitive and treats dots literally', () => {
    expect(branchMatches('Main', 'main')).toBe(false);
    expect(branchMatches('release/1.0', 'release/1x0')).toBe(false);
    expect(branchMatches('*', '.hidden')).toBe(true);
  });
});

describe('shouldAnalyze', () => {
  it('analyzes the default branch when there are no patterns', () => {
    expect(shouldAnalyze(push('main'), assigned, on)).toEqual({ analyze: true, reason: 'ok' });
    expect(shouldAnalyze(push('develop'), assigned, on)).toEqual({
      analyze: false,
      reason: 'branch_not_matched',
    });
  });

  it('follows a renamed default branch through the payload', () => {
    expect(shouldAnalyze(push('trunk', 'trunk'), assigned, on).analyze).toBe(true);
    expect(shouldAnalyze(push('main', 'trunk'), assigned, on).analyze).toBe(false);
  });

  it('uses the patterns instead of the default branch when there are some', () => {
    const settings = { autoAnalyze: true, branches: ['release/*', 'main'] };
    expect(shouldAnalyze(push('release/1.0'), assigned, settings).analyze).toBe(true);
    expect(shouldAnalyze(push('release/a/b'), assigned, settings).reason).toBe('branch_not_matched');
    expect(shouldAnalyze(push('main'), assigned, settings).analyze).toBe(true);
    // the default branch is not implied once patterns exist
    expect(shouldAnalyze(push('trunk', 'trunk'), assigned, { ...settings, branches: ['release/*'] }).analyze).toBe(false);
    expect(shouldAnalyze(push('x/y'), assigned, { autoAnalyze: true, branches: ['**'] }).analyze).toBe(true);
  });

  it('does not analyze with auto analysis off', () => {
    expect(shouldAnalyze(push('main'), assigned, { ...on, autoAnalyze: false })).toEqual({
      analyze: false,
      reason: 'auto_disabled',
    });
  });

  it('does not analyze archived, unassigned or disconnected repositories', () => {
    expect(shouldAnalyze(push('main'), { ...assigned, archived: true }, on).reason).toBe('archived');
    expect(shouldAnalyze(push('main'), { ...assigned, status: 'available', serviceId: null }, on).reason).toBe('not_assigned');
    expect(shouldAnalyze(push('main'), null, on).reason).toBe('not_assigned');
    expect(shouldAnalyze(push('main'), { ...assigned, serviceId: null }, on).reason).toBe('not_assigned');
    expect(shouldAnalyze(push('main'), { ...assigned, status: 'disconnected' }, on).reason).toBe('disconnected');
  });

  it('reports the repository state before the settings', () => {
    expect(
      shouldAnalyze(push('x'), { ...assigned, archived: true }, { autoAnalyze: false, branches: ['y'] }).reason,
    ).toBe('archived');
  });
});

describe('resolveAnalysisSettings', () => {
  const organization: OrganizationAnalysisSettings = { branches: ['main', 'release/*'], tools: ['trivy', 'syft'] };

  it('inherits the organization branches and auto analysis without an override', () => {
    expect(resolveAnalysisSettings(organization, { tools: ['trivy'], analysisSettings: null })).toEqual({
      autoAnalyze: true,
      branches: ['main', 'release/*'],
      tools: ['trivy'],
      branchesSource: 'organization',
    });
  });

  it('lets the service override branches and auto analysis', () => {
    const effective = resolveAnalysisSettings(organization, {
      tools: ['trivy', 'sbom', 'grype'],
      analysisSettings: { autoAnalyze: false, branches: [] },
    });
    expect(effective).toEqual({
      autoAnalyze: false,
      branches: [],
      tools: ['trivy', 'syft'],
      branchesSource: 'service',
    });
  });

  it('falls back to the organization tools when the service has none supported', () => {
    expect(resolveAnalysisSettings(organization, { tools: ['grype'], analysisSettings: null }).tools).toEqual(['trivy', 'syft']);
    expect(resolveAnalysisSettings(organization, { tools: [], analysisSettings: null }).tools).toEqual(['trivy', 'syft']);
  });
});

describe('validation', () => {
  it('accepts, trims and deduplicates patterns', () => {
    expect(validateBranchPatterns([' main ', 'release/*', 'main'])).toEqual({ value: ['main', 'release/*'] });
    expect(validateBranchPatterns([])).toEqual({ value: [] });
  });

  it('rejects bad patterns', () => {
    expect(validateBranchPatterns(['a b'])).toEqual({ error: 'branch_invalid' });
    expect(validateBranchPatterns(['a{b,c}'])).toEqual({ error: 'branch_invalid' });
    expect(validateBranchPatterns(['!main'])).toEqual({ error: 'branch_invalid' });
    expect(validateBranchPatterns([''])).toEqual({ error: 'branch_empty' });
    expect(validateBranchPatterns(['a'.repeat(101)])).toEqual({ error: 'branch_too_long' });
    expect(validateBranchPatterns(['a'.repeat(100)])).toEqual({ value: ['a'.repeat(100)] });
    const many = Array.from({ length: 21 }, (_, index) => `b${index}`);
    expect(validateBranchPatterns(many)).toEqual({ error: 'branches_too_many' });
    expect(validateBranchPatterns(many.slice(0, 20))).toEqual({ value: many.slice(0, 20) });
    expect(validateBranchPatterns('main')).toEqual({ error: 'branch_invalid' });
  });

  it('validates tools', () => {
    expect(validateAnalysisTools(['gitleaks', 'trivy', 'trivy'])).toEqual({ value: ['trivy', 'gitleaks'] });
    expect(validateAnalysisTools([])).toEqual({ error: 'tools_empty' });
    expect(validateAnalysisTools(['trivy', 'grype'])).toEqual({ error: 'tools_invalid' });
    expect(validateAnalysisTools('trivy')).toEqual({ error: 'tools_invalid' });
  });
});
