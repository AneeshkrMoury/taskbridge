/**
 * TaskBridge — Section 3, Coding Task 2: Admin Authentication & Security Test Suite
 *
 * Runs all 13 verification tests required by the task specification.
 */

import {
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  buildSessionCookieHeader,
  buildClearCookieHeader,
  extractSessionToken,
  verifyCsrf,
  isProductionEnv,
} from '../src/lib/auth.ts';
import { handleAdminMiddleware } from '../src/lib/middleware-handler.ts';

let passes = 0;
let fails = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    console.log(`PASS: ${testName}`);
    passes++;
  } else {
    console.error(`FAIL: ${testName} - ${details}`);
    fails++;
  }
}

console.log('=== TaskBridge Admin Authentication & Security Test Suite ===\n');

const FAKE_SECRET = 'fake-test-session-secret-32-chars-long-abc123';
const FAKE_USER = 'testadmin';
const FAKE_PASSWORD = 'CorrectHorseBatteryStaple123!';

// Generate test password hash
const FAKE_HASH = await hashPassword(FAKE_PASSWORD);

// Set test environment variables
process.env.ADMIN_USERNAME = FAKE_USER;
process.env.ADMIN_PASSWORD_HASH = FAKE_HASH;
process.env.SESSION_SECRET = FAKE_SECRET;

// -------------------------------------------------------------
// Test 1: Valid Login Succeeds
// -------------------------------------------------------------
try {
  const isMatch = await verifyPassword(FAKE_PASSWORD, FAKE_HASH);
  assert(isMatch === true, 'Test 1.1: verifyPassword returns true for correct password');

  const token = await createSessionToken(FAKE_USER, FAKE_SECRET);
  assert(typeof token === 'string' && token.includes('.'), 'Test 1.2: Session token created successfully upon valid login');
} catch (err) {
  assert(false, 'Test 1: Valid login check threw error', err.message);
}

// -------------------------------------------------------------
// Test 2: Invalid Username/Password is Rejected
// -------------------------------------------------------------
try {
  const wrongPasswordMatch = await verifyPassword('WrongPassword123!', FAKE_HASH);
  assert(wrongPasswordMatch === false, 'Test 2.1: Invalid password rejected');

  const emptyMatch = await verifyPassword('', FAKE_HASH);
  assert(emptyMatch === false, 'Test 2.2: Empty password rejected');

  const malformedHashMatch = await verifyPassword(FAKE_PASSWORD, 'not-a-valid-hash');
  assert(malformedHashMatch === false, 'Test 2.3: Malformed hash string handled safely');
} catch (err) {
  assert(false, 'Test 2: Invalid credential check threw error', err.message);
}

// -------------------------------------------------------------
// Test 3: Session Cookie Has Required Security Attributes
// -------------------------------------------------------------
try {
  // Test production cookie (Secure HTTPS)
  const prodCookie = buildSessionCookieHeader('sample-token', true, 604800);
  assert(prodCookie.startsWith('__Host-tb_session=sample-token'), 'Test 3.1: Production cookie uses __Host- prefix');
  assert(prodCookie.includes('Path=/'), 'Test 3.2: Cookie specifies Path=/');
  assert(prodCookie.includes('HttpOnly'), 'Test 3.3: Cookie specifies HttpOnly');
  assert(prodCookie.includes('SameSite=Strict'), 'Test 3.4: Cookie specifies SameSite=Strict');
  assert(prodCookie.includes('Secure'), 'Test 3.5: Cookie specifies Secure');
  assert(prodCookie.includes('Max-Age=604800'), 'Test 3.6: Cookie specifies 7-day Max-Age');
  assert(!prodCookie.includes('Domain='), 'Test 3.7: __Host- cookie has no Domain attribute per specification');

  // Test local dev cookie (HTTP)
  const devCookie = buildSessionCookieHeader('sample-token', false, 604800);
  assert(devCookie.startsWith('tb_session=sample-token'), 'Test 3.8: Local dev cookie uses tb_session without __Host- for HTTP compatibility');
} catch (err) {
  assert(false, 'Test 3: Cookie attributes check threw error', err.message);
}

// -------------------------------------------------------------
// Test 4: Valid Session is Accepted
// -------------------------------------------------------------
try {
  const validToken = await createSessionToken(FAKE_USER, FAKE_SECRET, 604800);
  const result = await verifySessionToken(validToken, FAKE_SECRET, FAKE_USER);
  assert(result.valid === true, 'Test 4.1: Valid session token accepted');
  assert(result.username === FAKE_USER, 'Test 4.2: Authenticated username correctly extracted from token');
} catch (err) {
  assert(false, 'Test 4: Valid session check threw error', err.message);
}

