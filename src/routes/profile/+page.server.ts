import { fail, redirect } from '@sveltejs/kit';
import { apiKeysService, isActiveMcpConnection, profileService } from '#modules/auth';

function expiresAtFromDays(expiresInDays: string | null): string | null {
  if (!expiresInDays) {
    return null;
  }

  const days = Number(expiresInDays);
  if (!Number.isFinite(days) || days <= 0) {
    return null;
  }

  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

export async function load({ locals }) {
  if (!locals.user) {
    throw redirect(302, '/auth/login');
  }

  const user = await profileService.getAuthenticatedUserProfile(locals.user.id);

  if (!user) {
    throw redirect(302, '/auth/login');
  }

  const keys = (await apiKeysService.listActiveApiKeys(user.id)).filter((key) => !key.revokedAt);
  const now = new Date();
  // AI agents (OAuth connections and manual MCP keys) have their own section; the rest are API keys
  const agentKeys = keys
    .filter((key) => key.audience === 'mcp')
    .map((key) => ({ ...key, active: isActiveMcpConnection(key, now) }));
  const apiKeys = keys.filter((key) => key.audience !== 'mcp');

  return {
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
    },
    gcpConnected: user.googleLinked === true,
    apiKeys,
    agentKeys,
  };
}

export const actions = {
  updateProfile: async ({ request, locals }) => {
    if (!locals.user) throw redirect(302, '/auth/login');

    const formData = await request.formData();
    const email = String(formData.get('email') || '').trim() || null;

    await profileService.updateEmail(locals.user.id, email);

    return { section: 'profile', code: 'profile_updated', message: 'Profile updated.' };
  },

  updatePassword: async ({ request, locals }) => {
    if (!locals.user) throw redirect(302, '/auth/login');

    const formData = await request.formData();
    const currentPassword = String(formData.get('currentPassword') || '');
    const newPassword = String(formData.get('newPassword') || '');
    const confirmPassword = String(formData.get('confirmPassword') || '');

    if (!currentPassword || !newPassword || !confirmPassword) {
      return fail(400, {
        section: 'password',
        code: 'incomplete',
        message: 'Complete all password fields.',
      });
    }

    if (newPassword.length < 8) {
      return fail(400, {
        section: 'password',
        code: 'too_short',
        message: 'Password must be at least 8 characters.',
      });
    }

    if (newPassword !== confirmPassword) {
      return fail(400, {
        section: 'password',
        code: 'mismatch',
        message: 'Passwords do not match.',
      });
    }

    if (!(await profileService.changePassword(locals.user.id, currentPassword, newPassword))) {
      return fail(400, {
        section: 'password',
        code: 'wrong_current',
        message: 'Current password is incorrect.',
      });
    }

    return { section: 'password', code: 'password_updated', message: 'Password updated.' };
  },

  createApiKey: async ({ request, locals }) => {
    if (!locals.user) throw redirect(302, '/auth/login');

    const formData = await request.formData();
    const name = String(formData.get('name') || '').trim();
    const expiresInDays = String(formData.get('expiresInDays') || '').trim();

    if (!name) {
      return fail(400, { section: 'apiKeys', message: 'Key name is required.' });
    }

    const expiresAt = expiresAtFromDays(expiresInDays || null);
    const audience = formData.get('mcp') ? 'mcp' : 'api';

    const { token } = await apiKeysService.createApiKey(locals.user.id, name, expiresAt, audience);

    return {
      section: 'apiKeys',
      message: 'API key created.',
      createdKey: token,
      createdAudience: audience,
    };
  },

  regenerateApiKey: async ({ request, locals }) => {
    if (!locals.user) throw redirect(302, '/auth/login');

    const formData = await request.formData();
    const keyId = String(formData.get('keyId') || '');

    if (!keyId) {
      return fail(400, { section: 'apiKeys', message: 'Key id is required.' });
    }

    // an OAuth key renews itself with its refresh token (ADR 0006): it can only be revoked
    const own = (await apiKeysService.listActiveApiKeys(locals.user.id)).find(
      (key) => key.id === keyId,
    );
    if (own?.oauthClientId) {
      return fail(400, {
        section: 'apiKeys',
        message: 'OAuth keys cannot be regenerated; revoke the connection and connect again.',
      });
    }

    const { token, key } = await apiKeysService.regenerateApiKey(locals.user.id, keyId);

    return {
      section: 'apiKeys',
      message: 'API key regenerated.',
      createdKey: token,
      createdAudience: key.audience,
    };
  },

  revokeApiKey: async ({ request, locals }) => {
    if (!locals.user) throw redirect(302, '/auth/login');

    const formData = await request.formData();
    const keyId = String(formData.get('keyId') || '');

    await apiKeysService.revokeApiKey(locals.user.id, keyId);

    return { section: 'apiKeys', message: 'API key revoked.' };
  },
};
