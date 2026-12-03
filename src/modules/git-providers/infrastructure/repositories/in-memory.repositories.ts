import { GitConnectionDomain, type GitConnectionRow } from '../../domain/git-connection.domain';
import type { GitProviderId } from '../../domain/git-provider';
import type { GitRepositoryRow } from '../../domain/git-repository.domain';
import type {
  GitRepositoryChanges,
  GitRepositoryRepositoryPort,
} from './git-repository.repository';
import type {
  GitProviderSettingsRepositoryPort,
  GitProviderSettingsRow,
} from './git-provider-settings.repository';
import type {
  GitConnectionChanges,
  GitConnectionRepositoryPort,
} from './git-connection.repository';

/** In-memory fake for unit tests; it stores copies so callers can't mutate the stored rows. */
export class InMemoryGitConnectionRepository implements GitConnectionRepositoryPort {
  rows: GitConnectionRow[] = [];

  async findById(id: string) {
    const row = this.rows.find((candidate) => candidate.id === id);
    return row ? new GitConnectionDomain(structuredClone(row)) : null;
  }

  async findByExternalId(provider: GitProviderId, externalId: string) {
    const row = this.rows.find(
      (candidate) => candidate.provider === provider && candidate.externalId === externalId,
    );
    return row ? new GitConnectionDomain(structuredClone(row)) : null;
  }

  async listByOrganization(organizationId: string) {
    return this.rows
      .filter((row) => row.organizationId === organizationId)
      .map((row) => new GitConnectionDomain(structuredClone(row)));
  }

  async create(row: GitConnectionRow) {
    this.rows.push(structuredClone(row));
  }

  async update(id: string, changes: GitConnectionChanges) {
    this.rows = this.rows.map((row) =>
      row.id === id
        ? { ...row, ...structuredClone(changes), updatedAt: new Date().toISOString() }
        : row,
    );
  }
}

/** In-memory fake of the repository catalog for unit tests; it stores copies. */
export class InMemoryGitRepositoryRepository implements GitRepositoryRepositoryPort {
  rows: GitRepositoryRow[] = [];
  /** number of `update` / `create` calls, to assert that only changed rows are written */
  writes = 0;

  async findById(id: string) {
    const row = this.rows.find((candidate) => candidate.id === id);
    return row ? structuredClone(row) : null;
  }

  async findByExternalId(connectionId: string, externalId: string) {
    const row = this.rows.find(
      (candidate) => candidate.connectionId === connectionId && candidate.externalId === externalId,
    );
    return row ? structuredClone(row) : null;
  }

  async findByServiceId(serviceId: string) {
    const row = this.rows.find((candidate) => candidate.serviceId === serviceId);
    return row ? structuredClone(row) : null;
  }

  async listByConnection(connectionId: string) {
    return this.rows
      .filter((row) => row.connectionId === connectionId)
      .map((row) => structuredClone(row));
  }

  async listByProjectId(projectId: string) {
    return this.rows.filter((row) => row.projectId === projectId).map((row) => structuredClone(row));
  }

  async listByOrganization(organizationId: string) {
    return this.rows
      .filter((row) => row.organizationId === organizationId)
      .map((row) => structuredClone(row));
  }

  async create(row: GitRepositoryRow) {
    this.writes += 1;
    this.rows.push(structuredClone(row));
  }

  async createMany(rows: GitRepositoryRow[]) {
    if (rows.length === 0) return;
    this.writes += 1;
    this.rows.push(...rows.map((row) => structuredClone(row)));
  }

  async update(id: string, changes: GitRepositoryChanges) {
    this.writes += 1;
    this.rows = this.rows.map((row) =>
      row.id === id
        ? { ...row, ...structuredClone(changes), updatedAt: new Date().toISOString() }
        : row,
    );
  }
}

/** In-memory fake of the organization analysis defaults for unit tests; it stores copies. */
export class InMemoryGitProviderSettingsRepository implements GitProviderSettingsRepositoryPort {
  rows: GitProviderSettingsRow[] = [];

  async findByOrganization(organizationId: string) {
    const row = this.rows.find((candidate) => candidate.organizationId === organizationId);
    return row ? structuredClone(row) : null;
  }

  async create(row: GitProviderSettingsRow) {
    this.rows.push(structuredClone(row));
  }

  async update(id: string, changes: { branches: string[]; tools: string[] }) {
    this.rows = this.rows.map((row) =>
      row.id === id
        ? { ...row, ...structuredClone(changes), updatedAt: new Date().toISOString() }
        : row,
    );
  }
}
