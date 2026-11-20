/**
 * TaskBridge — Cloudflare Runtime Integration Verification Suite
 *
 * Boots wrangler dev on dist/server/wrangler.json to test actual workerd runtime behavior:
 * - Public static assets served via Assets binding
 * - Unauthenticated admin access blocked by middleware
 * - Admin login authentication & session cookie issuance
 * - Authenticated admin access permitted
 * - Logout clearing session cookie
 * - CSRF verification on state-changing requests
 */

import { spawn } from 'child_process';
import { hashPassword } from '../src/lib/auth.ts';

const TEST_ADMIN_USER = 'admin';
const TEST_ADMIN_PASS = 'TestAdminPass123!';
const TEST_ADMIN_HASH = await hashPassword(TEST_ADMIN_PASS);
const TEST_SESSION_SECRET = 'test-session-secret-at-least-32-chars-long!';

console.log('Testing Cloudflare runtime with wrangler dev...');

const proc = spawn('npx', [
  'wrangler',
  'dev',
  '--config', 'dist/server/wrangler.json',
  '--port', '8788',
  '--ip', '127.0.0.1',
  '--persist-to', '.wrangler/state',
  '--var', `ADMIN_USERNAME:${TEST_ADMIN_USER}`,
  '--var', `ADMIN_PASSWORD_HASH:${TEST_ADMIN_HASH}`,
  '--var', `SESSION_SECRET:${TEST_SESSION_SECRET}`,
], {
  shell: true,
  stdio: 'pipe',
  env: process.env,
});

let serverReady = false;
let logOutput = '';

proc.stdout.on('data', (d) => {
  const text = d.toString();
  logOutput += text;
  if (text.includes('Ready on') || text.includes('http://127.0.0.1:8788') || text.includes('127.0.0.1:8788')) {
    serverReady = true;
  }
});

proc.stderr.on('data', (d) => {
  logOutput += d.toString();
});

let passes = 0;
let fails = 0;

function assert(cond, name, details = '') {
  if (cond) {
    console.log(`PASS: ${name}`);
    passes++;
  } else {
    console.error(`FAIL: ${name} - ${details}`);
    fails++;
  }
}

