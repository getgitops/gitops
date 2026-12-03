import { GitRepositoryEntity } from '#lib/database/schemas';
import { Repository } from '#lib/server/infra/repository';
import { toGitRepositoryRow, type GitRepositoryRow } from '../../domain/git-repository.domain';

export type GitRepositoryChanges = Partial<
  Omit<GitRepositoryRow, 'id' | 'organizationId' | 'connectionId' | 'provider' | 'createdAt'>
>;

/** Persistence port; `InMemoryGitRepositoryRepository` implements it in tests. */
export interface GitRepositoryRepositoryPort {
  findById(id: string): Promise<GitRepositoryRow | null>;
  /** by the provider's id inside one connection (webhooks only know that) */
  findByExternalId(connectionId: string, externalId: string): Promise<GitRepositoryRow | null>;
  findByServiceId(serviceId: string): Promise<GitRepositoryRow | null>;
  listByConnection(connectionId: string): Promise<GitRepositoryRow[]>;
  listByProjectId(projectId: string): Promise<GitRepositoryRow[]>;
  listByOrganization(organizationId: string): Promise<GitRepositoryRow[]>;
  create(row: GitRepositoryRow): Promise<void>;
  /** all the rows in ONE GitDB write (a first sync lists dozens of repositories) */
  createMany(rows: GitRepositoryRow[]): Promise<void>;
  update(id: string, changes: GitRepositoryChanges): Promise<void>;
}

export class GitRepositoryRepository extends Repository implements GitRepositoryRepositoryPort {
  async findById(id: string) {
    const result = await this.db.select().from(GitRepositoryEntity).where({ id }).limit(1);
    const row = result.rows[0];
    return row ? toGitRepositoryRow(row) : null;
  }

  async findByExternalId(connectionId: string, externalId: string) {
    const result = await this.db
      .select()
      .from(GitRepositoryEntity)
      .where({ connectionId, externalId })
      .limit(1);
    const row = result.rows[0];
    return row ? toGitRepositoryRow(row) : null;
  }

  async findByServiceId(serviceId: string) {
    const result = await this.db
      .select()
      .from(GitRepositoryEntity)
      .where({ serviceId })
      .limit(1);
    const row = result.rows[0];
    return row ? toGitRepositoryRow(row) : null;
  }

  async listByConnection(connectionId: string) {
    const result = await this.db.select().from(GitRepositoryEntity).where({ connectionId });
    return result.rows.map((row: any) => toGitRepositoryRow(row));
  }

  async listByProjectId(projectId: string) {
    const result = await this.db.select().from(GitRepositoryEntity).where({ projectId });
    return result.rows.map((row: any) => toGitRepositoryRow(row));
  }

  async listByOrganization(organizationId: string) {
    const result = await this.db
      .select()
      .from(GitRepositoryEntity)
      .where({ organizationId })
      .orderBy('fullName', 'asc');
    return result.rows.map((row: any) => toGitRepositoryRow(row));
  }

  async create(row: GitRepositoryRow) {
    await this.db.insert(GitRepositoryEntity).values({ ...row });
  }

  async createMany(rows: GitRepositoryRow[]) {
    if (rows.length === 0) return;
    await this.db.insert(GitRepositoryEntity).values(rows.map((row) => ({ ...row })));
  }

  async update(id: string, changes: GitRepositoryChanges) {
    await this.db
      .update(GitRepositoryEntity)
      .set({ ...changes, updatedAt: new Date().toISOString() })
      .where({ id });
  }
}
