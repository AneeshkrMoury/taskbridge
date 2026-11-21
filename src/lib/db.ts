/**
 * TaskBridge — Cloudflare D1 Database Access & Repository Module
 *
 * Provides typed access to the Cloudflare D1 database for opportunity listings,
 * including validation, parameter binding, stats calculation, and SQLite test adapter.
 */

import { z } from 'zod';

export const CATEGORY_SLUGS = [
  'ai-training',
  'coding',
  'data-annotation',
  'expert-projects',
  'language-projects',
  'other-opportunities',
] as const;

export const CATEGORY_LABELS: Record<string, string> = {
  'ai-training': 'AI Training',
  'coding': 'Coding',
  'data-annotation': 'Data Annotation',
  'expert-projects': 'Expert Projects',
  'language-projects': 'Language Projects',
  'other-opportunities': 'Other Opportunities',
};

export const STATUS_LIST = ['draft', 'open', 'closed', 'expired'] as const;
export const LINK_TYPE_LIST = ['direct', 'referral'] as const;

export const calendarDateSchema = z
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

export const opportunityInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required'),
    slug: z
      .string()
      .trim()
      .min(1, 'Slug is required')
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
        message: 'Slug must consist of lowercase letters, numbers, and hyphens only',
      }),
    url: z.string().trim().optional().or(z.literal('')),
    description: z.string().default(''),
    platform: z.string().trim().default(''),
    category: z.enum(CATEGORY_SLUGS).optional().nullable(),
    skills: z.array(z.string().trim()).default([]),
    eligibility: z.string().trim().default(''),
    workType: z.string().trim().default(''),
    experience: z.string().trim().default(''),
    payment: z.string().trim().default(''),
    postedDate: calendarDateSchema.optional().nullable().or(z.literal('')),
    verifiedDate: calendarDateSchema.optional().nullable().or(z.literal('')),
    status: z.enum(STATUS_LIST).default('draft'),
    linkType: z.enum(LINK_TYPE_LIST).default('direct'),
    featured: z.boolean().default(false),
    favicon: z.string().trim().default(''),
  })
  .superRefine((data, ctx) => {
    // Application URL is required for published, closed, or expired opportunities
    if (data.status !== 'draft') {
      if (!data.url || data.url.trim() === '') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'A valid application URL is required when status is open, closed, or expired',
          path: ['url'],
        });
      } else {
        try {
          new URL(data.url);
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Application URL must be a valid, well-formed URL (e.g. https://example.com)',
            path: ['url'],
          });
        }
      }
    } else if (data.url && data.url.trim() !== '') {
      try {
        new URL(data.url);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Application URL must be a valid URL',
          path: ['url'],
        });
      }
    }
  });

export type OpportunityInput = z.infer<typeof opportunityInputSchema>;

