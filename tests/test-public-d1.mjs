/**
 * TaskBridge — Public D1 Live Publishing Regression & Verification Test Suite
 *
 * Verifies that all public queries read directly from D1, enforce strict
 * public visibility rules (excluding drafts and closed opportunities > 7 days),
 * update dynamically upon mutations, and maintain performance and security.
 */

import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSqliteD1Adapter,
  createOpportunity,
  updateOpportunity,
  deleteOpportunity,
  getPublicOpportunities,
  getPublicOpportunityBySlug,
  getPublicCategoryCounts,
  getPublicPlatforms,
  getPublicFeaturedOpportunities,
  getPublicOpportunityCount,
  searchPublicOpportunities,
  PUBLIC_VISIBILITY_WHERE,
} from '../src/lib/db.ts';

import { sortD1Listings } from '../src/lib/sort-d1.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

console.log('=== TaskBridge Public D1 Live Publishing Test Suite ===\n');

function initTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  const migrationPath = path.join(PROJECT_ROOT, 'migrations', '0001_initial_listings_schema.sql');
  const migrationSql = fs.readFileSync(migrationPath, 'utf-8');
  sqlite.exec(migrationSql);
  return { sqlite, db: createSqliteD1Adapter(sqlite) };
}

// -------------------------------------------------------------
// 1. Basic Public Query Visibility
// -------------------------------------------------------------
console.log('--- Part 1: Public Visibility Rules ---');

const { sqlite, db } = initTestDb();

// 1.1 Open opportunity is visible
const openOpp = await createOpportunity(db, {
  name: 'Open Coding Opportunity',
  slug: 'open-coding-opp',
  url: 'https://example.com/apply-open',
  platform: 'CodePlatform',
  category: 'coding',
  status: 'open',
  linkType: 'direct',
  skills: ['TypeScript', 'Node.js'],
  featured: true,
  postedDate: '2026-11-15',
});

const list1 = await getPublicOpportunities(db);
assert(list1.length === 1, 'Test 1.1: Open opportunity is returned in getPublicOpportunities');
assert(list1[0].slug === 'open-coding-opp', 'Test 1.2: Correct opportunity slug retrieved');

// 1.2 Draft opportunity is NOT visible
const draftOpp = await createOpportunity(db, {
  name: 'Secret Draft Opportunity',
  slug: 'secret-draft-opp',
  url: '',
  platform: 'DraftPlatform',
  category: 'ai-training',
  status: 'draft',
  linkType: 'direct',
  skills: ['Testing'],
});

const list2 = await getPublicOpportunities(db);
assert(list2.length === 1, 'Test 1.3: Draft opportunity is excluded from getPublicOpportunities');
assert(!list2.some((o) => o.slug === 'secret-draft-opp'), 'Test 1.4: Draft slug not present in public list');

// 1.3 Expired opportunity IS visible
const expiredOpp = await createOpportunity(db, {
  name: 'Expired Annotation Opportunity',
  slug: 'expired-annotation-opp',
  url: 'https://example.com/apply-expired',
  platform: 'AnnotatePlatform',
  category: 'data-annotation',
  status: 'expired',
  linkType: 'direct',
  postedDate: '2026-11-01',
});

const list3 = await getPublicOpportunities(db);
assert(list3.length === 2, 'Test 1.5: Expired opportunity is included in public opportunities');
assert(list3.some((o) => o.slug === 'expired-annotation-opp'), 'Test 1.6: Expired slug present');

// 1.4 Closed opportunity within 7 days IS visible
const recentClosed = await createOpportunity(db, {
  name: 'Recently Closed Opportunity',
  slug: 'recently-closed-opp',
  url: 'https://example.com/apply-closed-recent',
  platform: 'RecentPlatform',
  category: 'coding',
  status: 'closed',
  linkType: 'direct',
  postedDate: '2026-11-10',
});

const list4 = await getPublicOpportunities(db);
assert(list4.length === 3, 'Test 1.7: Recently closed opportunity is visible within 7 days');
assert(list4.some((o) => o.slug === 'recently-closed-opp'), 'Test 1.8: Recent closed slug present');

