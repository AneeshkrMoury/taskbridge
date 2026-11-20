#!/usr/bin/env node
/**
 * TaskBridge — D1 to Content Synchronization Script
 *
 * Synchronizes eligible opportunities from Cloudflare D1 into a dedicated
 * generated content directory (`src/content/listings/generated/`) before Astro builds.
 *
 * Rules:
 * 1. Only retrieves `open`, `closed` (within 7 days), and `expired` records.
 * 2. Drafts are strictly excluded at both the SQL and validation levels.
 * 3. Never deletes or touches the sample records in `src/content/listings/*.json`.
 * 4. Stale generated records are purged automatically.
 * 5. In Cloudflare Pages production builds (`CF_PAGES=1`), missing credentials or
 *    sync failures halt the build immediately (exit code 1).
 * 6. Local builds without credentials exit gracefully (exit code 0) preserving local files.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const GENERATED_DIR = path.join(PROJECT_ROOT, 'src', 'content', 'listings', 'generated');

export const CATEGORY_SLUGS = [
  'ai-training',
  'coding',
  'data-annotation',
  'expert-projects',
  'language-projects',
  'other-opportunities',
];

const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date must be formatted as YYYY-MM-DD' })
  .refine(
    (val) => {
      const [yearStr, monthStr, dayStr] = val.split('-');
      const year = Number(yearStr);
      const month = Number(monthStr);
      const day = Number(dayStr);
      if (month < 1 || month > 12) return false;
      if (day < 1 || day > 31) return false;
      const date = new Date(Date.UTC(year, month - 1, day));
      return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
      );
    },
    { message: 'Date must be a valid calendar date' }
  );

// Schema for public build records (drafts strictly forbidden)
export const publicListingSchema = z
  .object({
    name: z.string().min(1, 'Name is required'),
    slug: z
      .string()
      .min(1, 'Slug is required')
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
        message: 'Slug must be lowercase alphanumeric with hyphens only',
      }),
    url: z.string().url('A valid URL is required'),
    description: z.string().default(''),
    platform: z.string().default(''),
    category: z.enum(CATEGORY_SLUGS).optional(),
    skills: z.array(z.string()).default([]),
    eligibility: z.string().default(''),
    workType: z.string().default(''),
    experience: z.string().default(''),
    payment: z.string().default(''),
    postedDate: calendarDateSchema.optional(),
    verifiedDate: calendarDateSchema.optional(),
    status: z.enum(['open', 'closed', 'expired']),
    linkType: z.enum(['direct', 'referral']).default('direct'),
    featured: z.boolean().default(false),
    favicon: z.string().default(''),
  })
  .superRefine((data, ctx) => {
    if (!data.url || data.url.trim() === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A valid application URL is required for public listings',
        path: ['url'],
      });
    }
  });

/**
 * Maps raw D1 database row to Astro listing format.
 */
export function mapD1RowToListing(row) {
  let parsedSkills = [];
  if (Array.isArray(row.skills)) {
    parsedSkills = row.skills;
  } else if (typeof row.skills === 'string' && row.skills.trim()) {
    try {
      const parsed = JSON.parse(row.skills);
      if (Array.isArray(parsed)) {
        parsedSkills = parsed;
      }
    } catch {
      throw new Error(`Failed to parse skills JSON for row slug '${row.slug}': ${row.skills}`);
    }
  }

  const mapped = {
    name: row.name,
    slug: row.slug,
    url: row.url || undefined,
    description: row.description || '',
    platform: row.platform || '',
    category: row.category || undefined,
    skills: parsedSkills,
    eligibility: row.eligibility || '',
    workType: row.work_type ?? row.workType ?? '',
    experience: row.experience || '',
    payment: row.payment || '',
    postedDate: row.posted_date || row.postedDate || undefined,
    verifiedDate: row.verified_date || row.verifiedDate || undefined,
    status: row.status,
    linkType: row.link_type ?? row.linkType ?? 'direct',
    featured: Boolean(row.featured),
    favicon: row.favicon || '',
  };

  return mapped;
}

/**
 * Filter out closed records older than 7 days as defense-in-depth.
 */
export function isRecordEligibleForPublicBuild(row, now = new Date()) {
  if (row.status === 'draft') return false;
  if (row.status === 'open' || row.status === 'expired') return true;
  if (row.status === 'closed') {
    if (!row.closed_at) return false;
    const closedDate = new Date(row.closed_at);
    if (Number.isNaN(closedDate.getTime())) return false;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    return now.getTime() - closedDate.getTime() <= sevenDaysMs;
  }
  return false;
}

/**
 * Main synchronization routine
 */
