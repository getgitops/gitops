import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  INSTALLATION_ACTIONS,
  REPOSITORY_ACTIONS,
  type GitProviderEvent,
  type InstallationAction,
  type ProviderRepositoryRef,
  type RepositoryAction,
} from '../../domain/git-events';

const SIGNATURE_PREFIX = 'sha256=';
const BRANCH_PREFIX = 'refs/heads/';
const ZERO_SHA = /^0+$/;
const MAX_COMMIT_MESSAGE_LENGTH = 200;

/** Checks `X-Hub-Signature-256` (`sha256=<hex>`): HMAC-SHA256 of the raw body, constant time. */
export function verifyGithubSignature(
  rawBody: Uint8Array,
  header: string | null | undefined,
  secret: string,
): boolean {
  if (!header || !secret || !header.startsWith(SIGNATURE_PREFIX)) return false;
  const received = Buffer.from(header.slice(SIGNATURE_PREFIX.length), 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  // a malformed hex string decodes to a shorter buffer
  if (received.length !== expected.length) return false;
  return timingSafeEqual(received, expected);
}

type Json = Record<string, any>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const id = (value: unknown): string =>
  typeof value === 'number' || typeof value === 'string' ? String(value) : '';

function repositoryRefs(value: unknown): ProviderRepositoryRef[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isObject)
    .map((repository) => ({
      externalId: id(repository.id),
      fullName: str(repository.full_name),
    }))
    .filter((ref) => ref.externalId);
}

const INSTALLATION_ACTION_MAP: Record<string, InstallationAction> = {
  created: 'created',
  deleted: 'deleted',
  suspend: 'suspended',
  unsuspend: 'unsuspended',
  new_permissions_accepted: 'permissions_accepted',
};

/** Maps a GitHub webhook payload to a neutral event; null for what GitOps does not use. */
export function parseGithubEvent(eventName: string, payload: unknown): GitProviderEvent | null {
  if (!isObject(payload)) return null;
  const installationExternalId = id(payload.installation?.id);
  if (!installationExternalId) return null;

  switch (eventName) {
    case 'installation': {
      const action = INSTALLATION_ACTION_MAP[str(payload.action)];
      if (!action || !INSTALLATION_ACTIONS.includes(action)) return null;
      return { type: 'installation', installationExternalId, action };
    }
    case 'installation_repositories': {
      const added = repositoryRefs(payload.repositories_added);
      const removed = repositoryRefs(payload.repositories_removed);
      if (!added.length && !removed.length) return null;
      return { type: 'repositories_changed', installationExternalId, added, removed };
    }
    case 'repository': {
      const action = str(payload.action) as RepositoryAction;
      if (!REPOSITORY_ACTIONS.includes(action)) return null;
      const repository = payload.repository;
      if (!isObject(repository) || !id(repository.id)) return null;
      return {
        type: 'repository',
        installationExternalId,
        action,
        repository: {
          externalId: id(repository.id),
          fullName: str(repository.full_name),
          defaultBranch: str(repository.default_branch),
          archived: repository.archived === true,
          private: repository.private === true,
        },
      };
    }
    case 'push':
      return parsePush(payload, installationExternalId);
    default:
      return null;
  }
}

function parsePush(payload: Json, installationExternalId: string): GitProviderEvent | null {
  const ref = str(payload.ref);
  // branches only: tags and anything else are not analyzed
  if (!ref.startsWith(BRANCH_PREFIX) || ref.length === BRANCH_PREFIX.length) return null;
  const sha = str(payload.after);
  if (payload.deleted === true || !sha || ZERO_SHA.test(sha)) return null;
  const repository = payload.repository;
  if (!isObject(repository) || !id(repository.id)) return null;

  const head = payload.head_commit;
  const firstLine = isObject(head) ? str(head.message).split(/\r?\n/, 1)[0].trim() : '';
  return {
    type: 'push',
    installationExternalId,
    repository: {
      externalId: id(repository.id),
      fullName: str(repository.full_name),
      defaultBranch: str(repository.default_branch),
    },
    ref,
    branch: ref.slice(BRANCH_PREFIX.length),
    sha,
    before: str(payload.before),
    pusher: str(payload.pusher?.name) || str(payload.sender?.login),
    headCommit: isObject(head)
      ? { message: firstLine.slice(0, MAX_COMMIT_MESSAGE_LENGTH), timestamp: str(head.timestamp) }
      : null,
  };
}
