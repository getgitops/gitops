/** A repository the project can still add (`available` in the organization's catalog). */
export type AvailableRepository = {
  id: string;
  connectionId: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  /** the service without `source` it will be linked to when added (same name), instead of a new one */
  linkTarget?: { name: string; slug: string } | null;
};

/** The repository behind a service, for its badge. */
export type ServiceRepository = {
  owner: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  disconnected: boolean;
  provider?: string;
  connectionName?: string | null;
  defaultBranch?: string;
  /** trigger of the newest analysis (push, manual, initial_sync, ci) */
  lastTrigger?: string | null;
};