export async function syncD1ToContent(customEnv = process.env) {
  const cfPagesRaw = (customEnv.CF_PAGES || '').trim();
  const isCloudflarePages = cfPagesRaw === '1' || cfPagesRaw === 'true';
  const isWorkersCi = (customEnv.WORKERS_CI || '').trim() === '1' || (customEnv.WORKERS_CI || '').trim() === 'true';
  const isProductionBuild = isCloudflarePages || isWorkersCi || (customEnv.CF_WORKERS || '').trim() === '1' || (customEnv.PRODUCTION || '').trim() === '1';
  const forceSync = (customEnv.SYNC_D1 || '').trim() === '1' || (customEnv.SYNC_D1 || '').trim() === 'true';

  const accountId = customEnv.CLOUDFLARE_ACCOUNT_ID || customEnv.D1_ACCOUNT_ID;
  const databaseId = customEnv.CLOUDFLARE_DATABASE_ID || customEnv.D1_DATABASE_ID;
  const apiToken = customEnv.CLOUDFLARE_API_TOKEN || customEnv.D1_API_TOKEN;

  const hasCredentials = Boolean(accountId && databaseId && apiToken);
  const hasMockData = Boolean(customEnv.TEST_MOCK_D1_RESPONSE);

  // Behavior for local builds without credentials
  if (!isProductionBuild && !forceSync && !hasCredentials && !hasMockData) {
    console.log(
      '[sync-d1] Local development/build environment detected. D1 credentials not provided; skipping D1 sync.'
    );
    return { skipped: true, syncedCount: 0 };
  }

  // Behavior for Cloudflare production builds (Workers Builds WORKERS_CI=1 or Pages CF_PAGES=1)
  if (isProductionBuild && !hasCredentials && !hasMockData) {
    throw new Error(
      '[sync-d1] FATAL: Running in Cloudflare production build environment (WORKERS_CI=1 / CF_PAGES=1), but required D1 credentials (CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_DATABASE_ID, CLOUDFLARE_API_TOKEN) are missing. Halting build to prevent deploying incomplete content.'
    );
  }

  if (forceSync && !hasCredentials && !hasMockData) {
    throw new Error(
      '[sync-d1] FATAL: SYNC_D1 is enabled, but required D1 credentials are missing.'
    );
  }

  console.log('[sync-d1] Starting D1 synchronization for public build...');

  let rows = [];

  if (hasMockData) {
    console.log('[sync-d1] Using mock D1 response for testing...');
    const parsedMock = JSON.parse(customEnv.TEST_MOCK_D1_RESPONSE);
    rows = parsedMock.result?.[0]?.results || parsedMock.results || parsedMock;
  } else {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
    const sql = `
      SELECT 
        slug, name, url, description, platform, category, skills, 
        eligibility, work_type, experience, payment, 
        posted_date, verified_date, status, link_type, featured, favicon,
        created_at, updated_at, closed_at
      FROM listings 
      WHERE status != 'draft' 
        AND (
          status = 'open' 
          OR status = 'expired'
          OR (status = 'closed' AND closed_at IS NOT NULL AND closed_at >= datetime('now', '-7 days'))
        )
      ORDER BY id ASC;
    `;

    console.log(`[sync-d1] Querying D1 database: ${databaseId}...`);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`[sync-d1] D1 REST API query failed with HTTP ${response.status}: ${errText}`);
    }

    const json = await response.json();
    if (!json.success) {
      throw new Error(
        `[sync-d1] D1 REST API returned error: ${JSON.stringify(json.errors || json)}`
      );
    }

    rows = json.result?.[0]?.results || [];
  }

  console.log(`[sync-d1] Received ${rows.length} raw record(s) from D1 query.`);

  // Filter and validate records
  const validRecords = [];
  const validSlugs = new Set();
  const now = new Date();

  for (const rawRow of rows) {
    if (!isRecordEligibleForPublicBuild(rawRow, now)) {
      console.log(`[sync-d1] Skipping ineligible record '${rawRow.slug}' (status: ${rawRow.status}).`);
      continue;
    }

    const mapped = mapD1RowToListing(rawRow);
    const parseResult = publicListingSchema.safeParse(mapped);

    if (!parseResult.success) {
      throw new Error(
        `[sync-d1] Validation failed for D1 record '${rawRow.slug}': ${JSON.stringify(parseResult.error.format())}`
      );
    }

    validRecords.push(parseResult.data);
    validSlugs.add(parseResult.data.slug);
  }

  // Ensure target generated directory exists
  fs.mkdirSync(GENERATED_DIR, { recursive: true });

  // Safety check: ensure GENERATED_DIR is strictly a subfolder of listings
  if (!GENERATED_DIR.endsWith(path.join('src', 'content', 'listings', 'generated'))) {
    throw new Error(`[sync-d1] Safety assertion failed: unexpected target directory '${GENERATED_DIR}'`);
  }

  // Clean up stale generated files
  const existingFiles = fs.readdirSync(GENERATED_DIR);
  let removedCount = 0;

  for (const file of existingFiles) {
    if (file === '.gitkeep') continue;
    if (file.endsWith('.json')) {
      const slug = file.replace(/\.json$/, '');
      if (!validSlugs.has(slug)) {
        const filePath = path.join(GENERATED_DIR, file);
        fs.unlinkSync(filePath);
        console.log(`[sync-d1] Removed stale generated listing: ${file}`);
        removedCount++;
      }
    }
  }

  // Write synchronized records
  for (const record of validRecords) {
    const filePath = path.join(GENERATED_DIR, `${record.slug}.json`);
    const jsonContent = JSON.stringify(record, null, 2) + '\n';
    fs.writeFileSync(filePath, jsonContent, 'utf-8');
  }

  console.log(
    `[sync-d1] Synchronization complete: ${validRecords.length} active record(s) written, ${removedCount} stale record(s) removed.`
  );

  return { skipped: false, syncedCount: validRecords.length, removedCount };
}

// Run if called directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  syncD1ToContent()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err.message || err);
      process.exit(1);
    });
}
