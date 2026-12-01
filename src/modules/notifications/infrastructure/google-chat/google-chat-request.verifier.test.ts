import { generateKeyPairSync, createSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CHAT_ISSUER,
  GoogleChatRequestError,
  GoogleChatRequestVerifier,
} from './google-chat-request.verifier';

const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const PROJECT = '792997111318';
const ENDPOINT = 'https://gitops.example.com/api/google-chat/events';

const chatKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const googleKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (keys: typeof chatKeys) =>
  keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function sign(claims: Record<string, unknown>, keys = chatKeys, kid = 'chat-1', alg = 'RS256') {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg, kid, typ: 'JWT' })}.${encode(claims)}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(keys.privateKey);
  return `Bearer ${unsigned}.${signature.toString('base64url')}`;
}

function verifier() {
  const requested: string[] = [];
  const fetch = async (url: string) => {
    requested.push(url);
    const body = url.includes(CHAT_ISSUER)
      ? { 'chat-1': pem(chatKeys) }
      : { 'google-1': pem(googleKeys) };
    return new Response(JSON.stringify(body), {
      headers: { 'cache-control': 'public, max-age=3600' },
    });
  };
  return { verifier: new GoogleChatRequestVerifier(fetch, () => NOW), requested };
}

const expected = { projectNumber: PROJECT, endpointUrl: ENDPOINT };
const exp = Math.floor(NOW / 1000) + 600;

describe('GoogleChatRequestVerifier', () => {
  it('accepts a token from Chat for the project number', async () => {
    const { verifier: v, requested } = verifier();
    await expect(
      v.verify(sign({ iss: CHAT_ISSUER, aud: PROJECT, exp }), expected),
    ).resolves.toBeUndefined();
    // certificates are cached
    await v.verify(sign({ iss: CHAT_ISSUER, aud: PROJECT, exp }), expected);
    expect(requested).toHaveLength(1);
    expect(requested[0]).toContain('/metadata/x509/chat@system.gserviceaccount.com');
  });

  it('accepts a Google ID token for the endpoint URL issued to the Chat account', async () => {
    const { verifier: v } = verifier();
    const token = sign(
      {
        iss: 'https://accounts.google.com',
        aud: ENDPOINT,
        email: CHAT_ISSUER,
        email_verified: true,
        exp,
      },
      googleKeys,
      'google-1',
    );
    await expect(v.verify(token, expected)).resolves.toBeUndefined();
  });

  it.each([
    ['no token', null],
    ['not a bearer', 'Basic abc'],
    ['malformed', 'Bearer abc.def'],
    ['other audience', sign({ iss: CHAT_ISSUER, aud: '1234567', exp })],
    ['expired', sign({ iss: CHAT_ISSUER, aud: PROJECT, exp: Math.floor(NOW / 1000) - 120 })],
    ['other issuer', sign({ iss: 'someone@example.com', aud: PROJECT, exp })],
    ['forged signature', sign({ iss: CHAT_ISSUER, aud: PROJECT, exp }, otherKeys)],
    ['unknown key', sign({ iss: CHAT_ISSUER, aud: PROJECT, exp }, chatKeys, 'nope')],
    ['other algorithm', sign({ iss: CHAT_ISSUER, aud: PROJECT, exp }, chatKeys, 'chat-1', 'HS256')],
    [
      'ID token of another account',
      sign(
        {
          iss: 'accounts.google.com',
          aud: ENDPOINT,
          email: 'x@example.com',
          email_verified: true,
          exp,
        },
        googleKeys,
        'google-1',
      ),
    ],
    [
      'ID token for another URL',
      sign(
        {
          iss: 'accounts.google.com',
          aud: 'https://evil.example',
          email: CHAT_ISSUER,
          email_verified: true,
          exp,
        },
        googleKeys,
        'google-1',
      ),
    ],
  ])('refuses %s', async (_name, header) => {
    const { verifier: v } = verifier();
    await expect(v.verify(header, expected)).rejects.toBeInstanceOf(GoogleChatRequestError);
  });
});
