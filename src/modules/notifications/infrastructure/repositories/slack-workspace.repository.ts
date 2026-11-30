import { SlackWorkspaceEntity } from '#lib/database/schemas';
import { Repository } from '#lib/server/infra/repository';
import {
  DEFAULT_CHANNEL_LOCALE,
  isChannelLocale,
} from '#lib/server/infra/notifications/chat-types';
import type { SlackWorkspace } from '../../domain/slack-workspace.domain';

export interface SlackWorkspaceRepositoryPort {
  /** Every organization the Slack workspace is installed in, oldest install first. */
  listByTeamId(teamId: string): Promise<SlackWorkspace[]>;
  listByOrganization(organizationId: string): Promise<SlackWorkspace[]>;
  insert(workspace: SlackWorkspace): Promise<void>;
  update(
    id: string,
    changes: Partial<
      Pick<SlackWorkspace, 'teamName' | 'botToken' | 'locale' | 'installedByUserId'>
    >,
  ): Promise<void>;
  delete(id: string): Promise<void>;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? '');
}

function toWorkspace(row: Record<string, any>): SlackWorkspace {
  return {
    id: row.id,
    teamId: row.teamId,
    teamName: row.teamName,
    organizationId: row.organizationId,
    botToken: row.botToken,
    locale: isChannelLocale(row.locale) ? row.locale : DEFAULT_CHANNEL_LOCALE,
    installedByUserId: row.installedByUserId,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function byCreation(rows: SlackWorkspace[]): SlackWorkspace[] {
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export class SlackWorkspaceRepository extends Repository implements SlackWorkspaceRepositoryPort {
  async listByTeamId(teamId: string) {
    const result = await this.db.select().from(SlackWorkspaceEntity).where({ teamId });
    return byCreation(result.rows.map(toWorkspace));
  }

  async listByOrganization(organizationId: string) {
    const result = await this.db.select().from(SlackWorkspaceEntity).where({ organizationId });
    return result.rows.map(toWorkspace);
  }

  async insert(workspace: SlackWorkspace) {
    await this.db.insert(SlackWorkspaceEntity).values({ ...workspace });
  }

  async update(id: string, changes: Parameters<SlackWorkspaceRepositoryPort['update']>[1]) {
    await this.db
      .update(SlackWorkspaceEntity)
      .set({ ...changes, updatedAt: new Date().toISOString() })
      .where({ id });
  }

  async delete(id: string) {
    await this.db.delete(SlackWorkspaceEntity).where({ id });
  }
}

/** In-memory fake for unit tests. */
export class InMemorySlackWorkspaceRepository implements SlackWorkspaceRepositoryPort {
  rows = new Map<string, SlackWorkspace>();

  async listByTeamId(teamId: string) {
    return byCreation(
      [...this.rows.values()]
        .filter((item) => item.teamId === teamId)
        .map((item) => structuredClone(item)),
    );
  }

  async listByOrganization(organizationId: string) {
    return [...this.rows.values()]
      .filter((item) => item.organizationId === organizationId)
      .map((item) => structuredClone(item));
  }

  async insert(workspace: SlackWorkspace) {
    this.rows.set(workspace.id, structuredClone(workspace));
  }

  async update(id: string, changes: Parameters<SlackWorkspaceRepositoryPort['update']>[1]) {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, ...changes, updatedAt: new Date().toISOString() });
  }

  async delete(id: string) {
    this.rows.delete(id);
  }
}
