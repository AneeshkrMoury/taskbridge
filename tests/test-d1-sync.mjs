import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  syncD1ToContent,
  mapD1RowToListing,
  isRecordEligibleForPublicBuild,
  publicListingSchema,
} from '../scripts/sync-d1-to-content.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const MIGRATION_PATH = path.join(PROJECT_ROOT, 'migrations', '0001_initial_listings_schema.sql');
const GENERATED_DIR = path.join(PROJECT_ROOT, 'src', 'content', 'listings', 'generated');
const SAMPLE_DIR = path.join(PROJECT_ROOT, 'src', 'content', 'listings');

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

console.log('=== TaskBridge D1 Foundation & Sync Test Suite ===\n');

// -------------------------------------------------------------
// Test 1: SQL Migration Syntax & Real SQLite Execution
// -------------------------------------------------------------
try {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8');
  const db = new DatabaseSync(':memory:');
  db.exec(sql);

  // Check table existence
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='listings'").all();
  assert(tables.length === 1, 'Test 1.1: listings table created successfully');

  // Check indexes
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r => r.name);
  assert(indexes.includes('idx_listings_status'), 'Test 1.2: idx_listings_status index created');
  assert(indexes.includes('idx_listings_closed_at'), 'Test 1.3: idx_listings_closed_at index created');
  assert(indexes.includes('idx_listings_category'), 'Test 1.4: idx_listings_category index created');
  assert(!indexes.includes('idx_listings_slug'), 'Test 1.5: No redundant slug index created (handled by UNIQUE constraint)');

  // Check CHECK constraints
  let checkPassed = false;
  try {
    db.prepare("INSERT INTO listings (slug, name, status) VALUES ('test', 'Test', 'invalid-status')").run();
  } catch {
    checkPassed = true;
  }
  assert(checkPassed, 'Test 1.6: Invalid status rejected by SQLite CHECK constraint');

  // Check Category CHECK constraint
  let catCheckPassed = false;
  try {
    db.prepare("INSERT INTO listings (slug, name, status, category) VALUES ('test', 'Test', 'open', 'invalid-category')").run();
  } catch {
    catCheckPassed = true;
  }
  assert(catCheckPassed, 'Test 1.7: Invalid category rejected by SQLite CHECK constraint');

  // Check Unique constraint on slug
  let uniquePassed = false;
  try {
    db.prepare("INSERT INTO listings (slug, name, status) VALUES ('unique-slug', 'Test 1', 'open')").run();
    db.prepare("INSERT INTO listings (slug, name, status) VALUES ('unique-slug', 'Test 2', 'open')").run();
  } catch {
    uniquePassed = true;
  }
  assert(uniquePassed, 'Test 1.8: Duplicate slug rejected by UNIQUE constraint');

  db.close();
} catch (err) {
  assert(false, 'Test 1: SQL Migration execution failed', err.message);
}

// -------------------------------------------------------------
// Test 2: Field Mapping
// -------------------------------------------------------------
try {
  const rawRow = {
    id: 1,
    slug: 'mapped-role',
    name: 'Mapped Role Specialist',
    url: 'https://example.com/apply',
    description: 'A great role',
    platform: 'Turing',
    category: 'ai-training',
    skills: JSON.stringify(['AI Evaluation', 'Python']),
    eligibility: 'Global remote',
    work_type: 'Contract',
    experience: '2+ years',
    payment: '$60/hr',
    posted_date: '2026-11-20',
    verified_date: '2026-11-20',
    status: 'open',
    link_type: 'referral',
    featured: 1,
    favicon: 'https://example.com/favicon.ico',
    created_at: '2026-11-20 10:00:00',
    updated_at: '2026-11-20 10:00:00',
    closed_at: null,
  };

  const mapped = mapD1RowToListing(rawRow);
  assert(mapped.workType === 'Contract', 'Test 2.1: work_type mapped to workType');
  assert(mapped.postedDate === '2026-11-20', 'Test 2.2: posted_date mapped to postedDate');
  assert(mapped.verifiedDate === '2026-11-20', 'Test 2.3: verified_date mapped to verifiedDate');
  assert(mapped.linkType === 'referral', 'Test 2.4: link_type mapped to linkType');
  assert(Array.isArray(mapped.skills) && mapped.skills[0] === 'AI Evaluation', 'Test 2.5: skills parsed from JSON string to Array');
  assert(mapped.featured === true, 'Test 2.6: featured 1 mapped to boolean true');

  const valid = publicListingSchema.safeParse(mapped);
  assert(valid.success === true, 'Test 2.7: Mapped record passes publicListingSchema validation');
} catch (err) {
  assert(false, 'Test 2: Field Mapping failed', err.message);
}

