// Cloudflare Access: verify the Cf-Access-Jwt-Assertion header (RS256, signed by the team's
// keys, audience = the Access application's AUD tag). Never trust the email header alone.
import crypto from 'node:crypto';

/** The fields of a JWT header and payload this file reads; all of it untrusted until verified. */
interface JwtHeader { alg?: unknown; kid?: unknown }
interface JwtPayload { aud?: unknown; iss?: unknown; exp?: unknown; nbf?: unknown; email?: unknown }
/** GET /cdn-cgi/access/certs: a JWK set. */
interface Jwks { keys?: (crypto.JsonWebKeyInput['key'] & { kid?: string })[] }

let keys: { at: number; byKid: Map<unknown, crypto.KeyObject> } = { at: 0, byKid: new Map() };
let lastForced = 0;

async function signingKeys(teamDomain: string, force = false): Promise<Map<unknown, crypto.KeyObject>> {
  if (!force && Date.now() - keys.at < 3600e3 && keys.byKid.size) return keys.byKid;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const { keys: jwks = [] } = await res.json() as Jwks;
  keys = { at: Date.now(), byKid: new Map(jwks.map(k => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })])) };
  return keys.byKid;
}

// Returns the verified email, or null.
export async function verifyAccessJwt(token: string | null | undefined, { teamDomain, aud }: { teamDomain?: string; aud?: string }): Promise<string | null> {
  if (!token || !teamDomain || !aud) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header: JwtHeader, payload: JwtPayload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString()) as JwtHeader;
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as JwtPayload;
  } catch { return null; }
  if (header.alg !== 'RS256') return null;
  let key = (await signingKeys(teamDomain)).get(header.kid);
  if (!key && Date.now() - lastForced > 60e3) { lastForced = Date.now(); key = (await signingKeys(teamDomain, true)).get(header.kid); } // keys rotate (at most one refetch a minute)
  if (!key) return null;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'));
  if (!ok) return null;
  const now = Date.now() / 1000;
  const auds = ([] as unknown[]).concat(payload.aud || []);
  if (!auds.includes(aud)) return null;
  if (payload.iss !== `https://${teamDomain}`) return null;
  if (typeof payload.exp !== 'number' || payload.exp < now - 60) return null;
  if (payload.nbf && Number(payload.nbf) > now + 60) return null;
  return typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
}