async function runRuntimeVerification() {
  const startTime = Date.now();
  while (!serverReady && Date.now() - startTime < 12000) {
    await new Promise((r) => setTimeout(r, 500));
  }

  if (!serverReady) {
    console.error('Cloudflare runtime failed to start in time.\n' + logOutput);
    proc.kill();
    return false;
  }

  console.log('Cloudflare runtime server is ready! Executing runtime verification tests...\n');

  try {
    const origin = 'http://127.0.0.1:8788';

    // 1. Static public page
    const homeRes = await fetch(`${origin}/`);
    assert(homeRes.status === 200, 'Runtime 1: Static homepage / returns 200 OK');

    const projectsRes = await fetch(`${origin}/projects/`);
    assert(projectsRes.status === 200, 'Runtime 2: Static /projects/ returns 200 OK');

    // 2. Unauthenticated admin page redirect
    const adminUnauth = await fetch(`${origin}/admin/`, { redirect: 'manual' });
    assert(adminUnauth.status === 302, 'Runtime 3: Unauthenticated /admin/ returns 302 redirect');
    assert(adminUnauth.headers.get('location') === '/admin/login/', 'Runtime 4: Redirects to /admin/login/');

    // 3. Admin login page accessible
    const loginPage = await fetch(`${origin}/admin/login/`);
    assert(loginPage.status === 200, 'Runtime 5: /admin/login/ renders login page (200 OK)');
    const loginHtml = await loginPage.text();
    assert(loginHtml.includes('TaskBridge') && loginHtml.includes('Admin Login'), 'Runtime 6: Login page contains TaskBridge Admin branding');

    // 4. Invalid credentials rejected
    const badLoginRes = await fetch(`${origin}/api/admin/login`, {
      method: 'POST',
      headers: {
        'Origin': origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: TEST_ADMIN_USER, password: 'WrongPassword!' }),
    });
    assert(badLoginRes.status === 401, 'Runtime 7: Invalid password returns HTTP 401');

    // 5. Valid login succeeds and sets development cookie (tb_session) on 127.0.0.1
    const goodLoginRes = await fetch(`${origin}/api/admin/login`, {
      method: 'POST',
      headers: {
        'Origin': origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: TEST_ADMIN_USER, password: TEST_ADMIN_PASS }),
    });
    assert(goodLoginRes.status === 200, 'Runtime 8: Valid credentials return HTTP 200');

    const setCookie = goodLoginRes.headers.get('set-cookie') || '';
    assert(setCookie.startsWith('tb_session='), 'Runtime 9: Local runtime sets tb_session cookie');
    assert(!setCookie.includes('__Host-'), 'Runtime 10: Local HTTP runtime does not use __Host- prefix');

    // Extract session cookie for subsequent requests
    const sessionCookie = setCookie.split(';')[0];

    // 6. Access protected /admin/ with session cookie
    const adminAuth = await fetch(`${origin}/admin/`, {
      headers: {
        'Cookie': sessionCookie,
      },
    });
    assert(adminAuth.status === 200, 'Runtime 11: Authenticated request to /admin/ returns 200 OK');
    const adminHtml = await adminAuth.text();
    assert(adminHtml.includes('Admin Dashboard') && adminHtml.includes('TaskBridge'), 'Runtime 12: Admin dashboard renders for authenticated session');

    // 7. Access /admin/editor/ with session cookie
    const editorAuth = await fetch(`${origin}/admin/editor/`, {
      headers: {
        'Cookie': sessionCookie,
      },
    });
    assert(editorAuth.status === 200, 'Runtime 13: Authenticated request to /admin/editor/ returns 200 OK');
    const editorHtml = await editorAuth.text();
    assert(editorHtml.includes('Create New Opportunity'), 'Runtime 14: Editor page renders create form');

    // 8. D1 API - Stats
    const statsRes = await fetch(`${origin}/api/admin/stats/`, {
      headers: {
        'Cookie': sessionCookie,
      },
    });
    assert(statsRes.status === 200, 'Runtime 15: GET /api/admin/stats/ returns 200 OK');
    const statsJson = await statsRes.json();
    assert(statsJson.success === true && typeof statsJson.stats?.total === 'number', 'Runtime 16: Stats endpoint returns total number');

    // 9. D1 API - Create Opportunity via POST
    const createOppRes = await fetch(`${origin}/api/admin/listings/`, {
      method: 'POST',
      headers: {
        'Origin': origin,
        'Content-Type': 'application/json',
        'Cookie': sessionCookie,
      },
      body: JSON.stringify({
        name: 'Runtime Test Specialist',
        slug: 'runtime-test-specialist',
        url: 'https://work.example.com/jobs/runtime-test',
        platform: 'TestPlatform',
        category: 'coding',
        status: 'open',
        linkType: 'direct',
        skills: 'TypeScript, Cloudflare',
      }),
    });
    assert(createOppRes.status === 201, 'Runtime 17: POST /api/admin/listings/ returns HTTP 201 Created');
    const createOppJson = await createOppRes.json();
    assert(createOppJson.listing?.slug === 'runtime-test-specialist', 'Runtime 18: Created listing has correct slug');
    assert(createOppJson.deployHook?.status === 'not_configured', 'Runtime 19: Deploy hook status is not_configured when unconfigured');
    assert(createOppJson.message === 'Saved. Automatic publishing not configured.', 'Runtime 20: User feedback correctly indicates publishing not configured');
    assert(!JSON.stringify(createOppJson).includes('secret'), 'Runtime 21: Response payload never contains secret tokens');
    const createdId = createOppJson.listing.id;

    // 10. D1 API - Get Single Opportunity
    const getSingleRes = await fetch(`${origin}/api/admin/listings/${createdId}/`, {
      headers: {
        'Cookie': sessionCookie,
      },
    });
    assert(getSingleRes.status === 200, 'Runtime 22: GET /api/admin/listings/:id/ returns 200 OK');

    // 11. D1 API - Update Opportunity (Close it)
    const updateOppRes = await fetch(`${origin}/api/admin/listings/${createdId}/`, {
      method: 'PUT',
      headers: {
        'Origin': origin,
        'Content-Type': 'application/json',
        'Cookie': sessionCookie,
      },
      body: JSON.stringify({
        ...createOppJson.listing,
        status: 'closed',
      }),
    });
    assert(updateOppRes.status === 200, 'Runtime 23: PUT /api/admin/listings/:id/ updates status');
    const updateJson = await updateOppRes.json();
    assert(updateJson.listing.status === 'closed' && updateJson.listing.closed_at !== null, 'Runtime 24: Status closed sets closed_at');
    assert(updateJson.deployHook?.status === 'not_configured', 'Runtime 25: Update returns not_configured deploy hook status');

    // 12. D1 API - Delete Opportunity
    const deleteOppRes = await fetch(`${origin}/api/admin/listings/${createdId}/`, {
      method: 'DELETE',
      headers: {
        'Origin': origin,
        'Cookie': sessionCookie,
      },
    });
    assert(deleteOppRes.status === 200, 'Runtime 26: DELETE /api/admin/listings/:id/ returns 200 OK');
    const deleteOppJson = await deleteOppRes.json();
    assert(deleteOppJson.message === 'Deleted. Automatic publishing not configured.', 'Runtime 27: Delete returns correct not configured message');

    // 13. Cleanup API endpoint verification
    const unauthCleanupRes = await fetch(`${origin}/api/admin/cleanup/`, {
      method: 'POST',
      headers: { 'Origin': origin },
    });
    assert(unauthCleanupRes.status === 401, 'Runtime 28: Unauthenticated POST /api/admin/cleanup/ returns HTTP 401');

    const authCleanupRes = await fetch(`${origin}/api/admin/cleanup/`, {
      method: 'POST',
      headers: {
        'Origin': origin,
        'Cookie': sessionCookie,
      },
    });
    assert(authCleanupRes.status === 200, 'Runtime 29: Authenticated POST /api/admin/cleanup/ returns HTTP 200 OK');
    const cleanupJson = await authCleanupRes.json();
    assert(cleanupJson.success === true && typeof cleanupJson.deletedCount === 'number', 'Runtime 30: Cleanup endpoint returns valid purge contract');

    // 14. CSRF validation on API endpoints
    const csrfBlockedRes = await fetch(`${origin}/api/admin/logout/`, {
      method: 'POST',
      headers: {
        'Origin': 'https://evil-attacker.example',
        'Cookie': sessionCookie,
      },
    });
    assert(csrfBlockedRes.status === 403, 'Runtime 31: Foreign Origin rejected with HTTP 403 CSRF block');

    // 15. Logout clears cookie
    const logoutRes = await fetch(`${origin}/api/admin/logout/`, {
      method: 'POST',
      headers: {
        'Origin': origin,
        'Accept': 'application/json',
        'Cookie': sessionCookie,
      },
    });
    assert(logoutRes.status === 200, 'Runtime 32: Logout endpoint returns HTTP 200');
    const logoutCookie = logoutRes.headers.get('set-cookie') || '';
    assert(logoutCookie.includes('tb_session=;'), 'Runtime 33: Logout clears tb_session cookie');
    assert(logoutCookie.includes('Max-Age=0'), 'Runtime 34: Logout cookie sets Max-Age=0');

    proc.kill();
    return fails === 0;
  } catch (err) {
    console.error('Runtime verification check threw error:', err);
    proc.kill();
    return false;
  }
}

runRuntimeVerification().then((success) => {
  console.log(`\n=== Cloudflare Runtime Verification: ${passes} passed, ${fails} failed ===`);
  process.exit(success ? 0 : 1);
});