// -------------------------------------------------------------
// Test 3: Draft Exclusion
// -------------------------------------------------------------
try {
  const draftRow = {
    slug: 'draft-item',
    name: 'Draft Item',
    status: 'draft',
    url: 'https://example.com',
  };
  assert(!isRecordEligibleForPublicBuild(draftRow), 'Test 3.1: Draft record is ineligible for public build');

  const draftParsed = publicListingSchema.safeParse(draftRow);
  assert(!draftParsed.success, 'Test 3.2: Draft status is rejected by publicListingSchema');
} catch (err) {
  assert(false, 'Test 3: Draft exclusion check failed', err.message);
}

// -------------------------------------------------------------
// Test 4: Closed Record 7-Day Filtering
// -------------------------------------------------------------
try {
  const now = new Date('2026-11-20T12:00:00Z');

  // Closed 3 days ago -> eligible
  const closedRecent = {
    slug: 'closed-recent',
    name: 'Closed Recent',
    status: 'closed',
    closed_at: '2026-11-17T12:00:00Z',
  };
  assert(isRecordEligibleForPublicBuild(closedRecent, now), 'Test 4.1: Closed 3 days ago is eligible');

  // Closed 8 days ago -> ineligible
  const closedOld = {
    slug: 'closed-old',
    name: 'Closed Old',
    status: 'closed',
    closed_at: '2026-11-11T12:00:00Z',
  };
  assert(!isRecordEligibleForPublicBuild(closedOld, now), 'Test 4.2: Closed 9 days ago is ineligible');

  // Closed without closed_at -> ineligible
  const closedNoDate = {
    slug: 'closed-nodate',
    name: 'Closed No Date',
    status: 'closed',
    closed_at: null,
  };
  assert(!isRecordEligibleForPublicBuild(closedNoDate, now), 'Test 4.3: Closed without closed_at timestamp is ineligible');

  // Expired record -> eligible
  const expired = {
    slug: 'expired-role',
    name: 'Expired Role',
    status: 'expired',
  };
  assert(isRecordEligibleForPublicBuild(expired, now), 'Test 4.4: Expired status is eligible');
} catch (err) {
  assert(false, 'Test 4: Closed filtering failed', err.message);
}

