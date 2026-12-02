import { describe, expect, it } from 'vitest';
import { WebhookDeliveries } from './webhook-deliveries';

describe('WebhookDeliveries', () => {
  it('reports a repeated delivery as duplicate', () => {
    const deliveries = new WebhookDeliveries();
    expect(deliveries.markSeen('a', 0)).toBe(true);
    expect(deliveries.markSeen('a', 1)).toBe(false);
    expect(deliveries.markSeen('b', 2)).toBe(true);
  });

  it('forgets a delivery after the TTL', () => {
    const deliveries = new WebhookDeliveries(1000, 10);
    deliveries.markSeen('a', 0);
    expect(deliveries.markSeen('a', 999)).toBe(false);
    expect(deliveries.markSeen('a', 1000)).toBe(true);
  });

  it('evicts the oldest entries beyond its size', () => {
    const deliveries = new WebhookDeliveries(10_000, 2);
    deliveries.markSeen('a', 0);
    deliveries.markSeen('b', 1);
    deliveries.markSeen('c', 2);
    expect(deliveries.markSeen('b', 3)).toBe(false);
    expect(deliveries.markSeen('a', 4)).toBe(true);
  });
});