// -------------------------------------------------------------
// Test 5: Expired Session is Rejected
// -------------------------------------------------------------
try {
  // Create token with negative maxAge to simulate expiration
  const expiredToken = await createSessionToken(FAKE_USER, FAKE_SECRET, -60);
  const result = await verifySessionToken(expiredToken, FAKE_SECRET, FAKE_USER);
  assert(result.valid === false, 'Test 5.1: Expired session token rejected');
  assert(result.error === 'session_expired', 'Test 5.2: Error code accurately indicates session_expired');
} catch (err) {
  assert(false, 'Test 5: Expired session check threw error', err.message);
}

// -------------------------------------------------------------
// Test 6: Invalid or Modified Session Signature is Rejected
// -------------------------------------------------------------
try {
  const validToken = await createSessionToken(FAKE_USER, FAKE_SECRET, 604800);
  const [payload, signature] = validToken.split('.');

  // Tamper with signature
  const lastChar = signature.slice(-1);
  const tamperedSig = signature.slice(0, -1) + (lastChar === 'a' ? 'b' : 'a');
  const tamperedToken = `${payload}.${tamperedSig}`;

  const sigResult = await verifySessionToken(tamperedToken, FAKE_SECRET);
  assert(sigResult.valid === false, 'Test 6.1: Modified signature is rejected');
  assert(sigResult.error === 'signature_mismatch', 'Test 6.2: Reason indicates signature_mismatch');

  // Tamper with payload
  const tamperedPayload = payload.slice(0, -2) + 'aa';
  const payloadResult = await verifySessionToken(`${tamperedPayload}.${signature}`, FAKE_SECRET);
  assert(payloadResult.valid === false, 'Test 6.3: Modified payload is rejected');
} catch (err) {
  assert(false, 'Test 6: Signature tampering check threw error', err.message);
}