// -------------------------------------------------------------
// Test 5: Stale File Cleanup & Sample Records Isolation
// -------------------------------------------------------------
try {
  // Count sample records in parent dir before
  const sampleFilesBefore = fs.readdirSync(SAMPLE_DIR).filter(f => f.endsWith('.json'));
  assert(sampleFilesBefore.length === 10, 'Test 5.1: Exactly 10 sample listings exist before test');

  // Write a fake stale file into generated directory
  fs.mkdirSync(GENERATED_DIR, { recursive: true });
  const staleFilePath = path.join(GENERATED_DIR, 'stale-opportunity.json');
  fs.writeFileSync(staleFilePath, JSON.stringify({ name: 'Stale' }), 'utf-8');
  assert(fs.existsSync(staleFilePath), 'Test 5.2: Stale file written to generated directory');

  // Mock response with one valid active open record
  const mockD1Response = {
    success: true,
    result: [
      {
        results: [
          {
            slug: 'active-synced-role',
            name: 'Active Synced Role',
            url: 'https://example.com/apply',
            description: 'Synchronized from D1',
            platform: 'Mercor',
            category: 'coding',
            skills: '["Go", "Rust"]',
            status: 'open',
            link_type: 'direct',
            featured: 0,
          },
        ],
      },
    ],
  };

  const syncResult = await syncD1ToContent({
    TEST_MOCK_D1_RESPONSE: JSON.stringify(mockD1Response),
    SYNC_D1: '1',
  });

  assert(syncResult.syncedCount === 1, 'Test 5.3: Synced exactly 1 record from mock D1');
  assert(syncResult.removedCount === 1, 'Test 5.4: Removed exactly 1 stale file from generated dir');
  assert(!fs.existsSync(staleFilePath), 'Test 5.5: Stale file was deleted');
  assert(fs.existsSync(path.join(GENERATED_DIR, 'active-synced-role.json')), 'Test 5.6: Active record written to generated dir');

  // Verify sample records in parent directory were NOT touched
  const sampleFilesAfter = fs.readdirSync(SAMPLE_DIR).filter(f => f.endsWith('.json'));
  assert(sampleFilesAfter.length === 10, 'Test 5.7: All 10 sample listings preserved untouched');

  // Clean up test generated file
  fs.unlinkSync(path.join(GENERATED_DIR, 'active-synced-role.json'));
} catch (err) {
  assert(false, 'Test 5: Stale cleanup & isolation failed', err.message);
}

// -------------------------------------------------------------
// Test 6: Safe Behavior When Credentials Missing Locally
// -------------------------------------------------------------
try {
  const localResult = await syncD1ToContent({
    CF_PAGES: undefined,
    SYNC_D1: undefined,
    CLOUDFLARE_API_TOKEN: undefined,
    CLOUDFLARE_DATABASE_ID: undefined,
    CLOUDFLARE_ACCOUNT_ID: undefined,
  });
  assert(localResult.skipped === true, 'Test 6.1: Local build without credentials skips D1 sync gracefully');
} catch (err) {
  assert(false, 'Test 6: Local build without credentials threw error', err.message);
}

// -------------------------------------------------------------
// Test 7: Build Failure in Cloudflare Production When Missing Credentials
// -------------------------------------------------------------
try {
  let prodFailed = false;
  try {
    await syncD1ToContent({
      CF_PAGES: '1',
      CLOUDFLARE_API_TOKEN: undefined,
      CLOUDFLARE_DATABASE_ID: undefined,
      CLOUDFLARE_ACCOUNT_ID: undefined,
    });
  } catch (err) {
    prodFailed = true;
    assert(err.message.includes('FATAL'), 'Test 7.1: Error message clearly identifies fatal missing credentials');
  }
  assert(prodFailed, 'Test 7.2: Production build halts when required D1 credentials are missing');

  // Test 7.3 & 7.4: Workers Builds environment (WORKERS_CI=1)
  let workersCiFailed = false;
  try {
    await syncD1ToContent({
      WORKERS_CI: '1',
      CLOUDFLARE_API_TOKEN: undefined,
      CLOUDFLARE_DATABASE_ID: undefined,
      CLOUDFLARE_ACCOUNT_ID: undefined,
    });
  } catch (err) {
    workersCiFailed = true;
    assert(err.message.includes('FATAL') && err.message.includes('WORKERS_CI=1'), 'Test 7.3: WORKERS_CI=1 clearly identifies fatal missing credentials');
  }
  assert(workersCiFailed, 'Test 7.4: Cloudflare Workers Builds halts when required D1 credentials are missing');

  // Test 7.5: Workers Builds environment (WORKERS_CI=1) with mock data succeeds
  const mockSyncResult = await syncD1ToContent({
    WORKERS_CI: '1',
    TEST_MOCK_D1_RESPONSE: JSON.stringify({ results: [] }),
  });
  assert(mockSyncResult.syncedCount === 0 && mockSyncResult.removedCount === 0, 'Test 7.5: WORKERS_CI=1 with credentials/mock data proceeds with synchronization');
} catch (err) {
  assert(false, 'Test 7: Production failure test failed', err.message);
}

console.log(`\n=== Test Results: ${passes} passed, ${fails} failed ===`);
if (fails > 0) {
  process.exit(1);
}
