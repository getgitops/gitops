import { describe, expect, it } from 'vitest';
import { alertDelivery } from './delivery';

const none = { userIds: [], roleIds: [], emails: [] };
const slack = { id: 'c1', type: 'slack', connection: 'connected' as const };
const off = { id: 'c2', type: 'slack', connection: 'integration_disabled' as const };
const hook = { id: 'c3', type: 'webhook', connection: 'failures' as const };

describe('alertDelivery', () => {
  it('is live with a connected channel or someone to email', () => {
    expect(alertDelivery({ recipients: none, channelIds: ['c1', 'c2'] }, [slack, off]).live).toBe(
      true,
    );
    expect(
      alertDelivery({ recipients: { ...none, userIds: ['u1'] }, channelIds: ['c2'] }, [off]).live,
    ).toBe(true);
  });

  it('is not live when every destination is a disconnected (or deleted) channel', () => {
    expect(
      alertDelivery({ recipients: none, channelIds: ['c2', 'c3', 'gone'] }, [off, hook]),
    ).toEqual({ live: false, disconnectedTypes: ['slack', 'webhook', 'unknown'] });
  });

  it('is not live when its only channel was deleted and nobody gets the email', () => {
    expect(alertDelivery({ recipients: none, channelIds: [] }, [slack])).toEqual({
      live: false,
      disconnectedTypes: ['unknown'],
    });
  });
});