export interface ListingRecord {
  id: number;
  slug: string;
  name: string;
  url: string | null;
  description: string;
  platform: string;
  category: string | null;
  skills: string[]; // parsed from JSON text
  eligibility: string;
  workType: string;
  experience: string;
  payment: string;
  postedDate: string | null;
  verifiedDate: string | null;
  status: 'draft' | 'open' | 'closed' | 'expired';
  linkType: 'direct' | 'referral';
  featured: boolean;
  favicon: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

/**
 * Generate a clean URL-friendly slug from an opportunity name.
 */
export function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Map raw database row to typed ListingRecord
 */
export function mapRowToListing(row: any): ListingRecord {
  let parsedSkills: string[] = [];
  if (Array.isArray(row.skills)) {
    parsedSkills = row.skills;
  } else if (typeof row.skills === 'string' && row.skills.trim()) {
    try {
      const parsed = JSON.parse(row.skills);
      if (Array.isArray(parsed)) parsedSkills = parsed;
    } catch {
      parsedSkills = [];
    }
  }

  return {
    id: Number(row.id),
    slug: String(row.slug),
    name: String(row.name),
    url: row.url || null,
    description: String(row.description || ''),
    platform: String(row.platform || ''),
    category: row.category || null,
    skills: parsedSkills,
    eligibility: String(row.eligibility || ''),
    workType: String(row.work_type || row.workType || ''),
    experience: String(row.experience || ''),
    payment: String(row.payment || ''),
    postedDate: row.posted_date || row.postedDate || null,
    verifiedDate: row.verified_date || row.verifiedDate || null,
    status: row.status,
    linkType: row.link_type || row.linkType || 'direct',
    featured: Boolean(row.featured),
    favicon: String(row.favicon || ''),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
    closed_at: row.closed_at || null,
  };
}

// Global test DB registry for Node test runners
let globalTestDb: any = null;

export function setGlobalTestDb(db: any) {
  globalTestDb = db;
}

export function getGlobalTestDb(): any {
  return globalTestDb;
}

/**
 * Resolves the active D1 database instance.
 */
export async function getD1(locals?: any): Promise<any> {
  // 1. Explicit DB in locals
  if (locals?.DB) return locals.DB;

  // 2. Cloudflare Workers runtime
  if (typeof navigator !== 'undefined' && (navigator as any).userAgent === 'Cloudflare-Workers') {
    try {
      const cf = await import('cloudflare:workers');
      if (cf?.env?.DB) return cf.env.DB;
    } catch {
      // Ignore
    }
  }

  // 3. Global test DB
  if (globalTestDb) return globalTestDb;

  throw new Error(
    "Cloudflare D1 database binding 'DB' is not available in the current environment."
  );
}

/**
 * Creates a D1-compatible interface wrapping SQLite (e.g. node:sqlite in test environments).
 */
export function createSqliteD1Adapter(sqliteDb: any) {
  return {
    prepare(sql: string) {
      let boundParams: any[] = [];
      return {
        bind(...params: any[]) {
          boundParams = params;
          return this;
        },
        async all<T = any>() {
          const stmt = sqliteDb.prepare(sql);
          const results = stmt.all(...boundParams);
          return { results: results as T[], success: true };
        },
        async first<T = any>(colName?: string) {
          const stmt = sqliteDb.prepare(sql);
          const row = stmt.get(...boundParams);
          if (!row) return null;
          if (colName) return (row as any)[colName] ?? null;
          return row as T;
        },
        async run() {
          const stmt = sqliteDb.prepare(sql);
          const info = stmt.run(...boundParams);
          return {
            success: true,
            meta: {
              changes: info.changes,
              last_row_id: Number(info.lastInsertRowid),
            },
          };
        },
      };
    },
    async batch(statements: any[]) {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      return results;
    },
  };
}

// -------------------------------------------------------------
// Database Query Operations
// -------------------------------------------------------------

export interface OpportunityStats {
  total: number;
  open: number;
  draft: number;
  closed: number;
  expired: number;
}

/**
 * Fetches aggregate counts of opportunities grouped by status.
 */
export async function getOpportunityStats(db: any): Promise<OpportunityStats> {
  const sql = `
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_count,
      SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft_count,
      SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed_count,
      SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) AS expired_count
    FROM listings
  `;
  const row = await db.prepare(sql).first();
  return {
    total: Number(row?.total || 0),
    open: Number(row?.open_count || 0),
    draft: Number(row?.draft_count || 0),
    closed: Number(row?.closed_count || 0),
    expired: Number(row?.expired_count || 0),
  };
}

export interface ListOpportunitiesFilter {
  search?: string;
  status?: string;
  category?: string;
  page?: number;
  limit?: number;
}

/**
 * Retrieves opportunities with search, filter, and pagination support.
 */
export async function listOpportunities(db: any, filter: ListOpportunitiesFilter = {}) {
  const page = Math.max(1, Number(filter.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filter.limit) || 20));
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const params: any[] = [];

  if (filter.status && STATUS_LIST.includes(filter.status as any)) {
    conditions.push('status = ?');
    params.push(filter.status);
  }

  if (filter.category && CATEGORY_SLUGS.includes(filter.category as any)) {
    conditions.push('category = ?');
    params.push(filter.category);
  }

  if (filter.search && filter.search.trim()) {
    const term = `%${filter.search.trim()}%`;
    conditions.push('(name LIKE ? OR platform LIKE ? OR slug LIKE ?)');
    params.push(term, term, term);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Get total matching count
  const countSql = `SELECT COUNT(*) as count FROM listings ${whereClause}`;
  const countRow = await db.prepare(countSql).bind(...params).first();
  const total = Number(countRow?.count || 0);

  // Get paginated rows sorted by updated_at DESC, then id DESC
  const querySql = `
    SELECT * FROM listings
    ${whereClause}
    ORDER BY updated_at DESC, id DESC
    LIMIT ? OFFSET ?
  `;
  const queryParams = [...params, limit, offset];
  const { results } = await db.prepare(querySql).bind(...queryParams).all();

  const listings = (results || []).map(mapRowToListing);
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    listings,
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
  };
}

/**
 * Retrieves a single opportunity by numeric ID.
 */
export async function getOpportunityById(db: any, id: number): Promise<ListingRecord | null> {
  const row = await db.prepare('SELECT * FROM listings WHERE id = ?').bind(id).first();
  return row ? mapRowToListing(row) : null;
}

