import { describe, expect, it } from 'vitest';
import { buildProjectPrompts, slugPath, type ProjectPromptContext } from './prompts';

// traductor de prueba: devuelve la clave y los valores para comprobar slugs y orden
const t = (id: string, options?: { values?: Record<string, unknown> }) =>
  `${id} ${JSON.stringify(options?.values ?? {})}`;

const base: ProjectPromptContext = {
  organizationSlug: 'acme',
  projectSlug: 'web',
  codeReport: true,
  monitoring: true,
  serviceSlug: 'api',
  hasMonitors: true,
  canCreateMonitor: true,
};

describe('slugPath', () => {
  it('joins the present parts with slashes', () => {
    expect(slugPath('acme', 'web', 'api')).toBe('acme/web/api');
    expect(slugPath('acme', 'web', null)).toBe('acme/web');
  });
});

describe('buildProjectPrompts', () => {
  it('uses real slugs and mixes modules, capped at three', () => {
    const prompts = buildProjectPrompts(base, t);
    expect(prompts.map((p) => p.id)).toEqual([
      'projectVulnerabilities',
      'projectMonitors',
      'serviceFix',
    ]);
    expect(prompts[0].text).toContain('"project":"acme/web"');
    expect(prompts[2].text).toContain('"service":"acme/web/api"');
  });

  it('skips modules that are inactive or not readable', () => {
    const prompts = buildProjectPrompts({ ...base, codeReport: false }, t);
    expect(prompts.map((p) => p.id)).toEqual(['projectMonitors']);
    expect(buildProjectPrompts({ ...base, codeReport: false, monitoring: false }, t)).toEqual([]);
  });

  it('has no service prompts without a service', () => {
    const prompts = buildProjectPrompts({ ...base, serviceSlug: null }, t);
    expect(prompts.map((p) => p.id)).toEqual(['projectVulnerabilities', 'projectMonitors']);
  });

  it('suggests creating a monitor only when there are none and the user can create them', () => {
    const empty = { ...base, hasMonitors: false };
    expect(buildProjectPrompts(empty, t).map((p) => p.id)).toContain('createMonitor');
    expect(
      buildProjectPrompts({ ...empty, canCreateMonitor: false }, t).map((p) => p.id),
    ).not.toContain('createMonitor');
  });
});
