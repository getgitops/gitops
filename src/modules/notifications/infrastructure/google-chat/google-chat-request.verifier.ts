import crypto from 'node:crypto';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Google Chat signs requests to an HTTP endpoint app as this service account. */
export const CHAT_ISSUER = 'chat@system.gserviceaccount.com';
/** "Project number" audience: self-signed JWT, keys published as X.509 certificates. */
const CHAT_CERTS_URL = `https://www.googleapis.com/service_accounts/v1/metadata/x509/${CHAT_ISSUER}`;
/** "HTTP endpoint URL" audience: a Google OIDC ID token whose `email` is the Chat account. */
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v1/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const CLOCK_SKEW_SECONDS = 60;
const DEFAULT_CERTS_TTL_MS = 60 * 60 * 1000;

/** Why a request was refused; `details` are the token's issuer and audience (not secrets). */
export class GoogleChatRequestError extends Error {
  constructor(
    message: string,
    readonly details: {
      issuer?: string;
      audience?: string | string[];
      email?: string;
      emailVerified?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'GoogleChatRequestError';
  }
}

type Certificates = { certs: Record<string, string>; expiresAt: number };

/**
 * Checks the `Authorization: Bearer …` Google Chat sends with every event. Both audiences of the
 * app's configuration are accepted: the project number (token issued by
 * `chat@system.gserviceaccount.com`) and the endpoint URL (Google ID token for that account).
 */
export class GoogleChatRequestVerifier {
  private readonly cache = new Map<string, Certificates>();

  constructor(
    private readonly fetchFn: FetchLike = (input, init) => fetch(input, init),
    private readonly now: () => number = () => Date.now(),
  ) {}

  async verify(
    authorization: string | null,
    expected: { projectNumber: string; endpointUrl: string | null },
  ): Promise<void> {
    const token = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? '')?.[1];
    if (!token) throw new GoogleChatRequestError('Missing bearer token');
    const parts = token.split('.');
    if (parts.length !== 3) throw new GoogleChatRequestError('Malformed token');
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = this.decode(encodedHeader) as { alg?: string; kid?: string };
    if (header.alg !== 'RS256' || !header.kid) {
      throw new GoogleChatRequestError('Unsupported token algorithm');
    }
    const claims = this.decode(encodedPayload) as {
      iss?: string;
      aud?: string | string[];
      exp?: number;
      email?: string;
      email_verified?: boolean | string;
    };

    const fromChat = claims.iss === CHAT_ISSUER;
    const details = {
      issuer: claims.iss,
      audience: claims.aud,
      email: claims.email,
      emailVerified: claims.email_verified,
    };
    if (!fromChat && !GOOGLE_ISSUERS.includes(claims.iss ?? '')) {
      throw new GoogleChatRequestError('Unexpected token issuer', details);
    }
    const certificate = await this.findCertificate(
      fromChat ? CHAT_CERTS_URL : GOOGLE_CERTS_URL,
      header.kid,
    );
    let valid: boolean;
    try {
      valid = crypto.verify(
        'RSA-SHA256',
        Buffer.from(`${encodedHeader}.${encodedPayload}`),
        crypto.createPublicKey(certificate),
        Buffer.from(encodedSignature, 'base64url'),
      );
    } catch {
      valid = false;
    }
    if (!valid) throw new GoogleChatRequestError('Invalid token signature', details);

    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (fromChat) {
      if (!audiences.includes(expected.projectNumber)) {
        throw new GoogleChatRequestError('Token audience mismatch', details);
      }
    } else {
      if (!expected.endpointUrl || !audiences.includes(expected.endpointUrl)) {
        throw new GoogleChatRequestError('Token audience mismatch', details);
      }
      const verified = claims.email_verified === true || claims.email_verified === 'true';
      if (claims.email !== CHAT_ISSUER || !verified) {
        throw new GoogleChatRequestError('Token is not from Google Chat', details);
      }
    }
    const nowSeconds = Math.floor(this.now() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
      throw new GoogleChatRequestError('Token expired', details);
    }
  }

  private async findCertificate(url: string, kid: string): Promise<string> {
    const certificate =
      (await this.certificates(url, false))[kid] ?? (await this.certificates(url, true))[kid];
    if (!certificate) throw new GoogleChatRequestError('Unknown signing key');
    return certificate;
  }

  private async certificates(url: string, force: boolean): Promise<Record<string, string>> {
    const cached = this.cache.get(url);
    if (!force && cached && cached.expiresAt > this.now()) return cached.certs;
    let response: Response;
    try {
      response = await this.fetchFn(url);
    } catch {
      throw new GoogleChatRequestError('Google certificates unreachable');
    }
    if (!response.ok) throw new GoogleChatRequestError(`Google certificates: ${response.status}`);
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const certs = Object.fromEntries(
      Object.entries(body).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1];
    this.cache.set(url, {
      certs,
      expiresAt: this.now() + (maxAge ? Number(maxAge) * 1000 : DEFAULT_CERTS_TTL_MS),
    });
    return certs;
  }

  private decode(segment: string): unknown {
    try {
      return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    } catch {
      throw new GoogleChatRequestError('Malformed token');
    }
  }
}
