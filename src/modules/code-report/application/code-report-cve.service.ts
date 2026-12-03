import { extractInventoryPackages, type InventoryPackage } from '#lib/code-report/package-inventory';
import { collectCveOccurrences, type CompletedAnalysis, type CveOccurrence } from '#lib/code-report/cve-aggregation';
import type { CodeReportService } from './code-report.service';
import type { AnalysisJson, CodeReportAnalysisService } from './code-report-analysis.service';

export type OrganizationCveOccurrence = CveOccurrence & {
  projectId: string;
  projectSlug: string;
  projectName: string;
};

export type ServicePackageInventory = {
  serviceId: string;
  serviceSlug: string;
  serviceName: string;
  projectId: string;
  packages: InventoryPackage[];
};

// the tools whose latest completed analysis tells which packages a service uses
const INVENTORY_TOOLS = ['trivy', 'sbom', 'syft'];

export class CodeReportCveService {
  constructor(
    private readonly codeReportService: CodeReportService,
    private readonly codeReportAnalysisService: CodeReportAnalysisService,
  ) {}

  // only trivy analyses carry CVE-style vulnerability findings today. This is one of the few
  // readers of the raw results: it asks the result store for the latest trivy result of each
  // service, one read for all of them
  async getProjectCveOccurrences(projectId: string): Promise<Map<string, CveOccurrence[]>> {
    const services = await this.codeReportService.listByProject(projectId);
    const latest = await this.codeReportAnalysisService.getLatestWithResults(
      services.map((service) => service.id),
      ['trivy'],
    );
    return collectCveOccurrences(services, completedTrivy(services, latest));
  }

  async getOrganizationCveOccurrences(
    projects: { id: string; slug: string; name: string }[],
  ): Promise<Map<string, OrganizationCveOccurrence[]>> {
    const occurrencesByCve = new Map<string, OrganizationCveOccurrence[]>();

    // the services of all the projects first: the results of the whole organization are read in
    // one call to the store, not once per project
    const servicesByProject = await Promise.all(
      projects.map(async (project) => ({
        project,
        services: await this.codeReportService.listByProject(project.id),
      })),
    );
    const latest = await this.codeReportAnalysisService.getLatestWithResults(
      servicesByProject.flatMap(({ services }) => services.map((service) => service.id)),
      ['trivy'],
    );

    for (const { project, services } of servicesByProject) {
      const projectOccurrences = collectCveOccurrences(services, completedTrivy(services, latest));

      for (const [cveId, occurrences] of projectOccurrences.entries()) {
        const merged = occurrencesByCve.get(cveId) ?? [];
        merged.push(
          ...occurrences.map((occurrence) => ({
            ...occurrence,
            projectId: project.id,
            projectSlug: project.slug,
            projectName: project.name,
          })),
        );
        occurrencesByCve.set(cveId, merged);
      }
    }

    return occurrencesByCve;
  }

  /**
   * The distinct packages of each service of the projects, from the latest completed Trivy, SBOM
   * and syft analyses (their union). Reads the raw results of those analyses from the result store.
   */
  async getOrganizationPackages(
    projects: { id: string }[],
  ): Promise<ServicePackageInventory[]> {
    const servicesByProject = await Promise.all(
      projects.map(async (project) => ({
        project,
        services: await this.codeReportService.listByProject(project.id),
      })),
    );
    const latest = await this.codeReportAnalysisService.getLatestWithResults(
      servicesByProject.flatMap(({ services }) => services.map((service) => service.id)),
      INVENTORY_TOOLS,
    );

    const inventory: ServicePackageInventory[] = [];
    for (const { project, services } of servicesByProject) {
      for (const service of services) {
        const packages = new Map<string, InventoryPackage>();
        for (const tool of INVENTORY_TOOLS) {
          const analysis = latest.get(service.id)?.[tool];
          if (analysis?.status !== 'completed') continue;
          for (const pkg of extractInventoryPackages(analysis.result))
            packages.set(`${pkg.ecosystem}|${pkg.name}`, pkg);
        }
        inventory.push({
          serviceId: service.id,
          serviceSlug: service.slug,
          serviceName: service.name,
          projectId: project.id,
          packages: [...packages.values()],
        });
      }
    }
    return inventory;
  }
}

function completedTrivy(
  services: { id: string }[],
  latest: Map<string, Record<string, AnalysisJson | null>>,
): Map<string, CompletedAnalysis> {
  return new Map(
    services.map((service) => {
      const analysis = latest.get(service.id)?.trivy;
      const completed: CompletedAnalysis =
        analysis?.status === 'completed'
          ? {
              result: analysis.result,
              createdAt:
                analysis.createdAt instanceof Date
                  ? analysis.createdAt.toISOString()
                  : String(analysis.createdAt),
            }
          : null;
      return [service.id, completed] as const;
    }),
  );
}