/**
 * Retrieves a single opportunity by slug.
 */
export async function getOpportunityBySlug(db: any, slug: string): Promise<ListingRecord | null> {
  const row = await db.prepare('SELECT * FROM listings WHERE slug = ?').bind(slug).first();
  return row ? mapRowToListing(row) : null;
}

/**
 * Checks whether a slug is unique in the listings table (optionally excluding a specific ID).
 */
export async function isSlugUnique(db: any, slug: string, excludeId?: number): Promise<boolean> {
  let sql = 'SELECT id FROM listings WHERE slug = ?';
  const params: any[] = [slug];
  if (excludeId !== undefined) {
    sql += ' AND id != ?';
    params.push(excludeId);
  }
  const row = await db.prepare(sql).bind(...params).first();
  return !row;
}

/**
 * Creates a new opportunity record in D1.
 */
export async function createOpportunity(db: any, data: OpportunityInput): Promise<ListingRecord> {
  const isUnique = await isSlugUnique(db, data.slug);
  if (!isUnique) {
    throw new Error(`The slug '${data.slug}' is already in use by another opportunity.`);
  }

  const skillsJson = JSON.stringify(data.skills || []);
  const featuredInt = data.featured ? 1 : 0;
  const now = new Date().toISOString();
  const closedAt = data.status === 'closed' ? now : null;

  const sql = `
    INSERT INTO listings (
      slug, name, url, description, platform, category,
      skills, eligibility, work_type, experience, payment,
      posted_date, verified_date, status, link_type, featured,
      favicon, created_at, updated_at, closed_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?
    )
  `;

  const params = [
    data.slug,
    data.name,
    data.url || null,
    data.description || '',
    data.platform || '',
    data.category || null,
    skillsJson,
    data.eligibility || '',
    data.workType || '',
    data.experience || '',
    data.payment || '',
    data.postedDate || null,
    data.verifiedDate || null,
    data.status,
    data.linkType,
    featuredInt,
    data.favicon || '',
    now,
    now,
    closedAt,
  ];

  await db.prepare(sql).bind(...params).run();
  const created = await getOpportunityBySlug(db, data.slug);
  if (!created) {
    throw new Error('Failed to retrieve newly created opportunity from D1.');
  }
  return created;
}

/**
 * Updates an existing opportunity record in D1.
 */
export async function updateOpportunity(
  db: any,
  id: number,
  data: OpportunityInput
): Promise<ListingRecord> {
  const existing = await getOpportunityById(db, id);
  if (!existing) {
    throw new Error(`Opportunity with ID ${id} not found.`);
  }

  const isUnique = await isSlugUnique(db, data.slug, id);
  if (!isUnique) {
    throw new Error(`The slug '${data.slug}' is already in use by another opportunity.`);
  }

  const skillsJson = JSON.stringify(data.skills || []);
  const featuredInt = data.featured ? 1 : 0;
  const now = new Date().toISOString();

  // Status transitions for closed_at retention
  let closedAt = existing.closed_at;
  if (data.status === 'closed' && existing.status !== 'closed') {
    closedAt = now;
  } else if (data.status !== 'closed' && existing.status === 'closed') {
    closedAt = null;
  }

  const sql = `
    UPDATE listings SET
      slug = ?,
      name = ?,
      url = ?,
      description = ?,
      platform = ?,
      category = ?,
      skills = ?,
      eligibility = ?,
      work_type = ?,
      experience = ?,
      payment = ?,
      posted_date = ?,
      verified_date = ?,
      status = ?,
      link_type = ?,
      featured = ?,
      favicon = ?,
      updated_at = ?,
      closed_at = ?
    WHERE id = ?
  `;

  const params = [
    data.slug,
    data.name,
    data.url || null,
    data.description || '',
    data.platform || '',
    data.category || null,
    skillsJson,
    data.eligibility || '',
    data.workType || '',
    data.experience || '',
    data.payment || '',
    data.postedDate || null,
    data.verifiedDate || null,
    data.status,
    data.linkType,
    featuredInt,
    data.favicon || '',
    now,
    closedAt,
    id,
  ];

  await db.prepare(sql).bind(...params).run();
  const updated = await getOpportunityById(db, id);
  if (!updated) {
    throw new Error('Failed to retrieve updated opportunity from D1.');
  }
  return updated;
}

/**
 * Deletes an opportunity record from D1.
 */
export async function deleteOpportunity(db: any, id: number): Promise<{ success: boolean; id: number }> {
  const existing = await getOpportunityById(db, id);
  if (!existing) {
    throw new Error(`Opportunity with ID ${id} not found.`);
  }

  await db.prepare('DELETE FROM listings WHERE id = ?').bind(id).run();
  return { success: true, id };
}

