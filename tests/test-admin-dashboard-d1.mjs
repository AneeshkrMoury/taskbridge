/**
 * TaskBridge — Admin Dashboard & Opportunity Management Test Suite
 *
 * Tests all D1 CRUD operations, validations, status transitions, retention rules,
 * search/filter capabilities, and API endpoints.
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSqliteD1Adapter,
  setGlobalTestDb,
  getOpportunityStats,
  listOpportunities,
  getOpportunityById,
  getOpportunityBySlug,
  createOpportunity,
  updateOpportunity,
  deleteOpportunity,
  isSlugUnique,
  generateSlug,
  opportunityInputSchema,
} from '../src/lib/db.ts';

import {
  createSessionToken,
  hashPassword,
} from '../src/lib/auth.ts';

import { handleAdminMiddleware } from '../src/lib/middleware-handler.ts';

import * as statsApi from '../src/pages/api/admin/stats.ts';
import * as listingsApi from '../src/pages/api/admin/listings/index.ts';
import * as singleListingApi from '../src/pages/api/admin/listings/[id].ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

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

console.log('=== TaskBridge Admin Dashboard & Opportunity Management Test Suite ===\n');

// 1. Initialize in-memory SQLite with the exact schema migration
const rawSqlite = new DatabaseSync(':memory:');
const migrationSql = fs.readFileSync(
  path.join(PROJECT_ROOT, 'migrations', '0001_initial_listings_schema.sql'),
  'utf8'
);
rawSqlite.exec(migrationSql);
const db = createSqliteD1Adapter(rawSqlite);
setGlobalTestDb(db);

const FAKE_USER = 'admin';
const FAKE_SECRET = 'test-secret-at-least-32-chars-long-secure!';
process.env.ADMIN_USERNAME = FAKE_USER;
process.env.SESSION_SECRET = FAKE_SECRET;

// -------------------------------------------------------------
// Test 1: Initial Stats on Empty Database
// -------------------------------------------------------------
try {
  const initialStats = await getOpportunityStats(db);
  assert(initialStats.total === 0, 'Test 1.1: Initial total count is 0');
  assert(initialStats.open === 0, 'Test 1.2: Initial open count is 0');
  assert(initialStats.draft === 0, 'Test 1.3: Initial draft count is 0');
  assert(initialStats.closed === 0, 'Test 1.4: Initial closed count is 0');
  assert(initialStats.expired === 0, 'Test 1.5: Initial expired count is 0');
} catch (err) {
  assert(false, 'Test 1: Initial stats threw error', err.message);
}

// -------------------------------------------------------------
// Test 2: Auto-Generate Slug
// -------------------------------------------------------------
try {
  const generated = generateSlug('AI Benchmark & Red-Teaming Specialist (US & Remote)');
  assert(generated === 'ai-benchmark-red-teaming-specialist-us-remote', 'Test 2.1: generateSlug creates clean hyphenated lowercase slug');
} catch (err) {
  assert(false, 'Test 2: Slug generation threw error', err.message);
}

// -------------------------------------------------------------
// Test 3: Create Draft Opportunity (Skills, JSON, Defaults)
// -------------------------------------------------------------
let draftOpportunityId = null;
try {
  const draftInput = opportunityInputSchema.parse({
    name: 'Turing Generalist Rater',
    slug: 'turing-generalist-rater',
    url: '', // Allowed for draft
    description: 'Evaluating frontier models across diverse subjects.',
    platform: 'Turing',
    category: 'ai-training',
    skills: ['Python', 'English Proficiency', 'Critical Reasoning'],
    eligibility: 'Global',
    workType: 'Remote, Flexible',
    experience: 'None required',
    payment: '$25 - $40 / hr',
    postedDate: '2026-11-20',
    verifiedDate: '2026-11-20',
    status: 'draft',
    linkType: 'direct',
    featured: false,
    favicon: '/favicon.svg',
  });

  const created = await createOpportunity(db, draftInput);
  draftOpportunityId = created.id;

  assert(created.id > 0, 'Test 3.1: Opportunity inserted with auto-increment ID');
  assert(created.status === 'draft', 'Test 3.2: Status is draft');
  assert(created.slug === 'turing-generalist-rater', 'Test 3.3: Slug saved correctly');
  assert(Array.isArray(created.skills) && created.skills.length === 3, 'Test 3.4: Skills parsed back as array');
  assert(created.skills[0] === 'Python', 'Test 3.5: First skill matches Python');
  assert(created.closed_at === null, 'Test 3.6: closed_at is NULL for draft');

  // Verify raw SQLite column is stored as JSON text
  const rawRow = rawSqlite.prepare('SELECT skills FROM listings WHERE id = ?').get(created.id);
  assert(typeof rawRow.skills === 'string' && rawRow.skills.startsWith('['), 'Test 3.7: Skills stored as JSON string in D1');
} catch (err) {
  assert(false, 'Test 3: Create draft threw error', err.message);
}

// -------------------------------------------------------------
// Test 4: Enforce Slug Uniqueness
// -------------------------------------------------------------
try {
  let threwUniqueError = false;
  try {
    await createOpportunity(db, {
      name: 'Duplicate Slug Attempt',
      slug: 'turing-generalist-rater', // Already taken
      description: '',
      platform: 'Other',
      category: 'coding',
      skills: [],
      eligibility: '',
      workType: '',
      experience: '',
      payment: '',
      postedDate: null,
      verifiedDate: null,
      status: 'draft',
      linkType: 'direct',
      featured: false,
      favicon: '',
    });
  } catch (err) {
    threwUniqueError = err.message.includes('already in use');
  }
  assert(threwUniqueError, 'Test 4.1: Duplicate slug rejected with clear error');
} catch (err) {
  assert(false, 'Test 4: Slug uniqueness check threw error', err.message);
}

// -------------------------------------------------------------
// Test 5: Validation - Invalid Application URL & Required URL for Published
// -------------------------------------------------------------
try {
  // 5.1: Malformed URL rejected
  const malformedUrlParse = opportunityInputSchema.safeParse({
    name: 'Invalid URL Test',
    slug: 'invalid-url-test',
    url: 'not-a-valid-url',
    status: 'draft',
  });
  assert(!malformedUrlParse.success, 'Test 5.1: Malformed URL rejected by schema');

  // 5.2: Open status without URL rejected
  const openWithoutUrlParse = opportunityInputSchema.safeParse({
    name: 'Open Without URL',
    slug: 'open-without-url',
    url: '',
    status: 'open',
  });
  assert(!openWithoutUrlParse.success, 'Test 5.2: Open status without application URL rejected');
} catch (err) {
  assert(false, 'Test 5: URL validation check threw error', err.message);
}

// -------------------------------------------------------------
// Test 6: Validation - Invalid Dates
// -------------------------------------------------------------
try {
  const badDateParse = opportunityInputSchema.safeParse({
    name: 'Bad Date Test',
    slug: 'bad-date-test',
    status: 'draft',
    postedDate: '2026-02-31', // Invalid calendar date
  });
  assert(!badDateParse.success, 'Test 6.1: Non-existent calendar date rejected');

  const badFormatParse = opportunityInputSchema.safeParse({
    name: 'Bad Format Test',
    slug: 'bad-format-test',
    status: 'draft',
    postedDate: '20-11-2026', // Wrong pattern
  });
  assert(!badFormatParse.success, 'Test 6.2: Non-standard date pattern rejected');
} catch (err) {
  assert(false, 'Test 6: Date validation check threw error', err.message);
}

// -------------------------------------------------------------
// Test 7: Publish Opportunity (Draft -> Open)
// -------------------------------------------------------------
try {
  const updatedToOpen = await updateOpportunity(db, draftOpportunityId, {
    name: 'Turing Generalist Rater',
    slug: 'turing-generalist-rater',
    url: 'https://work.turing.com/r/RZNqKaacco',
    description: 'Evaluating frontier models across diverse subjects.',
    platform: 'Turing',
    category: 'ai-training',
    skills: ['Python', 'English Proficiency', 'Critical Reasoning'],
    eligibility: 'Global',
    workType: 'Remote, Flexible',
    experience: 'None required',
    payment: '$25 - $40 / hr',
    postedDate: '2026-11-20',
    verifiedDate: '2026-11-20',
    status: 'open',
    linkType: 'referral',
    featured: true,
    favicon: '/favicon.svg',
  });

  assert(updatedToOpen.status === 'open', 'Test 7.1: Status updated to open');
  assert(updatedToOpen.url === 'https://work.turing.com/r/RZNqKaacco', 'Test 7.2: Application URL saved');
  assert(updatedToOpen.linkType === 'referral', 'Test 7.3: Link type updated to referral');
  assert(updatedToOpen.featured === true, 'Test 7.4: Featured flag set to true');
  assert(updatedToOpen.closed_at === null, 'Test 7.5: closed_at remains NULL for open');
} catch (err) {
  assert(false, 'Test 7: Publish opportunity check threw error', err.message);
}

// -------------------------------------------------------------
// Test 8: Close Opportunity (Sets closed_at)
// -------------------------------------------------------------
try {
  const closedRecord = await updateOpportunity(db, draftOpportunityId, {
    name: 'Turing Generalist Rater',
    slug: 'turing-generalist-rater',
    url: 'https://work.turing.com/r/RZNqKaacco',
    description: 'Evaluating frontier models across diverse subjects.',
    platform: 'Turing',
    category: 'ai-training',
    skills: ['Python', 'English Proficiency'],
    eligibility: 'Global',
    workType: 'Remote, Flexible',
    experience: 'None required',
    payment: '$25 - $40 / hr',
    postedDate: '2026-11-20',
    verifiedDate: '2026-11-20',
    status: 'closed',
    linkType: 'referral',
    featured: false,
    favicon: '/favicon.svg',
  });

  assert(closedRecord.status === 'closed', 'Test 8.1: Status is closed');
  assert(typeof closedRecord.closed_at === 'string' && closedRecord.closed_at.length > 0, 'Test 8.2: closed_at timestamp is automatically set');
} catch (err) {
  assert(false, 'Test 8: Close opportunity check threw error', err.message);
}

// -------------------------------------------------------------
// Test 9: Reopen Opportunity (Clears closed_at)
// -------------------------------------------------------------
try {
  const reopenedRecord = await updateOpportunity(db, draftOpportunityId, {
    name: 'Turing Generalist Rater',
    slug: 'turing-generalist-rater',
    url: 'https://work.turing.com/r/RZNqKaacco',
    description: 'Evaluating frontier models across diverse subjects.',
    platform: 'Turing',
    category: 'ai-training',
    skills: ['Python', 'English Proficiency'],
    eligibility: 'Global',
    workType: 'Remote, Flexible',
    experience: 'None required',
    payment: '$25 - $40 / hr',
    postedDate: '2026-11-20',
    verifiedDate: '2026-11-20',
    status: 'open',
    linkType: 'referral',
    featured: false,
    favicon: '/favicon.svg',
  });

  assert(reopenedRecord.status === 'open', 'Test 9.1: Status is open again');
  assert(reopenedRecord.closed_at === null, 'Test 9.2: closed_at timestamp is cleared to NULL');
} catch (err) {
  assert(false, 'Test 9: Reopen opportunity check threw error', err.message);
}

// -------------------------------------------------------------
// Test 10: Search and Filtering
// -------------------------------------------------------------
try {
  // Insert 2 more opportunities for rich filtering
  await createOpportunity(db, {
    name: 'Mercor Anesthesiologist',
    slug: 'mercor-anesthesiologist-opp',
    url: 'https://work.mercor.com/jobs/sample',
    description: 'Medical evaluation for clinical AI benchmark.',
    platform: 'Mercor',
    category: 'expert-projects',
    skills: ['Anesthesiology', 'Medicine'],
    eligibility: 'US Board Certified',
    workType: 'Remote Contract',
    experience: '5+ years',
    payment: '$120 - $180 / hr',
    postedDate: '2026-11-19',
    verifiedDate: '2026-11-19',
    status: 'open',
    linkType: 'direct',
    featured: false,
    favicon: '',
  });

  await createOpportunity(db, {
    name: 'Micro1 Python Specialist',
    slug: 'micro1-python-specialist',
    url: '',
    description: 'Python algorithm design for LLM training.',
    platform: 'micro1',
    category: 'coding',
    skills: ['Python', 'Algorithms'],
    eligibility: 'Global',
    workType: 'Remote',
    experience: '3+ years',
    payment: '$45 - $60 / hr',
    postedDate: '2026-11-18',
    verifiedDate: '2026-11-18',
    status: 'draft',
    linkType: 'direct',
    featured: false,
    favicon: '',
  });

  // 10.1: Search by platform
  const searchTuring = await listOpportunities(db, { search: 'Turing' });
  assert(searchTuring.listings.length === 1 && searchTuring.listings[0].platform === 'Turing', 'Test 10.1: Search by platform returns matching record');

  // 10.2: Filter by status
  const filterDraft = await listOpportunities(db, { status: 'draft' });
  assert(filterDraft.listings.length === 1 && filterDraft.listings[0].slug === 'micro1-python-specialist', 'Test 10.2: Filter by status returns only draft');

  // 10.3: Filter by category
  const filterExpert = await listOpportunities(db, { category: 'expert-projects' });
  assert(filterExpert.listings.length === 1 && filterExpert.listings[0].name === 'Mercor Anesthesiologist', 'Test 10.3: Filter by category returns expert-projects record');

  // 10.4: Combined filter
  const filterBoth = await listOpportunities(db, { category: 'ai-training', status: 'open' });
  assert(filterBoth.listings.length === 1 && filterBoth.listings[0].slug === 'turing-generalist-rater', 'Test 10.4: Combined category and status filter works');

  // 10.5: Pagination
  const page1 = await listOpportunities(db, { limit: 2, page: 1 });
  assert(page1.listings.length === 2, 'Test 10.5: Page 1 respects limit of 2');
  assert(page1.pagination.total === 3, 'Test 10.6: Total count is 3');
  assert(page1.pagination.totalPages === 2, 'Test 10.7: Total pages is 2');
} catch (err) {
  assert(false, 'Test 10: Search and filter check threw error', err.message);
}

// -------------------------------------------------------------
// Test 11: Summary Stats Match D1 Data
// -------------------------------------------------------------
try {
  const currentStats = await getOpportunityStats(db);
  assert(currentStats.total === 3, 'Test 11.1: Total opportunities is 3');
  assert(currentStats.open === 2, 'Test 11.2: Open opportunities is 2');
  assert(currentStats.draft === 1, 'Test 11.3: Draft opportunities is 1');
  assert(currentStats.closed === 0, 'Test 11.4: Closed opportunities is 0');
} catch (err) {
  assert(false, 'Test 11: Stats match check threw error', err.message);
}

// -------------------------------------------------------------
// Test 12: Delete Opportunity
// -------------------------------------------------------------
try {
  const toDelete = await getOpportunityBySlug(db, 'micro1-python-specialist');
  const deleteRes = await deleteOpportunity(db, toDelete.id);
  assert(deleteRes.success === true, 'Test 12.1: Delete returns success');

  const afterDelete = await getOpportunityById(db, toDelete.id);
  assert(afterDelete === null, 'Test 12.2: Opportunity is removed from D1 storage');

  const postDeleteStats = await getOpportunityStats(db);
  assert(postDeleteStats.total === 2, 'Test 12.3: Total count decreased to 2 after deletion');
} catch (err) {
  assert(false, 'Test 12: Delete opportunity check threw error', err.message);
}

// -------------------------------------------------------------
// Test 13: Protected API Endpoints via HTTP Handler
// -------------------------------------------------------------
try {
  // Test GET /api/admin/stats endpoint
  const statsReq = new Request('https://example.com/api/admin/stats');
  const statsRes = await statsApi.GET({ request: statsReq, locals: { DB: db } });
  assert(statsRes.status === 200, 'Test 13.1: GET /api/admin/stats returns HTTP 200');
  const statsJson = await statsRes.json();
  assert(statsJson.success === true && statsJson.stats.total === 2, 'Test 13.2: Stats API returns correct total');

  // Test GET /api/admin/listings endpoint
  const listReq = new Request('https://example.com/api/admin/listings/?limit=10');
  const listRes = await listingsApi.GET({
    request: listReq,
    url: new URL('https://example.com/api/admin/listings/?limit=10'),
    locals: { DB: db },
  });
  assert(listRes.status === 200, 'Test 13.3: GET /api/admin/listings returns HTTP 200');
  const listJson = await listRes.json();
  assert(listJson.listings.length === 2, 'Test 13.4: Listings API returns 2 listings');

  // Test POST /api/admin/listings endpoint
  const newPostReq = new Request('https://example.com/api/admin/listings/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'API Created Opportunity',
      slug: 'api-created-opportunity',
      url: 'https://work.example.com/jobs/123',
      platform: 'Example Platform',
      category: 'coding',
      status: 'open',
      linkType: 'direct',
      skills: 'JavaScript, TypeScript',
    }),
  });
  const postRes = await listingsApi.POST({
    request: newPostReq,
    locals: { DB: db },
  });
  assert(postRes.status === 201, 'Test 13.5: POST /api/admin/listings returns HTTP 201 Created');
  const postJson = await postRes.json();
  assert(postJson.listing.slug === 'api-created-opportunity', 'Test 13.6: Created listing returned in response');

  // Test GET /api/admin/listings/[id]
  const singleReq = new Request(`https://example.com/api/admin/listings/${postJson.listing.id}`);
  const singleRes = await singleListingApi.GET({
    request: singleReq,
    params: { id: String(postJson.listing.id) },
    locals: { DB: db },
  });
  assert(singleRes.status === 200, 'Test 13.7: GET /api/admin/listings/:id returns HTTP 200');

  // Test PUT /api/admin/listings/[id]
  const putReq = new Request(`https://example.com/api/admin/listings/${postJson.listing.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...postJson.listing,
      name: 'API Created Opportunity Updated',
    }),
  });
  const putRes = await singleListingApi.PUT({
    request: putReq,
    params: { id: String(postJson.listing.id) },
    locals: { DB: db },
  });
  assert(putRes.status === 200, 'Test 13.8: PUT /api/admin/listings/:id returns HTTP 200');
  const putJson = await putRes.json();
  assert(putJson.listing.name === 'API Created Opportunity Updated', 'Test 13.9: Name updated successfully');

  // Test DELETE /api/admin/listings/[id]
  const delReq = new Request(`https://example.com/api/admin/listings/${postJson.listing.id}`, {
    method: 'DELETE',
  });
  const delRes = await singleListingApi.DELETE({
    request: delReq,
    params: { id: String(postJson.listing.id) },
    locals: { DB: db },
  });
  assert(delRes.status === 200, 'Test 13.10: DELETE /api/admin/listings/:id returns HTTP 200');
} catch (err) {
  assert(false, 'Test 13: API route check threw error', err.message);
}

// -------------------------------------------------------------
// Test 14: Middleware Route Protection and CSRF
// -------------------------------------------------------------
try {
  // Helper to run middleware
  async function runMw(urlStr, method = 'GET', headers = {}, cookies = '') {
    const url = new URL(urlStr);
    const reqHeaders = new Headers(headers);
    if (cookies) reqHeaders.set('cookie', cookies);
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
      return new Response('OK', { status: 200 });
    };
    const response = await handleAdminMiddleware(context, next);
    return { response, nextCalled, redirectedTo };
  }

  // 14.1: Unauthenticated request to /admin/editor/ is redirected to login
  const editorUnauth = await runMw('https://example.com/admin/editor/');
  assert(!editorUnauth.nextCalled, 'Test 14.1: Unauthenticated access to /admin/editor/ blocked');
  assert(editorUnauth.response.status === 302, 'Test 14.2: Redirects unauthenticated access with 302');
  assert(editorUnauth.redirectedTo === '/admin/login/', 'Test 14.3: Redirect target is /admin/login/');

  // 14.2: Unauthenticated request to /api/admin/listings is rejected with 401
  const apiUnauth = await runMw('https://example.com/api/admin/listings');
  assert(apiUnauth.response.status === 401, 'Test 14.4: Unauthenticated API call returns HTTP 401');

  // 14.3: State-changing POST to /api/admin/listings without matching origin rejected with 403
  const token = await createSessionToken(FAKE_USER, FAKE_SECRET, 604800);
  const cookie = `__Host-tb_session=${token}`;
  const badOriginRes = await runMw(
    'https://example.com/api/admin/listings',
    'POST',
    { 'Origin': 'https://evil.com', 'Content-Type': 'application/json' },
    cookie
  );
  assert(badOriginRes.response.status === 403, 'Test 14.5: CSRF blocks foreign origin on API POST');

  // 14.4: Authenticated request with valid origin passes
  const goodOriginRes = await runMw(
    'https://example.com/api/admin/listings',
    'POST',
    { 'Origin': 'https://example.com', 'Content-Type': 'application/json' },
    cookie
  );
  assert(goodOriginRes.nextCalled === true, 'Test 14.6: Authenticated request with valid origin passes middleware');
} catch (err) {
  assert(false, 'Test 14: Middleware protection check threw error', err.message);
}

// -------------------------------------------------------------
// Test 15: All 10 Sample JSON Files Remain Intact and Unpublished
// -------------------------------------------------------------
try {
  const sampleFiles = fs.readdirSync(path.join(PROJECT_ROOT, 'src', 'content', 'listings'))
    .filter(f => f.endsWith('.json'));

  assert(sampleFiles.length === 10, 'Test 15.1: Exactly 10 sample listing files exist');

  let allDraft = true;
  for (const f of sampleFiles) {
    const content = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'content', 'listings', f), 'utf8'));
    if (content.status !== 'draft') allDraft = false;
  }
  assert(allDraft, 'Test 15.2: All 10 sample listings remain with status = draft');
} catch (err) {
  assert(false, 'Test 15: Sample JSON preservation check threw error', err.message);
}

console.log(`\n=== Test Suite Results: ${passes} passed, ${fails} failed ===`);
if (fails > 0) {
  process.exit(1);
}
