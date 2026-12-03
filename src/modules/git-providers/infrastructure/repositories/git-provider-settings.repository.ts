import { GitProviderSettingsEntity } from '#lib/database/schemas';
import { Repository } from '#lib/server/infra/repository';

export type GitProviderSettingsRow = {
  id: string;
  organizationId: string;
  branches: string[];
  tools: string[];
  createdAt: string;
  updatedAt: string;
};

/** Persistence port; `InMemoryGitProviderSettingsRepository` implements it in tests. */
export interface GitProviderSettingsRepositoryPort {
  findByOrganization(organizationId: string): Promise<GitProviderSettingsRow | null>;
  create(row: GitProviderSettingsRow): Promise<void>;
  update(id: string, changes: { branches: string[]; tools: string[] }): Promise<void>;
}

export class GitProviderSettingsRepository
  extends Repository
  implements GitProviderSettingsRepositoryPort
{
  async findByOrganization(organizationId: string) {
    const result = await this.db
      .select()
      .from(GitProviderSettingsEntity)
      .where({ organizationId })
      .limit(1);
    return (result.rows[0] as GitProviderSettingsRow | undefined) ?? null;
  }

  async create(row: GitProviderSettingsRow) {
    await this.db.insert(GitProviderSettingsEntity).values({ ...row });
  }

  async update(id: string, changes: { branches: string[]; tools: string[] }) {
    await this.db
      .update(GitProviderSettingsEntity)
      .set({ ...changes, updatedAt: new Date().toISOString() })
      .where({ id });
  }
}