// -------------------------------------------------------------
// Test 7: Logout Clears the Session
// -------------------------------------------------------------
try {
  const clearCookieProd = buildClearCookieHeader(true);
  assert(clearCookieProd.includes('__Host-tb_session='), 'Test 7.1: Clear cookie targets __Host-tb_session in prod');
  assert(clearCookieProd.includes('Max-Age=0'), 'Test 7.2: Clear cookie sets Max-Age=0');
  assert(clearCookieProd.includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'), 'Test 7.3: Clear cookie sets past Expires date');

  const clearCookieDev = buildClearCookieHeader(false);
  assert(clearCookieDev.includes('tb_session='), 'Test 7.4: Clear cookie targets tb_session in dev');
} catch (err) {
  assert(false, 'Test 7: Logout cookie check threw error', err.message);
}

// -------------------------------------------------------------
// Helper for testing Middleware requests
// -------------------------------------------------------------
async function runMiddleware(urlStr, method = 'GET', headers = {}, cookies = '') {
  const url = new URL(urlStr);
  const reqHeaders = new Headers(headers);
  if (cookies) {
    reqHeaders.set('cookie', cookies);
  }

  const request = new Request(url, { method, headers: reqHeaders });
  let nextCalled = false;
  let redirectedTo = null;

  const context = {
    url,
    request,
    locals: {},
    redirect: (path, status = 302) => {
      redirectedTo = path;
      return new Response(null, { status, headers: { Location: path } });
    },
  };

  const next = async () => {
    nextCalled = true;
    return new Response('NEXT_OK', { status: 200 });
  };

  const response = await handleAdminMiddleware(context, next);
  return { response, nextCalled, redirectedTo, locals: context.locals };
}

// -------------------------------------------------------------
// Test 8: Unauthenticated /admin/* Requests are Blocked
// -------------------------------------------------------------
try {
  const { response, redirectedTo, nextCalled } = await runMiddleware('https://example.com/admin/');
  assert(!nextCalled, 'Test 8.1: next() is NOT called for unauthenticated /admin/');
  assert(response.status === 302, 'Test 8.2: Returns 302 redirect for unauthenticated page');
  assert(redirectedTo === '/admin/login/', 'Test 8.3: Redirects specifically to /admin/login/');
} catch (err) {
  assert(false, 'Test 8: Unauthenticated page check threw error', err.message);
}

// -------------------------------------------------------------
// Test 9: Unauthenticated /api/admin/* Requests are Blocked
// -------------------------------------------------------------
try {
  const { response, nextCalled } = await runMiddleware('https://example.com/api/admin/listings');
  assert(!nextCalled, 'Test 9.1: next() is NOT called for unauthenticated /api/admin/*');
  assert(response.status === 401, 'Test 9.2: API returns HTTP 401 Unauthorized');
  const body = await response.json();
  assert(body.error && body.error.includes('Unauthorized'), 'Test 9.3: API returns JSON error object');
} catch (err) {
  assert(false, 'Test 9: Unauthenticated API check threw error', err.message);
}

// -------------------------------------------------------------
// Test 10: Login Endpoint Remains Accessible
// -------------------------------------------------------------
try {
  const loginPageRes = await runMiddleware('https://example.com/admin/login/');
  assert(loginPageRes.nextCalled === true, 'Test 10.1: Unauthenticated GET /admin/login/ passes through to login page');

  const loginApiRes = await runMiddleware(
    'https://example.com/api/admin/login',
    'POST',
    { 'origin': 'https://example.com', 'content-type': 'application/json' }
  );
  assert(loginApiRes.nextCalled === true, 'Test 10.2: POST /api/admin/login passes through middleware to handler');
} catch (err) {
  assert(false, 'Test 10: Login accessibility check threw error', err.message);
}

// -------------------------------------------------------------
// Test 11: State-Changing Requests Without Valid Origin/CSRF are Rejected
// -------------------------------------------------------------
try {
  // Test with invalid origin
  const badOriginRes = await runMiddleware(
    'https://example.com/api/admin/login',
    'POST',
    { 'origin': 'https://malicious-attacker.com', 'content-type': 'application/json' }
  );
  assert(badOriginRes.response.status === 403, 'Test 11.1: State-changing POST with foreign origin rejected with HTTP 403');

  // Test with missing origin and referer on POST
  const noOriginRes = await runMiddleware(
    'https://example.com/api/admin/login',
    'POST',
    { 'content-type': 'application/json' }
  );
  assert(noOriginRes.response.status === 403, 'Test 11.2: State-changing POST with missing Origin/Referer rejected with HTTP 403');

  // Test with matching origin
  const goodOriginRes = await runMiddleware(
    'https://example.com/api/admin/login',
    'POST',
    { 'origin': 'https://example.com', 'content-type': 'application/json' }
  );
  assert(goodOriginRes.nextCalled === true, 'Test 11.3: State-changing POST with valid matching Origin passes CSRF validation');
} catch (err) {
  assert(false, 'Test 11: CSRF check threw error', err.message);
}

// -------------------------------------------------------------
// Test 12: Public Website Routes Remain Accessible
// -------------------------------------------------------------
try {
  const homeRes = await runMiddleware('https://example.com/');
  assert(homeRes.nextCalled === true, 'Test 12.1: Public Homepage / passes through middleware unconditionally');

  const projectsRes = await runMiddleware('https://example.com/projects/');
  assert(projectsRes.nextCalled === true, 'Test 12.2: Public /projects/ passes through unconditionally');

  const categoryRes = await runMiddleware('https://example.com/c/coding/');
  assert(categoryRes.nextCalled === true, 'Test 12.3: Public Category /c/coding/ passes through unconditionally');

  const searchRes = await runMiddleware('https://example.com/search/');
  assert(searchRes.nextCalled === true, 'Test 12.4: Public /search/ passes through unconditionally');
} catch (err) {
  assert(false, 'Test 12: Public route check threw error', err.message);
}

// -------------------------------------------------------------
// Test 13: Authenticated Request to /admin/ and /api/admin/
// -------------------------------------------------------------
try {
  const authToken = await createSessionToken(FAKE_USER, FAKE_SECRET, 604800);
  const cookieHeader = `__Host-tb_session=${authToken}`;

  const authPageRes = await runMiddleware('https://example.com/admin/', 'GET', {}, cookieHeader);
  assert(authPageRes.nextCalled === true, 'Test 13.1: Authenticated request to /admin/ passes through');
  assert(authPageRes.locals.adminUser === FAKE_USER, 'Test 13.2: Authenticated user placed in request locals');

  const authApiRes = await runMiddleware(
    'https://example.com/api/admin/test',
    'POST',
    { 'origin': 'https://example.com' },
    cookieHeader
  );
  assert(authApiRes.nextCalled === true, 'Test 13.3: Authenticated state-changing API request passes through');
} catch (err) {
  assert(false, 'Test 13: Authenticated request check threw error', err.message);
}

// -------------------------------------------------------------
// Test 14: Strict Cookie Environment Separation (Task 2.1)
// -------------------------------------------------------------
try {
  const testToken = 'mock-valid-token-payload-12345';

  // 14.1: Production environment token extraction
  const prodCookieHeaderOnlyDev = `tb_session=${testToken}`;
  const prodExtractDev = extractSessionToken(prodCookieHeaderOnlyDev, true);
  assert(prodExtractDev === null, 'Test 14.1: In production mode, tb_session is strictly rejected');

  const prodCookieHeaderHost = `__Host-tb_session=${testToken}`;
  const prodExtractHost = extractSessionToken(prodCookieHeaderHost, true);
  assert(prodExtractHost === testToken, 'Test 14.2: In production mode, __Host-tb_session is accepted');

  const prodCookieHeaderBoth = `tb_session=bad_token; __Host-tb_session=${testToken}`;
  const prodExtractBoth = extractSessionToken(prodCookieHeaderBoth, true);
  assert(prodExtractBoth === testToken, 'Test 14.3: In production mode with both cookies, only __Host-tb_session is accepted');

  // 14.2: Local development environment token extraction
  const devCookieHeaderHost = `__Host-tb_session=${testToken}`;
  const devExtractHost = extractSessionToken(devCookieHeaderHost, false);
  assert(devExtractHost === null, 'Test 14.4: In dev mode, __Host-tb_session is strictly rejected');

  const devCookieHeaderDev = `tb_session=${testToken}`;
  const devExtractDev = extractSessionToken(devCookieHeaderDev, false);
  assert(devExtractDev === testToken, 'Test 14.5: In dev mode, tb_session is accepted');

  // 14.3: isProductionEnv detection helper
  assert(isProductionEnv('https://taskbridge.pages.dev/admin/') === true, 'Test 14.6: isProductionEnv returns true for external HTTPS URL');
  assert(isProductionEnv('http://localhost:4321/admin/') === false, 'Test 14.7: isProductionEnv returns false for localhost URL');
  assert(isProductionEnv('http://127.0.0.1:8788/admin/') === false, 'Test 14.8: isProductionEnv returns false for 127.0.0.1 preview URL');

  // 14.4: Middleware rejects development cookie in production context
  const authToken = await createSessionToken(FAKE_USER, FAKE_SECRET, 604800);
  const prodWithDevCookie = await runMiddleware(
    'https://example.com/admin/',
    'GET',
    {},
    `tb_session=${authToken}`
  );
  assert(!prodWithDevCookie.nextCalled, 'Test 14.9: Production request with tb_session is blocked');
  assert(prodWithDevCookie.response.status === 302, 'Test 14.10: Production request with tb_session redirects to login');

  // 14.5: Middleware accepts __Host- cookie in production context
  const prodWithHostCookie = await runMiddleware(
    'https://example.com/admin/',
    'GET',
    {},
    `__Host-tb_session=${authToken}`
  );
  assert(prodWithHostCookie.nextCalled === true, 'Test 14.11: Production request with __Host-tb_session is accepted');

  // 14.6: Middleware rejects __Host- cookie in local dev context
  const devWithHostCookie = await runMiddleware(
    'http://localhost:4321/admin/',
    'GET',
    {},
    `__Host-tb_session=${authToken}`
  );
  assert(!devWithHostCookie.nextCalled, 'Test 14.12: Dev request with __Host-tb_session is blocked');
  assert(devWithHostCookie.response.status === 302, 'Test 14.13: Dev request with __Host-tb_session redirects to login');

  // 14.7: Middleware accepts tb_session cookie in local dev context
  const devWithDevCookie = await runMiddleware(
    'http://localhost:4321/admin/',
    'GET',
    {},
    `tb_session=${authToken}`
  );
  assert(devWithDevCookie.nextCalled === true, 'Test 14.14: Dev request with tb_session is accepted');

  // 14.8: Dynamic password hashing and verification
  const dynamicPassword = 'AnotherSecretPassword99!';
  const dynamicHash = await hashPassword(dynamicPassword);
  assert(dynamicHash.startsWith('pbkdf2$sha256$100000$'), 'Test 14.15: Generated hash format contains pbkdf2$sha256$100000$');
  const dynamicVerified = await verifyPassword(dynamicPassword, dynamicHash);
  assert(dynamicVerified === true, 'Test 14.16: Generated hash verifies candidate password');
  const dynamicWrong = await verifyPassword('IncorrectPassword!', dynamicHash);
  assert(dynamicWrong === false, 'Test 14.17: Generated hash fails incorrect candidate password');

  // 14.9: Workers Free plan work factor (25,000 iterations for <10ms CPU limit)
  const freePlanHash = await hashPassword(dynamicPassword, undefined, 25000);
  assert(freePlanHash.startsWith('pbkdf2$sha256$25000$'), 'Test 14.18: 25k iteration hash formatted as pbkdf2$sha256$25000$');
  const freeVerified = await verifyPassword(dynamicPassword, freePlanHash);
  assert(freeVerified === true, 'Test 14.19: 25k iteration hash verifies candidate password');
  const freeWrong = await verifyPassword('IncorrectPassword!', freePlanHash);
  assert(freeWrong === false, 'Test 14.20: 25k iteration hash fails incorrect candidate password');
} catch (err) {
  assert(false, 'Test 14: Strict cookie separation check threw error', err.message);
}

console.log(`\n=== Test Suite Results: ${passes} passed, ${fails} failed ===`);
if (fails > 0) {
  process.exit(1);
}
