/**
 * TaskBridge — Admin Middleware Handler Logic
 *
 * Implements route protection, CSRF verification, and session validation
 * for all `/admin/*` and `/api/admin/*` routes.
 */

import {
  extractSessionToken,
  verifySessionToken,
  verifyCsrf,
  getEnv,
  isProductionEnv,
} from './auth.ts';

export async function handleAdminMiddleware(context: any, next: () => Promise<Response>) {
  const pathname = context.url.pathname;

  // 1. Immediate pass-through for public pages and assets
  const isAdminPage = pathname.startsWith('/admin');
  const isAdminApi = pathname.startsWith('/api/admin');

  if (!isAdminPage && !isAdminApi) {
    return next();
  }

  // 2. CSRF/Origin verification on all state-changing requests to admin/API endpoints
  const method = context.request.method.toUpperCase();
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
    const isCsrfValid = verifyCsrf(context.request, context.url.origin);
    if (!isCsrfValid) {
      if (isAdminApi) {
        return new Response(JSON.stringify({ error: 'CSRF validation failed: invalid origin' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Forbidden: Cross-site request rejected', { status: 403 });
    }
  }

  // 3. Allow unauthenticated access to the login endpoints
  const isLoginPage = pathname === '/admin/login' || pathname === '/admin/login/';
  const isLoginApi = pathname === '/api/admin/login' || pathname === '/api/admin/login/';

  // 4. Session verification
  const isProd = isProductionEnv(context.url, context.locals);
  const sessionSecret = getEnv('SESSION_SECRET', context.locals) || '';
  const adminUsername = getEnv('ADMIN_USERNAME', context.locals) || '';

  const cookieHeader = context.request.headers.get('cookie');
  const sessionToken = extractSessionToken(cookieHeader, isProd);

  let isAuthenticated = false;
  if (sessionToken && sessionSecret) {
    const sessionResult = await verifySessionToken(sessionToken, sessionSecret, adminUsername || undefined);
    if (sessionResult.valid && sessionResult.username) {
      isAuthenticated = true;
      if (!context.locals) context.locals = {};
      context.locals.adminUser = sessionResult.username;
    }
  }

  // If accessing login page or login API
  if (isLoginPage || isLoginApi) {
    return next();
  }

  // If authenticated, grant access
  if (isAuthenticated) {
    return next();
  }

  // 5. Unauthenticated request handling
  if (isAdminApi) {
    return new Response(JSON.stringify({ error: 'Unauthorized: valid admin session required' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // For protected admin HTML pages, redirect to login
  const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
  const loginPath = `${base}admin/login/`.replace(/\/+/g, '/');
  return context.redirect(loginPath, 302);
}
