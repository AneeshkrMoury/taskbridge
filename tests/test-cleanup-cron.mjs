/**
 * TaskBridge — Seven-Day Retention Cleanup & Cron Trigger Test Suite
 *
 * Verifies automatic deletion of closed opportunities from Cloudflare D1
 * after the seven-day retention period:
 * 1. Closed record older than seven days is deleted.
 * 2. Closed record exactly at the seven-day boundary follows documented comparison rule.
 * 3. Recently closed record remains.
 * 4. Draft record remains.
 * 5. Open record remains.
 * 6. Expired record remains.
 * 7. Closed record with NULL closed_at remains.
 * 8. Multiple eligible records are deleted correctly.
 * 9. Cleanup with no eligible records completes successfully.
 * 10. Cleanup does not affect unrelated records.
 * 11. Scheduled handler uses the correct D1 binding.
 * 12. Safe logging without URLs, titles, or PII.
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSqliteD1Adapter,
  purgeExpiredClosedOpportunities,
  getExpiredClosedOpportunities,
  getOpportunityById,
  setGlobalTestDb,
} from '../src/lib/db.ts';

import cleanupWorker, { handleScheduled } from '../workers/cleanup-worker.ts';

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

// Fixed controlled test clock for deterministic boundary testing
const FIXED_CLOCK = new Date('2026-11-20T12:00:00.000Z');
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const EXACT_CUTOFF_ISO = new Date(FIXED_CLOCK.getTime() - SEVEN_DAYS_MS).toISOString(); // 2026-11-13T12:00:00.000Z

function initTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  const migrationSql = fs.readFileSync(
    path.join(PROJECT_ROOT, 'migrations', '0001_initial_listings_schema.sql'),
    'utf8'
  );
  sqlite.exec(migrationSql);
  return { sqlite, db: createSqliteD1Adapter(sqlite) };
}

console.log('=== TaskBridge Seven-Day Retention Cleanup & Cron Test Suite ===\n');
console.log(`Fixed Test Clock:    ${FIXED_CLOCK.toISOString()}`);
console.log(`Exact 7-Day Cutoff:  ${EXACT_CUTOFF_ISO}\n`);

// =========================================================================
// Test Group 1: 7-Day Boundary and Status Isolation Rules
// =========================================================================
console.log('--- Test Group 1: Retention Boundary & Status Isolation ---');

const { sqlite: sq1, db: db1 } = initTestDb();

// Insert representative records around the boundary
const olderThan7Days = new Date(FIXED_CLOCK.getTime() - 8 * 24 * 60 * 60 * 1000).toISOString(); // 8 days ago
const exact7Days = EXACT_CUTOFF_ISO; // Exactly 7 days ago
const recentlyClosed = new Date(FIXED_CLOCK.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(); // 3 days ago

sq1.exec(`
  INSERT INTO listings (id, slug, name, url, status, closed_at) VALUES
    (1, 'closed-old-8d', 'Closed 8 Days Ago', 'https://example.com/1', 'closed', '${olderThan7Days}'),
    (2, 'closed-exact-7d', 'Closed Exactly 7 Days Ago', 'https://example.com/2', 'closed', '${exact7Days}'),
    (3, 'closed-recent-3d', 'Closed 3 Days Ago', 'https://example.com/3', 'closed', '${recentlyClosed}'),
    (4, 'draft-old', 'Draft 8 Days Old', 'https://example.com/4', 'draft', '${olderThan7Days}'),
    (5, 'open-old', 'Open 8 Days Old', 'https://example.com/5', 'open', '${olderThan7Days}'),
    (6, 'expired-old', 'Expired 8 Days Old', 'https://example.com/6', 'expired', '${olderThan7Days}'),
    (7, 'closed-null', 'Closed with NULL closed_at', 'https://example.com/7', 'closed', NULL),
    (8, 'closed-malformed', 'Closed with Corrupt Date', 'https://example.com/8', 'closed', 'invalid-date-string');
`);

// 1. Preview candidates before purge
const candidates = await getExpiredClosedOpportunities(db1, FIXED_CLOCK);
assert(candidates.length === 1, 'Test 1.0: Exactly 1 candidate identified for deletion');
assert(candidates[0]?.id === 1, 'Test 1.0b: Identified candidate is the >7-day closed record');

// Execute cleanup with fixed clock
const purgeResult1 = await purgeExpiredClosedOpportunities(db1, FIXED_CLOCK);

// 1. Closed record older than 7 days is deleted
const rec1 = await getOpportunityById(db1, 1);
assert(rec1 === null, 'Test 1.1: Closed record older than seven days is deleted');
assert(purgeResult1.deletedCount === 1, 'Test 1.1b: Purge result reports exactly 1 record deleted');

// 2. Closed record exactly at 7-day boundary follows documented rule (retained)
const rec2 = await getOpportunityById(db1, 2);
assert(rec2 !== null, 'Test 1.2: Closed record exactly at seven-day boundary remains');

// 3. Recently closed record remains
const rec3 = await getOpportunityById(db1, 3);
assert(rec3 !== null, 'Test 1.3: Recently closed record (3 days ago) remains');

// 4. Draft record remains
const rec4 = await getOpportunityById(db1, 4);
assert(rec4 !== null, 'Test 1.4: Draft record with old timestamp remains');

// 5. Open record remains
const rec5 = await getOpportunityById(db1, 5);
assert(rec5 !== null, 'Test 1.5: Open record with old timestamp remains');

// 6. Expired record remains
const rec6 = await getOpportunityById(db1, 6);
assert(rec6 !== null, 'Test 1.6: Expired record with old timestamp remains');

// 7. Closed record with NULL closed_at remains
const rec7 = await getOpportunityById(db1, 7);
assert(rec7 !== null, 'Test 1.7: Closed record with NULL closed_at remains');

// 8. Closed record with malformed closed_at string remains safely
const rec8 = await getOpportunityById(db1, 8);
assert(rec8 !== null, 'Test 1.8: Closed record with malformed closed_at remains safely');

// =========================================================================
// Test Group 2: Multiple Eligible Records & Idempotence
// =========================================================================
console.log('\n--- Test Group 2: Multiple Records & Idempotence ---');

const { sqlite: sq2, db: db2 } = initTestDb();

const d9 = new Date(FIXED_CLOCK.getTime() - 9 * 24 * 60 * 60 * 1000).toISOString();
const d14 = new Date(FIXED_CLOCK.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();
const d30 = new Date(FIXED_CLOCK.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

sq2.exec(`
  INSERT INTO listings (id, slug, name, url, status, closed_at) VALUES
    (10, 'closed-9d', 'Closed 9 Days', 'https://example.com/10', 'closed', '${d9}'),
    (11, 'closed-14d', 'Closed 14 Days', 'https://example.com/11', 'closed', '${d14}'),
    (12, 'closed-30d', 'Closed 30 Days', 'https://example.com/12', 'closed', '${d30}'),
    (13, 'active-open', 'Active Open Job', 'https://example.com/13', 'open', NULL),
    (14, 'active-draft', 'Active Draft Job', 'https://example.com/14', 'draft', NULL);
`);

// 8. Multiple eligible records deleted correctly
const purgeResult2 = await purgeExpiredClosedOpportunities(db2, FIXED_CLOCK);
assert(purgeResult2.deletedCount === 3, 'Test 2.1: Multiple eligible records (3) are deleted correctly');
assert(await getOpportunityById(db2, 10) === null, 'Test 2.1a: 9-day record deleted');
assert(await getOpportunityById(db2, 11) === null, 'Test 2.1b: 14-day record deleted');
assert(await getOpportunityById(db2, 12) === null, 'Test 2.1c: 30-day record deleted');

// 10. Cleanup does not affect unrelated records
const openRec = await getOpportunityById(db2, 13);
const draftRec = await getOpportunityById(db2, 14);
assert(openRec !== null && openRec.status === 'open', 'Test 2.2: Unrelated open record unaffected');
assert(draftRec !== null && draftRec.status === 'draft', 'Test 2.3: Unrelated draft record unaffected');

// 9. Cleanup with no eligible records completes successfully
const purgeResult3 = await purgeExpiredClosedOpportunities(db2, FIXED_CLOCK);
assert(purgeResult3.success === true, 'Test 2.4: Empty cleanup returns success');
assert(purgeResult3.deletedCount === 0, 'Test 2.5: Empty cleanup deletedCount is 0');

// =========================================================================
// Test Group 3: Scheduled Handler Integration (`workers/cleanup-worker.ts`)
// =========================================================================
console.log('\n--- Test Group 3: Scheduled Worker Handler Integration ---');

const { sqlite: sq3, db: db3 } = initTestDb();

// Insert 2 records older than 7 days
sq3.exec(`
  INSERT INTO listings (id, slug, name, url, status, closed_at) VALUES
    (20, 'worker-test-1', 'Worker Test 1', 'https://example.com/20', 'closed', '${d9}'),
    (21, 'worker-test-2', 'Worker Test 2', 'https://example.com/21', 'closed', '${d14}');
`);

// 11. Scheduled handler uses the correct D1 binding
const simulatedEvent = {
  cron: '0 * * * *',
  type: 'scheduled',
  scheduledTime: FIXED_CLOCK.getTime(),
};

const workerResult = await handleScheduled(simulatedEvent, { DB: db3 });
assert(workerResult.success === true, 'Test 3.1: handleScheduled executes successfully with D1 binding');
assert(workerResult.deletedCount === 2, 'Test 3.2: handleScheduled deletes matching records via D1');
assert(await getOpportunityById(db3, 20) === null, 'Test 3.2a: Worker deleted first record');
assert(await getOpportunityById(db3, 21) === null, 'Test 3.2b: Worker deleted second record');

// Test missing DB binding throws descriptive error
let missingDbThrew = false;
try {
  await handleScheduled(simulatedEvent, {});
} catch (err) {
  missingDbThrew = true;
  assert(err.message.includes('Missing required D1 database binding'), 'Test 3.3: Missing DB binding throws clear error');
}
assert(missingDbThrew, 'Test 3.3b: handleScheduled rejected missing DB environment');

// Test default.scheduled export with ctx.waitUntil
let waitUntilCalled = false;
const mockCtx = {
  waitUntil(promise) {
    waitUntilCalled = true;
    return promise;
  },
  passThroughOnException() {},
};

await cleanupWorker.scheduled(simulatedEvent, { DB: db3 }, mockCtx);
assert(waitUntilCalled, 'Test 3.4: cleanupWorker.scheduled delegates to ctx.waitUntil');

// Test default.fetch health check and HTTP security guarantees
// 1. Health check returns 200 without exposing sensitive data
const healthRes = await cleanupWorker.fetch(
  new Request('http://localhost/health', { method: 'GET' }),
  { DB: db3 },
  mockCtx
);
assert(healthRes.status === 200, 'Test 3.5: Worker fetch /health returns HTTP 200');
const healthJson = await healthRes.json();
assert(healthJson.status === 'ok' && healthJson.worker === 'taskbridge-cleanup', 'Test 3.6: Worker reports clean status without exposing credentials');

// 2. Insert an old closed record to verify HTTP requests CANNOT cause deletion
sq3.exec(`
  INSERT INTO listings (id, slug, name, url, status, closed_at) VALUES
    (25, 'security-check-job', 'Security Test Job', 'https://example.com/25', 'closed', '${d9}');
`);

// 3. Unauthenticated HTTP POST request must be rejected and CANNOT trigger deletion
const postRunRes = await cleanupWorker.fetch(
  new Request('http://localhost/run-cleanup', { method: 'POST' }),
  { DB: db3 },
  mockCtx
);
assert(postRunRes.status === 405 || postRunRes.status === 404, 'Test 3.7: HTTP POST to worker is rejected (405/404)');
const rec25AfterPost = await getOpportunityById(db3, 25);
assert(rec25AfterPost !== null, 'Test 3.8: HTTP POST did NOT trigger deletion; database record remains intact');

// 4. Health endpoint cannot trigger deletion
const rec25BeforeHealth = await getOpportunityById(db3, 25);
await cleanupWorker.fetch(
  new Request('http://localhost/health', { method: 'GET' }),
  { DB: db3 },
  mockCtx
);
const rec25AfterHealth = await getOpportunityById(db3, 25);
assert(rec25AfterHealth !== null, 'Test 3.9: Health check HTTP request did NOT trigger deletion');

// 5. Scheduled events STILL perform cleanup as expected
const scheduledPurge = await handleScheduled(simulatedEvent, { DB: db3 });
assert(scheduledPurge.deletedCount === 1, 'Test 3.10: Scheduled cron event still performs cleanup');
assert(await getOpportunityById(db3, 25) === null, 'Test 3.11: Record deleted by scheduled event');

// =========================================================================
// Test Group 4: Safe Audit Logging & Return Contract
// =========================================================================
console.log('\n--- Test Group 4: Return Contract & Audit Safety ---');

const { db: db4 } = initTestDb();

// Capture console logs to verify no sensitive URLs/titles are logged
const originalLog = console.log;
let capturedLog = '';
console.log = (...args) => {
  capturedLog += args.join(' ') + '\n';
  originalLog(...args);
};

const contractResult = await purgeExpiredClosedOpportunities(db4, FIXED_CLOCK);
console.log = originalLog;

assert(typeof contractResult.success === 'boolean', 'Test 4.1: Return object contains boolean success');
assert(typeof contractResult.deletedCount === 'number', 'Test 4.2: Return object contains numeric deletedCount');
assert(typeof contractResult.cutoffTime === 'string', 'Test 4.3: Return object contains ISO cutoffTime');
assert(typeof contractResult.referenceTime === 'string', 'Test 4.4: Return object contains ISO referenceTime');

// Verify log does NOT leak URLs, slugs, or titles
assert(!capturedLog.includes('https://'), 'Test 4.5: Audit log contains no URLs');
assert(!capturedLog.includes('.example.com'), 'Test 4.6: Audit log contains no domains');
assert(capturedLog.includes('[cleanup-cron]'), 'Test 4.7: Audit log has structured [cleanup-cron] tag');

console.log(`\n=== Cleanup Test Suite Results: ${passes} passed, ${fails} failed ===`);
process.exit(fails === 0 ? 0 : 1);