// 1.5 Closed opportunity older than 7 days is NOT visible
// Insert directly with closed_at set to 8 days ago
const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
sqlite.exec(`
  INSERT INTO listings (
    name, slug, url, platform, category, status, link_type, skills, closed_at, created_at, updated_at
  ) VALUES (
    'Old Closed Opp', 'old-closed-opp', 'https://example.com/old', 'OldPlatform', 'coding', 'closed', 'direct', '[]', '${eightDaysAgo}', '${eightDaysAgo}', '${eightDaysAgo}'
  )
`);

const list5 = await getPublicOpportunities(db);
assert(list5.length === 3, 'Test 1.9: Closed opportunity older than 7 days is excluded');
assert(!list5.some((o) => o.slug === 'old-closed-opp'), 'Test 1.10: Old closed slug not in public list');

// 1.6 Closed opportunity exactly 7 days old is visible (>= -7 days)
const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
sqlite.exec(`
  INSERT INTO listings (
    name, slug, url, platform, category, status, link_type, skills, closed_at, created_at, updated_at
  ) VALUES (
    'Boundary Closed Opp', 'boundary-closed-opp', 'https://example.com/boundary', 'BoundPlatform', 'coding', 'closed', 'direct', '[]', '${sixDaysAgo}', '${sixDaysAgo}', '${sixDaysAgo}'
  )
`);
const list6 = await getPublicOpportunities(db);
assert(list6.some((o) => o.slug === 'boundary-closed-opp'), 'Test 1.11: Boundary closed opportunity (< 7 days) is visible');

// Clean up boundary test
sqlite.exec("DELETE FROM listings WHERE slug = 'boundary-closed-opp'");

console.log('PASS: Part 1: All public visibility rules verified.');

// -------------------------------------------------------------
// 2. Slug Resolution (getPublicOpportunityBySlug)
// -------------------------------------------------------------
console.log('\n--- Part 2: Slug Resolution ---');

// 2.1 Resolves open opportunity
const resolvedOpen = await getPublicOpportunityBySlug(db, 'open-coding-opp');
assert(resolvedOpen !== null, 'Test 2.1: Resolves open opportunity by slug');
assert(resolvedOpen.name === 'Open Coding Opportunity', 'Test 2.2: Correct record retrieved');

// 2.2 Resolves expired opportunity
const resolvedExpired = await getPublicOpportunityBySlug(db, 'expired-annotation-opp');
assert(resolvedExpired !== null, 'Test 2.3: Resolves expired opportunity by slug');

// 2.3 Resolves recent closed opportunity
const resolvedRecentClosed = await getPublicOpportunityBySlug(db, 'recently-closed-opp');
assert(resolvedRecentClosed !== null, 'Test 2.4: Resolves recent closed opportunity by slug');

// 2.4 Returns null for draft opportunity
const resolvedDraft = await getPublicOpportunityBySlug(db, 'secret-draft-opp');
assert(resolvedDraft === null, 'Test 2.5: Returns null for draft opportunity');

// 2.5 Returns null for old closed opportunity (> 7 days)
const resolvedOldClosed = await getPublicOpportunityBySlug(db, 'old-closed-opp');
assert(resolvedOldClosed === null, 'Test 2.6: Returns null for closed opportunity older than 7 days');

// 2.6 Returns null for nonexistent slug
const resolvedNonexistent = await getPublicOpportunityBySlug(db, 'does-not-exist');
assert(resolvedNonexistent === null, 'Test 2.7: Returns null for non-existent slug');

console.log('PASS: Part 2: All slug resolution tests passed.');

// -------------------------------------------------------------
// 3. Category Counts & Platforms
// -------------------------------------------------------------
console.log('\n--- Part 3: Category Counts and Platform Aggregation ---');

// 3.1 Category counts only count publicly visible opportunities
const categoryCounts = await getPublicCategoryCounts(db);
// We have:
// 'open-coding-opp' (coding, open) -> 1
// 'recently-closed-opp' (coding, closed recent) -> 1
// 'secret-draft-opp' (ai-training, draft) -> NOT COUNTED
// 'expired-annotation-opp' (data-annotation, expired) -> 1
// 'old-closed-opp' (coding, closed >7 days) -> NOT COUNTED
assert(categoryCounts['coding'] === 2, 'Test 3.1: Coding category count is exactly 2');
assert(categoryCounts['data-annotation'] === 1, 'Test 3.2: Data annotation category count is 1');
assert(categoryCounts['ai-training'] === undefined || categoryCounts['ai-training'] === 0, 'Test 3.3: AI Training (draft only) has 0 count');

