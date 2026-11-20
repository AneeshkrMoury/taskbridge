/**
 * TaskBridge — Administrator Authentication & Session Security Module
 *
 * Implements Web Crypto-based password hashing (PBKDF2-SHA256), HMAC-SHA256
 * session signing, constant-time comparisons, and cookie management compatible
 * with Cloudflare Workers and Node.js runtimes.
 */

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

// Base64URL encoding/decoding helpers
export function toBase64Url(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function fromBase64Url(base64url: string): Uint8Array {
  let base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new Error('Invalid hex string length');
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Constant-time byte array comparison to prevent timing attacks.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Hash a password using PBKDF2-SHA256 with 100,000 iterations and a random 16-byte salt.
 * Output format: `pbkdf2$sha256$<iterations>$<saltHex>$<hashHex>`
 */
export async function hashPassword(
  password: string,
  saltHex?: string,
  iterations = 100000
): Promise<string> {
  let saltBytes: Uint8Array;
  if (saltHex) {
    saltBytes = hexToBytes(saltHex);
  } else {
    saltBytes = new Uint8Array(16);
    crypto.getRandomValues(saltBytes);
  }

  const passKey = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations,
    },
    passKey,
    256 // 32 bytes
  );

  const hashBytes = new Uint8Array(derivedBits);
  const finalSaltHex = bytesToHex(saltBytes);
  const finalHashHex = bytesToHex(hashBytes);

  return `pbkdf2$sha256$${iterations}$${finalSaltHex}$${finalHashHex}`;
}

/**
 * Verify a candidate password against an encoded PBKDF2 hash using constant-time comparison.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash || !password) return false;

  const parts = storedHash.split('$');
  if (parts.length !== 5) return false;

  const [algo, hashAlgo, iterStr, saltHex, targetHashHex] = parts;
  if (algo !== 'pbkdf2' || hashAlgo !== 'sha256') return false;

  const iterations = parseInt(iterStr, 10);
  if (isNaN(iterations) || iterations < 1000) return false;

  let targetBytes: Uint8Array;
  let saltBytes: Uint8Array;
  try {
    targetBytes = hexToBytes(targetHashHex);
    saltBytes = hexToBytes(saltHex);
  } catch {
    return false;
  }

  const passKey = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations,
    },
    passKey,
    256
  );

  const candidateBytes = new Uint8Array(derivedBits);
  return constantTimeEqual(candidateBytes, targetBytes);
}

export interface SessionPayload {
  u: string; // username
  iat: number; // issued at (seconds)
  exp: number; // expires at (seconds)
  nonce: string; // random nonce
}

/**
 * Import a session secret into a CryptoKey for HMAC-SHA256 signing/verification.
 */
async function getHmacKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

/**
 * Creates an HMAC-SHA256 signed session token valid for 7 days.
 */
export async function createSessionToken(
  username: string,
  secret: string,
  maxAgeSeconds = 7 * 24 * 60 * 60
): Promise<string> {
  if (!username || !secret) {
    throw new Error('Username and secret are required to generate session token');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    u: username,
    iat: nowSec,
    exp: nowSec + maxAgeSeconds,
    nonce: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2),
  };

  const payloadString = JSON.stringify(payload);
  const payloadBase64 = toBase64Url(TEXT_ENCODER.encode(payloadString));

  const key = await getHmacKey(secret, ['sign']);
  const signatureBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    TEXT_ENCODER.encode(payloadBase64)
  );
  const signatureBase64 = toBase64Url(signatureBuffer);

  return `${payloadBase64}.${signatureBase64}`;
}

/**
 * Verifies an HMAC-SHA256 signed session token.
 * Validates cryptographic signature, expiration time, and optionally username.
 */
