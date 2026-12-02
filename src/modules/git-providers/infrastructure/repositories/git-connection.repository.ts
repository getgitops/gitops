import { GitConnectionEntity } from '#lib/database/schemas';
import { Repository } from '#lib/server/infra/repository';
import { GitConnectionDomain, type GitConnectionRow } from '../../domain/git-connection.domain';
import type { GitProviderId } from '../../domain/git-provider';

export type GitConnectionChanges = Partial<
  Omit<GitConnectionRow, 'id' | 'organizationId' | 'provider' | 'externalId' | 'createdAt'>
>;

/** Persistence port; `InMemoryGitConnectionRepository` implements it in tests. */
export interface GitConnectionRepositoryPort {
  findById(id: string): Promise<GitConnectionDomain | null>;
  /** The connection of a provider installation, whichever organization owns it. */
  findByExternalId(
    provider: GitProviderId,
    externalId: string,
  ): Promise<GitConnectionDomain | null>;
  listByOrganization(organizationId: string): Promise<GitConnectionDomain[]>;
  create(row: GitConnectionRow): Promise<void>;
  update(id: string, changes: GitConnectionChanges): Promise<void>;
}

export class GitConnectionRepository extends Repository implements GitConnectionRepositoryPort {
  async findById(id: string) {
    const result = await this.db.select().from(GitConnectionEntity).where({ id }).limit(1);
    const row = result.rows[0];
    return row ? new GitConnectionDomain(row) : null;
  }

  async findByExternalId(provider: GitProviderId, externalId: string) {
    const result = await this.db
      .select()
      .from(GitConnectionEntity)
      .where({ provider, externalId })
      .limit(1);
    const row = result.rows[0];
    return row ? new GitConnectionDomain(row) : null;
  }

  async listByOrganization(organizationId: string) {
    const result = await this.db
      .select()
      .from(GitConnectionEntity)
      .where({ organizationId })
      .orderBy('createdAt', 'asc');
    return result.rows.map((row: any) => new GitConnectionDomain(row));
  }

  async create(row: GitConnectionRow) {
    await this.db.insert(GitConnectionEntity).values({ ...row });
  }

  async update(id: string, changes: GitConnectionChanges) {
    await this.db
      .update(GitConnectionEntity)
      .set({ ...changes, updatedAt: new Date().toISOString() })
      .where({ id });
  }
}
