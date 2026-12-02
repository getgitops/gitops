import { GitConnectionDomain, type GitConnectionRow } from '../../domain/git-connection.domain';
import type { GitProviderId } from '../../domain/git-provider';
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
