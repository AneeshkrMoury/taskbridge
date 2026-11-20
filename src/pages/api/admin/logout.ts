export const prerender = false;

import type { APIRoute } from 'astro';
import { buildClearCookieHeader, isProductionEnv } from '../../../lib/auth';

export const POST: APIRoute = async (context) => {
  const isProd = isProductionEnv(context.url, context.locals);
  const clearCookie = buildClearCookieHeader(isProd);

  const headers = new Headers();
  headers.set('Set-Cookie', clearCookie);

  const accept = context.request.headers.get('accept') || '';
  if (accept.includes('application/json')) {
    headers.set('Content-Type', 'application/json');
    return new Response(JSON.stringify({ success: true, message: 'Logged out' }), {
      status: 200,
      headers,
    });
  }

  // Redirect to login page for browser navigation
  const loginUrl = new URL(`${import.meta.env.BASE_URL}admin/login/`.replace(/\/+/g, '/'), context.url);
  headers.set('Location', loginUrl.pathname);
  return new Response(null, {
    status: 302,
    headers,
  });
};

export const GET: APIRoute = async (context) => {
  return POST(context);
};
