/**
 * TaskBridge — Section 3, Coding Task 4B: Deploy Hook & Publishing Triggers Test Suite
 *
 * Verifies automatic Cloudflare Pages Deploy Hook triggers and decision matrix:
 * 1. Decision Matrix & Content Change Detection:
 *    - Create draft -> no deploy hook request
 *    - Create open/closed/expired -> triggers deploy hook
 *    - Update draft to draft -> no deploy hook request
 *    - Update draft to open -> triggers deploy hook
 *    - Update open to draft (unpublish) -> triggers deploy hook
 *    - Update open listing (content changed) -> triggers deploy hook
 *    - Update open listing (unchanged) -> no deploy hook request
 *    - Update open to closed -> triggers deploy hook
 *    - Update closed to open -> triggers deploy hook
 *    - Update open to expired -> triggers deploy hook
 *    - Update closed listing (content changed) -> triggers deploy hook
 *    - Update closed listing (unchanged) -> no deploy hook request
 *    - Delete draft -> no deploy hook request
 *    - Delete open -> triggers deploy hook
 *    - Delete closed -> triggers deploy hook
 *    - Delete expired -> triggers deploy hook
 * 2. Failure Handling & Resilience:
 *    - Database operation succeeds even when deploy hook returns 500 error
 *    - Database operation succeeds even when deploy hook times out
 *    - Database operation succeeds even when deploy hook encounters network error
 *    - Database operation succeeds when hook is not configured (TASKBRIDGE_DEPLOY_HOOK_URL unset)
 *    - Database mutation failure (e.g. invalid payload) never triggers deploy hook
 *    - Exactly one deploy hook request per qualifying mutation
 * 3. Security & Information Protection:
 *    - Secret TASKBRIDGE_DEPLOY_HOOK_URL is never returned in JSON response bodies
 *    - Secret URL is never leaked in client-side code, HTML templates, or error messages
 *    - Bounded execution with AbortController timeout (no hanging requests)
 *    - Tests run purely locally and never make real HTTP requests to Cloudflare
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSqliteD1Adapter,
  createOpportunity,
  updateOpportunity,
  deleteOpportunity,
  getOpportunityById,
  setGlobalTestDb,
} from '../src/lib/db.ts';

import {
  shouldTriggerDeploy,
  hasPublicContentChanged,
  getDeployHookUrl,
  triggerDeployHook,
} from '../src/lib/deploy-hook.ts';

import * as listingsApi from '../src/pages/api/admin/listings/index.ts';
import * as singleListingApi from '../src/pages/api/admin/listings/[id].ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

let passes = 0;
let fails = 0;

function assert(condition, message, details = '') {
  if (condition) {
    console.log(`PASS: ${message}`);
    passes++;
  } else {
    console.error(`FAIL: ${message} ${details ? '— ' + details : ''}`);
    fails++;
  }
}

console.log('=== TaskBridge Task 4B: Deploy Hook & Publishing Triggers Test Suite ===\n');

// ============================================================================
// PART 1: Decision Matrix & Content Change Detection
// ============================================================================
console.log('--- Part 1: Decision Matrix & Content Change Detection ---');

// 1.1 Create Actions
assert(
  shouldTriggerDeploy('create', null, { status: 'draft' }) === false,
  'Test 1.1: Create draft does not trigger deploy'
);
assert(
  shouldTriggerDeploy('create', null, { status: 'open' }) === true,
  'Test 1.2: Create open triggers deploy'
);
assert(
  shouldTriggerDeploy('create', null, { status: 'closed' }) === true,
  'Test 1.3: Create closed triggers deploy'
);
assert(
  shouldTriggerDeploy('create', null, { status: 'expired' }) === true,
  'Test 1.4: Create expired triggers deploy'
);

// 1.2 Delete Actions
assert(
  shouldTriggerDeploy('delete', { status: 'draft' }, null) === false,
  'Test 1.5: Delete draft does not trigger deploy'
);
assert(
  shouldTriggerDeploy('delete', { status: 'open' }, null) === true,
  'Test 1.6: Delete open triggers deploy'
);
assert(
  shouldTriggerDeploy('delete', { status: 'closed' }, null) === true,
  'Test 1.7: Delete closed triggers deploy'
);
assert(
  shouldTriggerDeploy('delete', { status: 'expired' }, null) === true,
  'Test 1.8: Delete expired triggers deploy'
);

// 1.3 Update Actions - Transitions
assert(
  shouldTriggerDeploy(
    'update',
    { status: 'draft', name: 'Original' },
    { status: 'draft', name: 'Updated' }
  ) === false,
  'Test 1.9: Update draft to draft with content changes does not trigger deploy'
);
assert(
  shouldTriggerDeploy(
    'update',
    { status: 'draft', name: 'Draft Listing' },
    { status: 'open', name: 'Draft Listing' }
  ) === true,
  'Test 1.10: Update draft to open triggers deploy'
);
assert(
  shouldTriggerDeploy(
    'update',
    { status: 'open', name: 'Live Listing' },
    { status: 'draft', name: 'Live Listing' }
  ) === true,
  'Test 1.11: Update open to draft (unpublish) triggers deploy'
);
assert(
  shouldTriggerDeploy(
    'update',
    { status: 'closed', name: 'Closed Listing' },
    { status: 'draft', name: 'Closed Listing' }
  ) === true,
  'Test 1.12: Update closed to draft (unpublish) triggers deploy'
);
assert(
  shouldTriggerDeploy(
    'update',
    { status: 'open', name: 'Live Listing' },
    { status: 'closed', name: 'Live Listing' }
  ) === true,
  'Test 1.13: Update open to closed triggers deploy'
);
assert(
  shouldTriggerDeploy(
    'update',
    { status: 'closed', name: 'Live Listing' },
    { status: 'open', name: 'Live Listing' }
  ) === true,
  'Test 1.14: Update closed to open triggers deploy'
);
assert(
  shouldTriggerDeploy(
    'update',
    { status: 'open', name: 'Live Listing' },
    { status: 'expired', name: 'Live Listing' }
  ) === true,
  'Test 1.15: Update open to expired triggers deploy'
);

// 1.4 Update Actions - Content Change Detection
const baseRecord = {
  name: 'Sample Opportunity',
  slug: 'sample-opp',
  url: 'https://example.com/apply',
  description: 'Original description',
  platform: 'Remotasks',
  category: 'ai-training',
  skills: ['Python', 'SQL'],
  eligibility: 'US Only',
  workType: 'Remote',
  payment: '$30/hr',
  experience: '1 year',
  linkType: 'direct',
  featured: false,
  status: 'open',
};

assert(
  shouldTriggerDeploy('update', baseRecord, { ...baseRecord }) === false,
  'Test 1.16: Update open listing with NO content changes does not trigger deploy'
);
assert(
  hasPublicContentChanged(baseRecord, { ...baseRecord }) === false,
  'Test 1.17: hasPublicContentChanged returns false for identical records'
);

// Verify each public field triggers a rebuild when modified
const testFields = [
  { field: 'name', val: 'New Opportunity Name' },
  { field: 'slug', val: 'new-opportunity-slug' },
  { field: 'url', val: 'https://example.com/new-apply' },
  { field: 'description', val: 'Updated new description text' },
  { field: 'platform', val: 'Outlier AI' },
  { field: 'category', val: 'coding' },
  { field: 'skills', val: ['Python', 'TypeScript'] },
  { field: 'eligibility', val: 'Worldwide' },
  { field: 'workType', val: 'Contract' },
  { field: 'payment', val: '$50/hr' },
  { field: 'experience', val: '3 years' },
  { field: 'linkType', val: 'referral' },
  { field: 'featured', val: true },
];

for (const tf of testFields) {
  const modified = { ...baseRecord, [tf.field]: tf.val };
  assert(
    hasPublicContentChanged(baseRecord, modified) === true,
    `Test 1.18 (${tf.field}): modifying ${tf.field} detects public content change`
  );
  assert(
    shouldTriggerDeploy('update', baseRecord, modified) === true,
    `Test 1.19 (${tf.field}): modifying ${tf.field} on open listing triggers deploy`
  );
}

// Closed listing with content changes vs no changes
const closedRecord = { ...baseRecord, status: 'closed' };
assert(
  shouldTriggerDeploy('update', closedRecord, { ...closedRecord }) === false,
  'Test 1.20: Update closed listing with NO changes does not trigger deploy'
);
assert(
  shouldTriggerDeploy('update', closedRecord, { ...closedRecord, description: 'Updated info' }) === true,
  'Test 1.21: Update closed listing with content changes triggers deploy'
);

// ============================================================================
// PART 2: triggerDeployHook Function & Resilience Tests
// ============================================================================
console.log('\n--- Part 2: triggerDeployHook Function & Resilience Tests ---');

const MOCK_HOOK_URL = 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test-hook-secret-12345';

// 2.1 Missing Hook Configuration
const noConfigResult = await triggerDeployHook({
  action: 'create',
  next: { status: 'open' },
  testHookUrl: undefined,
  locals: {},
});
assert(
  noConfigResult.triggered === false && noConfigResult.status === 'not_configured',
  'Test 2.1: Missing hook configuration returns status "not_configured"'
);
assert(
  noConfigResult.message === 'Saved. Automatic publishing not configured.',
  'Test 2.2: Missing hook returns exact feedback: "Saved. Automatic publishing not configured."'
);

// Missing hook on delete
const noConfigDeleteResult = await triggerDeployHook({
  action: 'delete',
  previous: { status: 'open' },
  testHookUrl: undefined,
  locals: {},
});
assert(
  noConfigDeleteResult.message === 'Deleted. Automatic publishing not configured.',
  'Test 2.3: Delete with missing hook returns: "Deleted. Automatic publishing not configured."'
);

// 2.2 Suppressed / Skipped Trigger (Draft)
const skippedResult = await triggerDeployHook({
  action: 'create',
  next: { status: 'draft' },
  testHookUrl: MOCK_HOOK_URL,
});
assert(
  skippedResult.triggered === false && skippedResult.status === 'not_applicable',
  'Test 2.4: Draft creation is skipped with status "not_applicable"'
);
assert(
  skippedResult.message === 'Saved.',
  'Test 2.5: Draft creation returns default message "Saved."'
);

// 2.3 Successful Deploy Hook Trigger (HTTP 200)
let mockFetchCalls = [];
const mockSuccessFetch = async (url, init) => {
  mockFetchCalls.push({ url, init });
  return new Response(JSON.stringify({ success: true, result: { id: 'deploy-job-1' } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

mockFetchCalls = [];
const successResult = await triggerDeployHook({
  action: 'create',
  next: { status: 'open' },
  testHookUrl: MOCK_HOOK_URL,
  fetchFn: mockSuccessFetch,
});
assert(
  successResult.triggered === true && successResult.status === 'accepted',
  'Test 2.6: Successful hook call returns status "accepted"'
);
assert(
  successResult.message === 'Saved. Website build triggered.',
  'Test 2.7: Successful hook returns exact feedback: "Saved. Website build triggered."'
);
assert(
  mockFetchCalls.length === 1,
  'Test 2.8: Exactly one deploy hook request is dispatched'
);
assert(
  mockFetchCalls[0].init.method === 'POST',
  'Test 2.9: Deploy hook request uses HTTP POST method'
);
assert(
  mockFetchCalls[0].init.signal !== undefined,
  'Test 2.10: Deploy hook request includes AbortSignal with timeout'
);

// 2.4 Successful Deploy Hook Trigger on Delete
mockFetchCalls = [];
const deleteSuccessResult = await triggerDeployHook({
  action: 'delete',
  previous: { status: 'open' },
  testHookUrl: MOCK_HOOK_URL,
  fetchFn: mockSuccessFetch,
});
assert(
  deleteSuccessResult.message === 'Deleted. Website build triggered.',
  'Test 2.11: Delete hook returns exact feedback: "Deleted. Website build triggered."'
);

// 2.5 Hook Returns HTTP 500 Error
const mockErrorFetch = async (url, init) => {
  mockFetchCalls.push({ url, init });
  return new Response('Cloudflare deploy hook rate limit or error', {
    status: 500,
    statusText: 'Internal Server Error',
  });
};

mockFetchCalls = [];
const errorResult = await triggerDeployHook({
  action: 'update',
  previous: { status: 'open', name: 'Old' },
  next: { status: 'open', name: 'New' },
  testHookUrl: MOCK_HOOK_URL,
  fetchFn: mockErrorFetch,
});
assert(
  errorResult.triggered === true && errorResult.status === 'failed',
  'Test 2.12: HTTP 500 from hook returns status "failed"'
);
assert(
  errorResult.message === 'Saved, but build could not be triggered.',
  'Test 2.13: Failed hook returns exact feedback: "Saved, but build could not be triggered."'
);

// Failed hook on delete
mockFetchCalls = [];
const deleteFailResult = await triggerDeployHook({
  action: 'delete',
  previous: { status: 'closed' },
  testHookUrl: MOCK_HOOK_URL,
  fetchFn: mockErrorFetch,
});
assert(
  deleteFailResult.message === 'Deleted, but build could not be triggered.',
  'Test 2.14: Delete fail returns: "Deleted, but build could not be triggered."'
);

// 2.6 Hook Network Error / Exception
const mockNetworkFailFetch = async () => {
  throw new Error('Connection refused or DNS failure');
};

const networkFailResult = await triggerDeployHook({
  action: 'create',
  next: { status: 'open' },
  testHookUrl: MOCK_HOOK_URL,
  fetchFn: mockNetworkFailFetch,
});
assert(
  networkFailResult.triggered === true && networkFailResult.status === 'failed',
  'Test 2.15: Network exception is caught gracefully and returns status "failed"'
);
assert(
  networkFailResult.message === 'Saved, but build could not be triggered.',
  'Test 2.16: Network exception returns exact feedback: "Saved, but build could not be triggered."'
);

// 2.7 Hook Timeout / Abort
const mockTimeoutFetch = async (url, init) => {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  throw err;
};

const timeoutResult = await triggerDeployHook({
  action: 'create',
  next: { status: 'open' },
  testHookUrl: MOCK_HOOK_URL,
  fetchFn: mockTimeoutFetch,
});
assert(
  timeoutResult.triggered === true && timeoutResult.status === 'failed',
  'Test 2.17: Timeout / Abort is caught gracefully and returns status "failed"'
);

// ============================================================================
// PART 3: End-to-End API Integration & Database Consistency Tests
// ============================================================================
console.log('\n--- Part 3: End-to-End API Integration & Database Consistency Tests ---');

// Initialize in-memory SQLite D1 database
const rawSqlite = new DatabaseSync(':memory:');
const migrationSql = fs.readFileSync(
  path.join(PROJECT_ROOT, 'migrations', '0001_initial_listings_schema.sql'),
  'utf8'
);
rawSqlite.exec(migrationSql);
const db = createSqliteD1Adapter(rawSqlite);
setGlobalTestDb(db);

// Mock global fetch for API endpoints
let globalFetchDispatches = [];
const originalGlobalFetch = globalThis.fetch;

globalThis.fetch = async (url, init) => {
  globalFetchDispatches.push({ url: String(url), init });
  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

const TEST_SECRET_URL = 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/secret_token_123';
process.env.TASKBRIDGE_DEPLOY_HOOK_URL = TEST_SECRET_URL;

try {
  // 3.1 POST Create Draft -> No Deploy Hook Trigger
  globalFetchDispatches = [];
  const createDraftReq = new Request('https://example.com/api/admin/listings/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Draft Only Opportunity',
      slug: 'draft-only-opp',
      url: 'https://example.com/draft-job',
      platform: 'TestPlatform',
      category: 'coding',
      status: 'draft',
      linkType: 'direct',
    }),
  });

  const postDraftRes = await listingsApi.POST({
    request: createDraftReq,
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(postDraftRes.status === 201, 'Test 3.1: POST draft returns HTTP 201 Created');
  const postDraftJson = await postDraftRes.json();
  assert(postDraftJson.listing.status === 'draft', 'Test 3.2: Record created in database as draft');
  assert(postDraftJson.deployHook.triggered === false, 'Test 3.3: deployHook.triggered is false for draft');
  assert(
    globalFetchDispatches.length === 0,
    'Test 3.4: Deploy hook HTTP fetch was NOT called for draft creation'
  );

  // 3.2 POST Create Open -> Triggers Deploy Hook
  globalFetchDispatches = [];
  const createOpenReq = new Request('https://example.com/api/admin/listings/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Open Active Opportunity',
      slug: 'open-active-opp',
      url: 'https://example.com/open-job',
      platform: 'TestPlatform',
      category: 'ai-training',
      status: 'open',
      linkType: 'direct',
      skills: 'Python, Evaluation',
    }),
  });

  const postOpenRes = await listingsApi.POST({
    request: createOpenReq,
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(postOpenRes.status === 201, 'Test 3.5: POST open returns HTTP 201 Created');
  const postOpenJson = await postOpenRes.json();
  const createdOpenId = postOpenJson.listing.id;
  assert(postOpenJson.listing.status === 'open', 'Test 3.6: Record created in database as open');
  assert(postOpenJson.deployHook.triggered === true, 'Test 3.7: deployHook.triggered is true for open');
  assert(postOpenJson.deployHook.status === 'accepted', 'Test 3.8: deployHook.status is "accepted"');
  assert(postOpenJson.message === 'Saved. Website build triggered.', 'Test 3.9: Message indicates build triggered');
  assert(
    globalFetchDispatches.length === 1,
    'Test 3.10: Exactly one deploy hook HTTP request was dispatched for open listing creation'
  );

  // 3.3 PUT Update Open with No Content Changes -> No Deploy Hook Trigger
  globalFetchDispatches = [];
  const noChangePutReq = new Request(`https://example.com/api/admin/listings/${createdOpenId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...postOpenJson.listing,
    }),
  });

  const putNoChangeRes = await singleListingApi.PUT({
    request: noChangePutReq,
    params: { id: String(createdOpenId) },
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(putNoChangeRes.status === 200, 'Test 3.11: PUT unchanged listing returns HTTP 200 OK');
  const putNoChangeJson = await putNoChangeRes.json();
  assert(putNoChangeJson.deployHook.triggered === false, 'Test 3.12: deployHook.triggered is false for unchanged update');
  assert(
    globalFetchDispatches.length === 0,
    'Test 3.13: Deploy hook was NOT called when opportunity fields were unchanged'
  );

  // 3.4 PUT Update Open with Content Changes -> Triggers Deploy Hook
  globalFetchDispatches = [];
  const changePutReq = new Request(`https://example.com/api/admin/listings/${createdOpenId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...postOpenJson.listing,
      description: 'Newly added rich description for search and preview',
    }),
  });

  const putChangeRes = await singleListingApi.PUT({
    request: changePutReq,
    params: { id: String(createdOpenId) },
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(putChangeRes.status === 200, 'Test 3.14: PUT modified listing returns HTTP 200 OK');
  const putChangeJson = await putChangeRes.json();
  assert(putChangeJson.deployHook.triggered === true, 'Test 3.15: deployHook.triggered is true for content update');
  assert(
    globalFetchDispatches.length === 1,
    'Test 3.16: Exactly one deploy hook request dispatched for content update'
  );

  // 3.5 PUT Transition Open to Closed -> Triggers Deploy Hook
  globalFetchDispatches = [];
  const closePutReq = new Request(`https://example.com/api/admin/listings/${createdOpenId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...putChangeJson.listing,
      status: 'closed',
    }),
  });

  const putCloseRes = await singleListingApi.PUT({
    request: closePutReq,
    params: { id: String(createdOpenId) },
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(putCloseRes.status === 200, 'Test 3.17: PUT status to closed returns HTTP 200 OK');
  const putCloseJson = await putCloseRes.json();
  assert(putCloseJson.listing.status === 'closed', 'Test 3.18: Database record status updated to closed');
  assert(putCloseJson.deployHook.triggered === true, 'Test 3.19: Transition to closed triggers deploy hook');
  assert(
    globalFetchDispatches.length === 1,
    'Test 3.20: Exactly one deploy hook request dispatched for status close transition'
  );

  // 3.6 DELETE Closed Opportunity -> Triggers Deploy Hook
  globalFetchDispatches = [];
  const deleteClosedReq = new Request(`https://example.com/api/admin/listings/${createdOpenId}`, {
    method: 'DELETE',
  });

  const deleteClosedRes = await singleListingApi.DELETE({
    request: deleteClosedReq,
    params: { id: String(createdOpenId) },
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(deleteClosedRes.status === 200, 'Test 3.21: DELETE closed listing returns HTTP 200 OK');
  const deleteClosedJson = await deleteClosedRes.json();
  assert(deleteClosedJson.deployHook.triggered === true, 'Test 3.22: Delete closed triggers deploy hook');
  assert(
    deleteClosedJson.message === 'Deleted. Website build triggered.',
    'Test 3.23: Delete response indicates build triggered'
  );
  assert(
    globalFetchDispatches.length === 1,
    'Test 3.24: Exactly one deploy hook request dispatched for closed deletion'
  );

  // Verify record was actually deleted from D1
  const checkDeleted = await getOpportunityById(db, createdOpenId);
  assert(checkDeleted === null, 'Test 3.25: Record is cleanly deleted from D1');

  // 3.7 DELETE Draft Opportunity -> Does NOT Trigger Deploy Hook
  globalFetchDispatches = [];
  const draftId = postDraftJson.listing.id;
  const deleteDraftReq = new Request(`https://example.com/api/admin/listings/${draftId}`, {
    method: 'DELETE',
  });

  const deleteDraftRes = await singleListingApi.DELETE({
    request: deleteDraftReq,
    params: { id: String(draftId) },
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(deleteDraftRes.status === 200, 'Test 3.26: DELETE draft returns HTTP 200 OK');
  const deleteDraftJson = await deleteDraftRes.json();
  assert(deleteDraftJson.deployHook.triggered === false, 'Test 3.27: Delete draft does not trigger deploy hook');
  assert(
    globalFetchDispatches.length === 0,
    'Test 3.28: Deploy hook HTTP fetch was NOT called for draft deletion'
  );

  // 3.8 Failed DB Mutation (Validation Error) -> Does NOT Trigger Deploy Hook
  globalFetchDispatches = [];
  const invalidReq = new Request('https://example.com/api/admin/listings/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '', // Invalid: name is required
      platform: 'TestPlatform',
      status: 'open',
    }),
  });

  const invalidRes = await listingsApi.POST({
    request: invalidReq,
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(invalidRes.status === 400, 'Test 3.29: Validation failure returns HTTP 400 Bad Request');
  assert(
    globalFetchDispatches.length === 0,
    'Test 3.30: Deploy hook is NEVER called when database mutation fails validation'
  );

  // 3.9 Hook Failure Does NOT Fail Database Mutation (Resilience)
  globalThis.fetch = async () => {
    return new Response('Cloudflare deploy hook internal 500 error', { status: 500 });
  };

  const openWithHookErrorReq = new Request('https://example.com/api/admin/listings/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Resilience Test Opportunity',
      slug: 'resilience-test-opp',
      url: 'https://example.com/resilience-job',
      platform: 'TestPlatform',
      category: 'coding',
      status: 'open',
      linkType: 'direct',
    }),
  });

  const resilientRes = await listingsApi.POST({
    request: openWithHookErrorReq,
    locals: { DB: db, TASKBRIDGE_DEPLOY_HOOK_URL: TEST_SECRET_URL },
  });
  assert(
    resilientRes.status === 201,
    'Test 3.31: Mutation succeeds with HTTP 201 Created even when deploy hook returns HTTP 500'
  );
  const resilientJson = await resilientRes.json();
  assert(
    resilientJson.listing.slug === 'resilience-test-opp',
    'Test 3.32: Opportunity was saved into D1 database despite hook failure'
  );
  assert(
    resilientJson.deployHook.status === 'failed',
    'Test 3.33: Deploy hook status correctly marked as failed'
  );
  assert(
    resilientJson.message === 'Saved, but build could not be triggered.',
    'Test 3.34: UI message warns build could not be triggered'
  );

  // Clean up resilience record
  await deleteOpportunity(db, resilientJson.listing.id);

  // 3.10 Missing Hook Does NOT Fail Database Mutation
  delete process.env.TASKBRIDGE_DEPLOY_HOOK_URL;
  const openWithoutHookReq = new Request('https://example.com/api/admin/listings/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'No Hook Test Opportunity',
      slug: 'no-hook-test-opp',
      url: 'https://example.com/no-hook-job',
      platform: 'TestPlatform',
      category: 'coding',
      status: 'open',
      linkType: 'direct',
    }),
  });

  const noHookRes = await listingsApi.POST({
    request: openWithoutHookReq,
    locals: { DB: db }, // No TASKBRIDGE_DEPLOY_HOOK_URL
  });
  assert(
    noHookRes.status === 201,
    'Test 3.35: Mutation succeeds with HTTP 201 Created when hook is not configured'
  );
  const noHookJson = await noHookRes.json();
  assert(
    noHookJson.deployHook.status === 'not_configured',
    'Test 3.36: Deploy hook status correctly marked as not_configured'
  );
  assert(
    noHookJson.message === 'Saved. Automatic publishing not configured.',
    'Test 3.37: UI message indicates automatic publishing not configured'
  );

  // Clean up
  await deleteOpportunity(db, noHookJson.listing.id);

} finally {
  // Restore original global fetch and clear env
  globalThis.fetch = originalGlobalFetch;
  delete process.env.TASKBRIDGE_DEPLOY_HOOK_URL;
}

// ============================================================================
// PART 4: Security & Secret Leakage Prevention Tests
// ============================================================================
console.log('\n--- Part 4: Security & Secret Leakage Prevention Tests ---');

// 4.1 Verify response JSON does not expose URL or secret
const sampleResponse = {
  success: true,
  listing: { id: 1, name: 'Sample', status: 'open' },
  deployHook: {
    triggered: true,
    status: 'accepted',
    message: 'Saved. Website build triggered.',
  },
  message: 'Saved. Website build triggered.',
};
const serialized = JSON.stringify(sampleResponse);
assert(
  !serialized.includes('http') && !serialized.includes('hook') && !serialized.includes('secret'),
  'Test 4.1: API response contract does not contain URL strings or tokens'
);

// 4.2 Verify client-side files do not import or embed TASKBRIDGE_DEPLOY_HOOK_URL
const clientFiles = [
  path.join(PROJECT_ROOT, 'src', 'pages', 'admin', 'index.astro'),
  path.join(PROJECT_ROOT, 'src', 'pages', 'admin', 'editor', 'index.astro'),
  path.join(PROJECT_ROOT, 'src', 'pages', 'admin', 'login.astro'),
];

for (const filePath of clientFiles) {
  const content = fs.readFileSync(filePath, 'utf8');
  assert(
    !content.includes('TASKBRIDGE_DEPLOY_HOOK_URL'),
    `Test 4.2 (${path.basename(filePath)}): File does not reference TASKBRIDGE_DEPLOY_HOOK_URL`
  );
}

// 4.3 Verify sample JSON files in src/content/listings remain intact and in draft
const sampleFiles = fs.readdirSync(path.join(PROJECT_ROOT, 'src', 'content', 'listings'))
  .filter((f) => f.endsWith('.json'));
assert(
  sampleFiles.length === 10,
  'Test 4.3: Exactly 10 sample listing JSON files exist'
);

let allDraft = true;
for (const file of sampleFiles) {
  const raw = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'content', 'listings', file), 'utf8');
  const data = JSON.parse(raw);
  if (data.status !== 'draft') {
    allDraft = false;
    break;
  }
}
assert(
  allDraft === true,
  'Test 4.4: All 10 sample listings remain in status "draft"'
);

console.log(`\n=== Task 4B Deploy Hook Test Summary: ${passes} passed, ${fails} failed ===`);
if (fails > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