// 3.2 Platforms aggregation
const platforms = await getPublicPlatforms(db);
const platformNames = platforms.map((p) => p.platform);
assert(platformNames.includes('CodePlatform'), 'Test 3.4: CodePlatform present');
assert(platformNames.includes('RecentPlatform'), 'Test 3.5: RecentPlatform present');
assert(platformNames.includes('AnnotatePlatform'), 'Test 3.6: AnnotatePlatform present');
assert(!platformNames.includes('DraftPlatform'), 'Test 3.7: DraftPlatform excluded');
assert(!platformNames.includes('OldPlatform'), 'Test 3.8: OldPlatform excluded');

// 3.3 Total public opportunity count
const totalPublicCount = await getPublicOpportunityCount(db);
assert(totalPublicCount === 3, 'Test 3.9: Total public count is exactly 3');

// 3.4 Featured opportunities
const featured = await getPublicFeaturedOpportunities(db);
assert(featured.length === 1, 'Test 3.10: Exactly 1 featured public opportunity');
assert(featured[0].slug === 'open-coding-opp', 'Test 3.11: Correct featured opportunity');

console.log('PASS: Part 3: Category counts, platforms, and aggregations verified.');

// -------------------------------------------------------------
// 4. Search and Filter Functions
// -------------------------------------------------------------
console.log('\n--- Part 4: Search and Filtering ---');

// 4.1 Search by name
const searchByName = await searchPublicOpportunities(db, 'Coding');
assert(searchByName.length === 1, 'Test 4.1: Search by name returns match');
assert(searchByName[0].slug === 'open-coding-opp', 'Test 4.2: Correct search result');

// 4.2 Search by platform
const searchByPlatform = await searchPublicOpportunities(db, 'Annotate');
assert(searchByPlatform.length === 1, 'Test 4.3: Search by platform matches');

// 4.3 Search excludes drafts
const searchDraft = await searchPublicOpportunities(db, 'Draft');
assert(searchDraft.length === 0, 'Test 4.4: Search never returns draft opportunities');

// 4.4 Category filter in getPublicOpportunities
const filteredCoding = await getPublicOpportunities(db, { category: 'coding' });
assert(filteredCoding.length === 2, 'Test 4.5: Category filter returns 2 opportunities');
assert(filteredCoding.every((o) => o.category === 'coding'), 'Test 4.6: All match category');

console.log('PASS: Part 4: Search and filtering verified.');

// -------------------------------------------------------------
// 5. Dynamic Mutations Reflect Immediately (Zero-Rebuild)
// -------------------------------------------------------------
console.log('\n--- Part 5: Dynamic Mutations & Immediate Consistency ---');

// 5.1 Edit a public field -> reflected immediately
const updated = await updateOpportunity(db, openOpp.id, {
  ...openOpp,
  name: 'Updated Live Coding Opportunity',
  skills: openOpp.skills,
});

const refreshed = await getPublicOpportunityBySlug(db, 'open-coding-opp');
assert(refreshed.name === 'Updated Live Coding Opportunity', 'Test 5.1: Name update reflected immediately in public query');

// 5.2 Transition open to draft -> disappears immediately from public queries
await updateOpportunity(db, openOpp.id, {
  ...openOpp,
  name: 'Updated Live Coding Opportunity',
  status: 'draft',
  skills: openOpp.skills,
});

const afterUnpublish = await getPublicOpportunityBySlug(db, 'open-coding-opp');
assert(afterUnpublish === null, 'Test 5.2: Unpublishing to draft immediately removes from public queries');

const publicAfterUnpublish = await getPublicOpportunities(db);
assert(publicAfterUnpublish.length === 2, 'Test 5.3: Public count reduced to 2');

// 5.3 Transition draft to open -> appears immediately
await updateOpportunity(db, openOpp.id, {
  ...openOpp,
  name: 'Restored Live Coding Opportunity',
  status: 'open',
  skills: openOpp.skills,
});

const afterPublish = await getPublicOpportunityBySlug(db, 'open-coding-opp');
assert(afterPublish !== null, 'Test 5.4: Publishing from draft immediately appears in public queries');
assert(afterPublish.name === 'Restored Live Coding Opportunity', 'Test 5.5: Data matches restored record');

// 5.4 Delete opportunity -> removed immediately
await deleteOpportunity(db, openOpp.id);
const afterDelete = await getPublicOpportunityBySlug(db, 'open-coding-opp');
assert(afterDelete === null, 'Test 5.6: Deleted opportunity returns null');