export async function verifySessionToken(
  token: string,
  secret: string,
  expectedUsername?: string
): Promise<{ valid: boolean; username?: string; error?: string }> {
  if (!token || !secret) {
    return { valid: false, error: 'missing_token_or_secret' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, error: 'malformed_token' };
  }

  const [payloadBase64, signatureBase64] = parts;

  let signatureBytes: Uint8Array;
  try {
    signatureBytes = fromBase64Url(signatureBase64);
  } catch {
    return { valid: false, error: 'invalid_signature_encoding' };
  }

  // Cryptographically verify signature using Web Crypto HMAC verify API
  const key = await getHmacKey(secret, ['verify']);
  const signatureValid = await crypto.subtle.verify(
    'HMAC',
    key,
    signatureBytes,
    TEXT_ENCODER.encode(payloadBase64)
  );

  if (!signatureValid) {
    return { valid: false, error: 'signature_mismatch' };
  }

  let payload: SessionPayload;
  try {
    const jsonStr = TEXT_DECODER.decode(fromBase64Url(payloadBase64));
    payload = JSON.parse(jsonStr);
  } catch {
    return { valid: false, error: 'invalid_payload_json' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    return { valid: false, error: 'session_expired' };
  }

  if (expectedUsername && payload.u !== expectedUsername) {
    return { valid: false, error: 'user_mismatch' };
  }

  return { valid: true, username: payload.u };
}

/**
 * Extract session token from Cookie header.
 *
 * Strict environment separation:
 * - In production (`isProduction === true`): accepts ONLY `__Host-tb_session`.
 *   `tb_session` is strictly ignored and rejected (never used as fallback).
 * - In local development (`isProduction === false`): accepts ONLY `tb_session`.
 *   `__Host-tb_session` is strictly ignored.
 */
export function extractSessionToken(cookieHeader: string | null, isProduction = false): string | null {
  if (!cookieHeader) return null;

  const cookies = cookieHeader.split(';').map((c) => c.trim());
  let hostCookie: string | null = null;
  let devCookie: string | null = null;

  for (const cookie of cookies) {
    const eqIdx = cookie.indexOf('=');
    if (eqIdx === -1) continue;
    const name = cookie.substring(0, eqIdx).trim();
    const value = cookie.substring(eqIdx + 1).trim();

    if (name === '__Host-tb_session') {
      hostCookie = value;
    } else if (name === 'tb_session') {
      devCookie = value;
    }
  }

  if (isProduction) {
    // Production: accept ONLY __Host-tb_session. Never allow tb_session fallback!
    return hostCookie;
  } else {
    // Local development: accept ONLY tb_session. Reject __Host-tb_session!
    return devCookie;
  }
}

/**
 * Builds Set-Cookie header string for session creation.
 */
export function buildSessionCookieHeader(
  token: string,
  isProduction: boolean,
  maxAgeSeconds = 7 * 24 * 60 * 60
): string {
  // Use __Host- prefix only in production (HTTPS) environments
  const cookieName = isProduction ? '__Host-tb_session' : 'tb_session';
  const parts = [
    `${cookieName}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];

  if (isProduction) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

/**
 * Builds Set-Cookie header string to invalidate/clear the session.
 */
export function buildClearCookieHeader(isProduction: boolean): string {
  const cookieName = isProduction ? '__Host-tb_session' : 'tb_session';
  const parts = [
    `${cookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];

  if (isProduction) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

/**
 * Validates Origin / Referer for CSRF prevention on state-changing requests (POST, PUT, DELETE, PATCH).
 */
export function verifyCsrf(request: Request, currentOrigin: string): boolean {
  const method = request.method.toUpperCase();
  // Safe HTTP methods do not require CSRF origin validation
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const originHeader = request.headers.get('origin');
  if (originHeader) {
    return originHeader.toLowerCase() === currentOrigin.toLowerCase();
  }

  const refererHeader = request.headers.get('referer');
  if (refererHeader) {
    try {
      const refererUrl = new URL(refererHeader);
      return refererUrl.origin.toLowerCase() === currentOrigin.toLowerCase();
    } catch {
      return false;
    }
  }

  // Reject state-changing requests lacking both Origin and Referer headers
  return false;
}

/**
 * Cloudflare Workers runtime environment variable cache.
 * Dynamically loaded in workerd runtime without breaking Node.js ESM execution.
 */
let cfWorkersEnv: Record<string, any> | undefined;
if (typeof navigator !== 'undefined' && (navigator as any).userAgent === 'Cloudflare-Workers') {
  try {
    // Dynamic import of cloudflare:workers works in workerd and is ignored in Node
    const cf = await import('cloudflare:workers');
    cfWorkersEnv = cf.env;
  } catch {
    // Ignore in non-workerd environments
  }
}

/**
 * Safely resolves environment secrets across Cloudflare Workers runtime (`cloudflare:workers`),
 * Node environment (`process.env`), locals objects, and build environment (`import.meta.env`).
 * Note: Does not access `locals.runtime.env` directly, as Astro v6+ deprecated that getter.
 */
export function getEnv(name: string, locals?: any): string | undefined {
  // 1. Cloudflare Workers environment binding
  if (cfWorkersEnv && typeof cfWorkersEnv[name] !== 'undefined') {
    return String(cfWorkersEnv[name]);
  }

  // 2. Explicit locals.env or locals[name] (e.g. from tests or custom middleware)
  try {
    if (locals && typeof locals === 'object') {
      if (typeof locals[name] !== 'undefined') return String(locals[name]);
      if (locals.env && typeof locals.env[name] !== 'undefined') return String(locals.env[name]);
    }
  } catch {
    // Ignore
  }

  // 3. Node.js process environment
  if (typeof process !== 'undefined' && process.env && typeof process.env[name] !== 'undefined') {
    return process.env[name];
  }

  // 4. Vite import.meta.env
  if (typeof import.meta !== 'undefined' && import.meta.env && typeof import.meta.env[name] !== 'undefined') {
    return import.meta.env[name] as string;
  }

  return undefined;
}

/**
 * Determines whether the current execution context represents a production environment.
 * Strict environment separation:
 * - Production: uses and accepts ONLY `__Host-tb_session` with Secure flag.
 * - Development: uses and accepts ONLY `tb_session`.
 */
export function isProductionEnv(requestOrUrl?: Request | URL | string, locals?: any): boolean {
  // 1. Explicit check: if URL is localhost / 127.0.0.1 or plain HTTP, it is NOT production
  if (requestOrUrl) {
    try {
      let url: URL;
      if (typeof requestOrUrl === 'string') {
        url = new URL(requestOrUrl);
      } else if ('url' in requestOrUrl) {
        url = new URL(requestOrUrl.url);
      } else {
        url = requestOrUrl;
      }

      const hostname = url.hostname.toLowerCase();
      if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') {
        return false;
      }

      // Plain HTTP cannot use __Host- cookies
      if (url.protocol === 'http:') {
        return false;
      }
    } catch {
      // Ignore URL parse failure
    }
  }

  // 2. Check environment flags
  const nodeEnv = (typeof process !== 'undefined' && process.env?.NODE_ENV) || '';
  const cfPages = (typeof process !== 'undefined' && process.env?.CF_PAGES) || '';
  const runtimeEnv = cfWorkersEnv?.NODE_ENV || cfWorkersEnv?.ENVIRONMENT || (locals?.env ? (locals.env.NODE_ENV || locals.env.ENVIRONMENT) : undefined);

  if (nodeEnv === 'production' || cfPages === '1' || runtimeEnv === 'production') {
    return true;
  }

  if (typeof import.meta !== 'undefined' && import.meta.env?.PROD) {
    return true;
  }

  // 3. If request is HTTPS and not localhost
  if (requestOrUrl) {
    try {
      const url = typeof requestOrUrl === 'string'
        ? new URL(requestOrUrl)
        : ('url' in requestOrUrl ? new URL(requestOrUrl.url) : requestOrUrl);
      if (url.protocol === 'https:') {
        return true;
      }
    } catch {
      // Ignore
    }
  }

  return false;
}
