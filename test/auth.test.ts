import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyAccessJwt } from '../server/auth.ts';

test('Cloudflare Access JWT verification', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }) as Response;
  const cfg = { teamDomain: 'team.cloudflareaccess.com', aud: 'AUD1' };
  const sign = (payload: object, key: crypto.KeyObject = privateKey) => {
    const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b({ alg: 'RS256', kid: 'k1' }) + '.' + b(payload);
    return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url');
  };
  const now = Math.floor(Date.now() / 1000);
  const good = { aud: ['AUD1'], iss: 'https://team.cloudflareaccess.com', email: 'Alex@Example.com', exp: now + 600 };
  try {
    assert.equal(await verifyAccessJwt(sign(good), cfg), 'alex@example.com');
    assert.equal(await verifyAccessJwt(sign({ ...good, aud: ['OTHER'] }), cfg), null);
    assert.equal(await verifyAccessJwt(sign({ ...good, exp: now - 3600 }), cfg), null);
    assert.equal(await verifyAccessJwt(sign({ ...good, iss: 'https://evil.example' }), cfg), null);
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    assert.equal(await verifyAccessJwt(sign(good, other), cfg), null);
    assert.equal(await verifyAccessJwt(undefined, cfg), null);
  } finally { globalThis.fetch = realFetch; }
});