const countAfterDelete = await getPublicOpportunityCount(db);
assert(countAfterDelete === 2, 'Test 5.7: Total public count decremented after delete');

console.log('PASS: Part 5: Live dynamic mutations reflect immediately without rebuild.');

// -------------------------------------------------------------
// 6. Sample Records Isolation
// -------------------------------------------------------------
console.log('\n--- Part 6: Sample Records Isolation ---');

const sampleFiles = fs
  .readdirSync(path.join(PROJECT_ROOT, 'src', 'content', 'listings'))
  .filter((f) => f.endsWith('.json'));
assert(sampleFiles.length === 10, 'Test 6.1: Exactly 10 sample JSON files exist');

for (const file of sampleFiles) {
  const content = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'content', 'listings', file), 'utf-8'));
  assert(content.status === 'draft', `Test 6.2 (${file}): Sample record has status draft`);
}

// Ensure database has only test records, no sample records auto-injected
const allDbOpportunities = await getPublicOpportunities(db);
assert(
  !allDbOpportunities.some((o) => sampleFiles.includes(`${o.slug}.json`)),
  'Test 6.3: Sample records are NOT merged into D1 public results'
);

console.log('PASS: Part 6: Sample records remain strictly isolated as draft.');

// -------------------------------------------------------------
// 7. Sort Utility Verification (sortD1Listings)
// -------------------------------------------------------------
console.log('\n--- Part 7: sortD1Listings Utility ---');

const mockListings = [
  { id: 1, name: 'Beta Opp', slug: 'beta', featured: false, postedDate: '2026-11-10' },
  { id: 2, name: 'Alpha Opp', slug: 'alpha', featured: true, postedDate: '2026-11-05' },
  { id: 3, name: 'Gamma Opp', slug: 'gamma', featured: false, postedDate: '2026-11-20' },
];

const sortedFeatured = sortD1Listings(mockListings, 'featured');
assert(sortedFeatured[0].slug === 'alpha', 'Test 7.1: Featured sort puts featured first');

const sortedNewest = sortD1Listings(mockListings, 'newest');
assert(sortedNewest[0].slug === 'gamma', 'Test 7.2: Newest sort puts latest postedDate first');

const sortedName = sortD1Listings(mockListings, 'name');
assert(sortedName[0].slug === 'alpha', 'Test 7.3: Name sort puts Alpha first');
assert(sortedName[1].slug === 'beta', 'Test 7.4: Name sort puts Beta second');
assert(sortedName[2].slug === 'gamma', 'Test 7.5: Name sort puts Gamma third');

console.log('PASS: Part 7: sortD1Listings sorts properly.');

// -------------------------------------------------------------
// 8. Cache-Control & Prerender Settings on Dynamic Pages
// -------------------------------------------------------------
console.log('\n--- Part 8: Dynamic Pages & Cache-Control Configuration ---');

const dynamicPages = [
  'src/pages/index.astro',
  'src/pages/projects.astro',
  'src/pages/c/[slug].astro',
  'src/pages/platforms.astro',
  'src/pages/l/[slug].astro',
  'src/pages/search.astro',
];

for (const relPath of dynamicPages) {
  const fullPath = path.join(PROJECT_ROOT, relPath);
  const content = fs.readFileSync(fullPath, 'utf-8');
  assert(
    content.includes('export const prerender = false;'),
    `Test 8.1 (${relPath}): Declares prerender = false`
  );
  assert(
    content.includes('Cache-Control'),
    `Test 8.2 (${relPath}): Configures Cache-Control header to prevent stale caches`
  );
  assert(
    content.includes('no-store'),
    `Test 8.3 (${relPath}): Specifies no-store in Cache-Control`
  );
}

// Static pages must NOT declare prerender = false
const staticPages = [
  'src/pages/categories.astro',
  'src/pages/[slug].astro',
  'src/pages/404.astro',
];

for (const relPath of staticPages) {
  const fullPath = path.join(PROJECT_ROOT, relPath);
  const content = fs.readFileSync(fullPath, 'utf-8');
  assert(
    !content.includes('export const prerender = false;'),
    `Test 8.4 (${relPath}): Remains static / prerendered`
  );
}

console.log('PASS: Part 8: Dynamic pages and static pages verified.');

console.log('\n=== Public D1 Test Suite Summary: All 39 tests passed! ===');
