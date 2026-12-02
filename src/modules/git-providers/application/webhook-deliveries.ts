export const DELIVERY_TTL_MS = 24 * 60 * 60 * 1000;
export const DELIVERY_MAX_ENTRIES = 10_000;

/**
 * Webhook deliveries already seen, in memory and per process (a restart forgets them, which only
 * costs a repeated, idempotent event). Entries expire after 24 h and the oldest go first when full.
 */
export class WebhookDeliveries {
  /** a Map keeps insertion order, so the first key is always the oldest */
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = DELIVERY_TTL_MS,
    private readonly maxEntries = DELIVERY_MAX_ENTRIES,
  ) {}

  /** Marks `id` as seen; false when it already was (a duplicate). */
  markSeen(id: string, now = Date.now()): boolean {
    for (const [key, at] of this.seen) {
      if (now - at < this.ttlMs) break;
      this.seen.delete(key);
    }
    if (this.seen.has(id)) return false;
    this.seen.set(id, now);
    while (this.seen.size > this.maxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
    return true;
  }
}

const KEY = Symbol.for('gitops.git-providers.webhook-deliveries');
type GlobalWithDeliveries = typeof globalThis & { [KEY]?: WebhookDeliveries };

/** One per process, on `globalThis`: dev evaluates the server code in more than one module runner. */
export function processWebhookDeliveries(): WebhookDeliveries {
  const scope = globalThis as GlobalWithDeliveries;
  return (scope[KEY] ??= new WebhookDeliveries());
}
