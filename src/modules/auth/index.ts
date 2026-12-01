import { AuthService } from './application/auth.service';
import { ApiKeysService } from './application/apikeys.service';
import { PasswordService } from './application/password.service';
import { ProfileService } from './application/profile.service';
import { SessionService } from './application/session.service';
import { UserService } from './application/user.service';
import { UserAccessService } from './application/user-access.service';
import { InvitationService } from './application/invitation.service';
import { PasswordResetService } from './application/password-reset.service';
import { CanCanService } from './application/cancan.service';
import { RoleService } from './application/role.service';
import { SsoService } from './application/sso.service';
import { OAuthService } from './application/oauth.service';
import { UserRepository } from './infrastructure/repositories/user.repository';
import { RoleRepository } from './infrastructure/repositories/role.repository';
import { ApiKeyRepository } from './infrastructure/repositories/apikey.repository';
import { OAuthClientRepository } from './infrastructure/repositories/oauth-client.repository';
import { UserAccessRepository } from './infrastructure/repositories/user-access.repository';
import { readOAuthResources } from './infrastructure/config/oauth.config';
import { readGoogleSsoConfig } from './infrastructure/config/google-sso.config';
import { GoogleOidcClient } from './infrastructure/oidc/google-oidc.client';
import { InvitationNotifier } from './infrastructure/notifications/invitation.notifier';
import { PasswordResetNotifier } from './infrastructure/notifications/password-reset.notifier';
import { projectService } from '../projects';
import { eventBus } from '#lib/server/events';

const accessEvents = { events: eventBus, projects: projectService };

const userRepository = new UserRepository();
const roleRepository = new RoleRepository();
const apiKeyRepository = new ApiKeyRepository();
const userAccessRepository = new UserAccessRepository();
const invitationNotifier = new InvitationNotifier();
const passwordResetNotifier = new PasswordResetNotifier();

export const passwordService = new PasswordService();
const sessionService = new SessionService(passwordService);
export const apiKeysService = new ApiKeysService(
  apiKeyRepository,
  roleRepository,
  projectService,
  eventBus,
  userRepository,
);

export const oauthService = new OAuthService({
  clients: new OAuthClientRepository(),
  keys: apiKeysService,
  users: userRepository,
  secret: () => passwordService.ensureEncryptionKey(),
  resources: readOAuthResources,
});
export {
  OAuthTokenError,
  type AuthorizeValidation,
  type TokenResponse,
} from './application/oauth.service';
export { isActiveMcpConnection, hasActiveMcpConnection } from './domain/mcp-connection';
export { OAuthRegistrationError } from './domain/oauth.domain';

export const authService = new AuthService(
  userRepository,
  roleRepository,
  passwordService,
  sessionService,
);
export const userService = new UserService(userRepository, roleRepository, passwordService);
export const profileService = new ProfileService(userRepository, passwordService);
export const roleService = new RoleService(
  roleRepository,
  userRepository,
  userAccessRepository,
  accessEvents,
);
export const invitationService = new InvitationService(
  userRepository,
  userAccessRepository,
  passwordService,
  undefined,
  accessEvents,
);
export const passwordResetService = new PasswordResetService(
  userRepository,
  passwordService,
  passwordResetNotifier,
);
export const userAccessService = new UserAccessService(
  userRepository,
  roleRepository,
  userAccessRepository,
  passwordService,
  invitationNotifier,
  invitationService,
  accessEvents,
);
export const ssoService = new SsoService(
  readGoogleSsoConfig,
  userRepository,
  userAccessRepository,
  userAccessService,
  new GoogleOidcClient(),
  () => passwordService.ensureEncryptionKey(),
);
export { SsoError, type SsoErrorCode, type GoogleSsoStatus } from './application/sso.service';
export const cancanService = new CanCanService(
  userRepository,
  userAccessRepository,
  projectService,
);

// Bootstrap auth primitives once, on first use, since it requires a configured GitDB repository.
let authBootstrap: Promise<void> | null = null;

export async function ensureAuthReady(): Promise<void> {
  if (!authBootstrap) {
    authBootstrap = authService.bootstrapDefaults().catch((error) => {
      authBootstrap = null;
      throw error;
    });
  }
  await authBootstrap;
}
