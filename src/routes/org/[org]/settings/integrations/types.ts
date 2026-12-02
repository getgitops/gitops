import type { GitConnectionRow } from '#modules/git-providers';

/** A connection as the page gets it: the row (no secrets exist) and its provider link. */
export type ConnectionView = GitConnectionRow & { manageUrl: string | null };
