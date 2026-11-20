export const prerender = false;

import type { APIRoute } from 'astro';
import {
  verifyPassword,
  createSessionToken,
  buildSessionCookieHeader,
  getEnv,
  isProductionEnv,
} from '../../../lib/auth';

export const POST: APIRoute = async (context) => {
  let username = '';
  let password = '';

  const contentType = context.request.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      const body = await context.request.json();
      username = String(body.username || '').trim();
      password = String(body.password || '');
    } catch {
      return new Response(JSON.stringify({ error: 'Malformed JSON payload' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } else if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
    try {
      const formData = await context.request.formData();
      username = String(formData.get('username') || '').trim();
      password = String(formData.get('password') || '');
    } catch {
      return new Response(JSON.stringify({ error: 'Malformed form payload' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } else {
    return new Response(JSON.stringify({ error: 'Unsupported Content-Type' }), {
      status: 415,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Validate input presence
  if (!username || !password) {
    return new Response(JSON.stringify({ error: 'Invalid username or password' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const expectedUsername = getEnv('ADMIN_USERNAME', context.locals) || '';
  const expectedHash = getEnv('ADMIN_PASSWORD_HASH', context.locals) || '';
  const sessionSecret = getEnv('SESSION_SECRET', context.locals) || '';

  if (!expectedUsername || !expectedHash || !sessionSecret) {
    console.error('[auth] Server configuration error: missing admin secrets');
    return new Response(JSON.stringify({ error: 'Server authentication configuration missing' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Verify username match
  const userMatches = username === expectedUsername;
  // Verify password using PBKDF2 constant-time check
  const passwordMatches = await verifyPassword(password, expectedHash);

  if (!userMatches || !passwordMatches) {
    // Generic failure message to prevent user enumeration
    return new Response(JSON.stringify({ error: 'Invalid username or password' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Create session token and set environment-specific cookie
  const isProd = isProductionEnv(context.url, context.locals);
  const token = await createSessionToken(username, sessionSecret);
  const cookieHeader = buildSessionCookieHeader(token, isProd);

  const headers = new Headers();
  headers.set('Set-Cookie', cookieHeader);
  headers.set('Content-Type', 'application/json');

  return new Response(JSON.stringify({ success: true, username }), {
    status: 200,
    headers,
  });
};
