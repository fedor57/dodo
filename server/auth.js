// Cloudflare Access: verify the Cf-Access-Jwt-Assertion header (RS256, signed by the team's
// keys, audience = the Access application's AUD tag). Never trust the email header alone.
import crypto from 'node:crypto';

let keys = { at: 0, byKid: new Map() };
let lastForced = 0;

async function signingKeys(teamDomain, force = false) {
  if (!force && Date.now() - keys.at < 3600e3 && keys.byKid.size) return keys.byKid;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const { keys: jwks = [] } = await res.json();
  keys = { at: Date.now(), byKid: new Map(jwks.map(k => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })])) };
  return keys.byKid;
}

// Returns the verified email, or null.
export async function verifyAccessJwt(token, { teamDomain, aud }) {
  if (!token || !teamDomain || !aud) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url'));
  } catch { return null; }
  if (header.alg !== 'RS256') return null;
  let key = (await signingKeys(teamDomain)).get(header.kid);
  if (!key && Date.now() - lastForced > 60e3) { lastForced = Date.now(); key = (await signingKeys(teamDomain, true)).get(header.kid); } // keys rotate (at most one refetch a minute)
  if (!key) return null;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'));
  if (!ok) return null;
  const now = Date.now() / 1000;
  const auds = [].concat(payload.aud || []);
  if (!auds.includes(aud)) return null;
  if (payload.iss !== `https://${teamDomain}`) return null;
  if (typeof payload.exp !== 'number' || payload.exp < now - 60) return null;
  if (payload.nbf && payload.nbf > now + 60) return null;
  return typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
}