// -------------------------------------------------------------
// Public Read Operations (D1 Dynamic Pages)
// -------------------------------------------------------------

/**
 * SQL WHERE clause fragment for publicly visible opportunities.
 * Drafts are excluded. Open and expired are always visible.
 * Closed opportunities are visible only within 7 days of closed_at.
 */
export const PUBLIC_VISIBILITY_WHERE = `
  status != 'draft' 
  AND (
    status = 'open' 
    OR status = 'expired' 
    OR (status = 'closed' AND closed_at IS NOT NULL AND closed_at >= datetime('now', '-7 days'))
  )
`;

export interface PublicOpportunitiesOptions {
  category?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

/**
 * Returns all publicly visible opportunities with optional category filter,
 * search, and pagination. Sorted by featured DESC, posted_date DESC NULLS LAST, name ASC.
 */
export async function getPublicOpportunities(
  db: any,
  options: PublicOpportunitiesOptions = {}
): Promise<ListingRecord[]> {
  const conditions: string[] = [PUBLIC_VISIBILITY_WHERE];
  const params: any[] = [];

  if (options.category) {
    conditions.push('category = ?');
    params.push(options.category);
  }

  if (options.search && options.search.trim()) {
    const term = `%${options.search.trim()}%`;
    conditions.push('(name LIKE ? OR description LIKE ? OR platform LIKE ? OR skills LIKE ?)');
    params.push(term, term, term, term);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;
  let sql = `
    SELECT * FROM listings
    ${whereClause}
    ORDER BY featured DESC, posted_date DESC NULLS LAST, name ASC
  `;

  if (options.limit !== undefined) {
    sql += ' LIMIT ?';
    params.push(options.limit);
    if (options.offset !== undefined) {
      sql += ' OFFSET ?';
      params.push(options.offset);
    }
  }

  const { results } = await db.prepare(sql).bind(...params).all();
  return (results || []).map(mapRowToListing);
}

/**
 * Returns a single publicly visible opportunity by slug, or null.
 * Checks both slug match AND visibility clause.
 */
export async function getPublicOpportunityBySlug(
  db: any,
  slug: string
): Promise<ListingRecord | null> {
  const sql = `
    SELECT * FROM listings
    WHERE slug = ? AND ${PUBLIC_VISIBILITY_WHERE}
  `;
  const row = await db.prepare(sql).bind(slug).first();
  return row ? mapRowToListing(row) : null;
}

/**
 * Returns a Record mapping category slug to the count of publicly visible
 * opportunities in that category.
 */
export async function getPublicCategoryCounts(
  db: any
): Promise<Record<string, number>> {
  const sql = `
    SELECT category, COUNT(*) as count FROM listings
    WHERE category IS NOT NULL AND ${PUBLIC_VISIBILITY_WHERE}
    GROUP BY category
  `;
  const { results } = await db.prepare(sql).all();
  const counts: Record<string, number> = {};
  for (const row of results || []) {
    if (row.category) {
      counts[String(row.category)] = Number(row.count);
    }
  }
  return counts;
}

/**
 * Returns distinct platforms with counts from publicly visible opportunities,
 * sorted alphabetically by platform name.
 */
export async function getPublicPlatforms(
  db: any
): Promise<Array<{ platform: string; count: number }>> {
  const sql = `
    SELECT platform, COUNT(*) as count FROM listings
    WHERE platform != '' AND ${PUBLIC_VISIBILITY_WHERE}
    GROUP BY platform
    ORDER BY platform ASC
  `;
  const { results } = await db.prepare(sql).all();
  return (results || []).map((row: any) => ({
    platform: String(row.platform),
    count: Number(row.count),
  }));
}

/**
 * Returns featured publicly visible opportunities, with a configurable limit (default 6).
 */
export async function getPublicFeaturedOpportunities(
  db: any,
  limit: number = 6
): Promise<ListingRecord[]> {
  const sql = `
    SELECT * FROM listings
    WHERE featured = 1 AND ${PUBLIC_VISIBILITY_WHERE}
    ORDER BY posted_date DESC NULLS LAST, name ASC
    LIMIT ?
  `;
  const { results } = await db.prepare(sql).bind(limit).all();
  return (results || []).map(mapRowToListing);
}

/**
 * Returns the total count of publicly visible opportunities.
 */
export async function getPublicOpportunityCount(db: any): Promise<number> {
  const sql = `
    SELECT COUNT(*) as count FROM listings
    WHERE ${PUBLIC_VISIBILITY_WHERE}
  `;
  const row = await db.prepare(sql).first();
  return Number(row?.count || 0);
}

/**
 * Searches publicly visible opportunities by name, description, platform, and skills.
 * Returns lightweight result objects for client-side search JSON.
 */
export async function searchPublicOpportunities(
  db: any,
  query: string
): Promise<Array<{ name: string; slug: string; description: string; favicon: string; platform: string; skills: string[] }>> {
  const term = `%${query.trim()}%`;
  const sql = `
    SELECT name, slug, description, favicon, platform, skills FROM listings
    WHERE (name LIKE ? OR description LIKE ? OR platform LIKE ? OR skills LIKE ?)
      AND ${PUBLIC_VISIBILITY_WHERE}
    ORDER BY featured DESC, name ASC
  `;
  const { results } = await db.prepare(sql).bind(term, term, term, term).all();
  return (results || []).map((row: any) => {
    let parsedSkills: string[] = [];
    if (typeof row.skills === 'string' && row.skills.trim()) {
      try {
        const parsed = JSON.parse(row.skills);
        if (Array.isArray(parsed)) parsedSkills = parsed;
      } catch {
        parsedSkills = [];
      }
    }
    return {
      name: String(row.name),
      slug: String(row.slug),
      description: String(row.description || ''),
      favicon: String(row.favicon || ''),
      platform: String(row.platform || ''),
      skills: parsedSkills,
    };
  });
}

// -------------------------------------------------------------
// Seven-Day Retention Cleanup Operations (Cron Trigger Support)
// -------------------------------------------------------------

export interface PurgeResult {
  success: boolean;
  deletedCount: number;
  cutoffTime: string;
  referenceTime: string;
}

/**
 * Retrieves records where status = 'closed' and closed_at is older than 7 days.
 * Used for inspection, metrics, or pre-deletion queries.
 */
export async function getExpiredClosedOpportunities(
  db: any,
  referenceTime: Date = new Date()
): Promise<ListingRecord[]> {
  const refDate = referenceTime instanceof Date && !isNaN(referenceTime.getTime())
    ? referenceTime
    : new Date();

  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const cutoffDate = new Date(refDate.getTime() - SEVEN_DAYS_MS);
  const cutoffIso = cutoffDate.toISOString();

  const sql = `
    SELECT * FROM listings
    WHERE status = 'closed'
      AND closed_at IS NOT NULL
      AND datetime(closed_at) < datetime(?)
    ORDER BY closed_at ASC
  `;

  const { results } = await db.prepare(sql).bind(cutoffIso).all();
  return (results || []).map(mapRowToListing);
}

/**
 * Automatically purges opportunities where status = 'closed' and closed_at is older than 7 days.
 *
 * Rules:
 * - Status must be strictly 'closed'. Draft, open, and expired records are never deleted.
 * - closed_at must be NOT NULL and a valid parseable datetime.
 * - Comparison rule: `datetime(closed_at) < datetime(?)`, where `?` is (referenceTime - 7 days).
 * - Exact 7-day boundary: A record whose closed_at is exactly 7 days old is NOT deleted
 *   (it has not exceeded the 7-day retention period).
 * - Logs the count of deleted records without sensitive fields, titles, or URLs.
 *
 * @param db - Cloudflare D1 or compatible SQLite database instance
 * @param referenceTime - UTC reference date (defaults to new Date())
 */
export async function purgeExpiredClosedOpportunities(
  db: any,
  referenceTime: Date = new Date()
): Promise<PurgeResult> {
  const refDate = referenceTime instanceof Date && !isNaN(referenceTime.getTime())
    ? referenceTime
    : new Date();

  // 7 days in milliseconds: 7 * 24 * 60 * 60 * 1000 = 604,800,000 ms
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const cutoffDate = new Date(refDate.getTime() - SEVEN_DAYS_MS);
  const cutoffIso = cutoffDate.toISOString();

  // Parameterized deletion query targeting only closed records older than 7 days
  const sql = `
    DELETE FROM listings
    WHERE status = 'closed'
      AND closed_at IS NOT NULL
      AND datetime(closed_at) < datetime(?)
  `;

  const info = await db.prepare(sql).bind(cutoffIso).run();
  const deletedCount = Number(info?.meta?.changes || 0);

  // Safe logging: count and timestamps only, no URLs or titles
  console.log(
    `[cleanup-cron] Completed 7-day closed opportunity cleanup at ${refDate.toISOString()}. Purged ${deletedCount} record(s) (cutoff: ${cutoffIso}).`
  );

  return {
    success: true,
    deletedCount,
    cutoffTime: cutoffIso,
    referenceTime: refDate.toISOString(),
  };
}
