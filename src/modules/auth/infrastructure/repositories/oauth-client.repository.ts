import { Repository } from './repository';
import { OAuthClientEntity } from '#lib/database/schemas';
import type { OAuthClient } from '../../domain/oauth.domain';

type OAuthClientRow = {
  id: string;
  clientId: string;
  clientName: string;
  redirectUris: unknown;
  createdAt: string;
  lastUsedAt: string | null;
};

export class OAuthClientRepository extends Repository {
  async findByClientId(clientId: string): Promise<OAuthClient | null> {
    const result = await this.db.select().from(OAuthClientEntity).where({ clientId }).limit(1);
    const row = result.rows[0] as OAuthClientRow | undefined;
    return row ? this.toJSON(row) : null;
  }

  async create(input: {
    id: string;
    clientId: string;
    clientName: string;
    redirectUris: string[];
  }): Promise<OAuthClient> {
    const createdAt = new Date().toISOString();
    await this.db.insert(OAuthClientEntity).values({ ...input, createdAt, lastUsedAt: null });
    return { ...input, createdAt, lastUsedAt: null };
  }

  async touchLastUsed(id: string): Promise<void> {
    await this.db
      .update(OAuthClientEntity)
      .set({ lastUsedAt: new Date().toISOString() })
      .where({ id });
  }

  protected override toJSON(row: OAuthClientRow): OAuthClient {
    return {
      id: row.id,
      clientId: row.clientId,
      clientName: row.clientName,
      redirectUris: Array.isArray(row.redirectUris) ? (row.redirectUris as string[]) : [],
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt ?? null,
    };
  }
}
