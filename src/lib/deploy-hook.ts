/**
 * TaskBridge — Cloudflare Workers Builds Deploy Hook & Publishing Triggers Module
 *
 * Coordinates automatic static website rebuilds via Cloudflare Workers Builds Deploy Hooks
 * when admin CRUD actions modify publicly visible opportunity listings.
 *
 * Security & Reliability Guarantees:
 * 1. Reads TASKBRIDGE_DEPLOY_HOOK_URL securely from Cloudflare Workers runtime environment.
 * 2. Never exposes the Deploy Hook URL in browser code, API responses, HTML, or logs.
 * 3. Never allows deploy hook failure or absence to fail a database mutation.
 * 4. Strictly suppresses build triggers for draft-only or no-op mutations.
 * 5. Uses bounded timeout (default 5000ms) with AbortController; no infinite retries.
 */

export type DeployHookStatus = 'accepted' | 'not_configured' | 'failed' | 'not_applicable';

export interface DeployHookResult {
  triggered: boolean;
  status: DeployHookStatus;
  message: string;
}

export interface TriggerOptions {
  action: 'create' | 'update' | 'delete';
  previous?: any | null;
  next?: any | null;
  locals?: any;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  testHookUrl?: string; // Explicit test hook URL override for deterministic testing
}

// Global Cloudflare Workers environment binding cache
let cfWorkersEnv: any = null;
if (typeof navigator !== 'undefined' && (navigator as any).userAgent === 'Cloudflare-Workers') {
  try {
    const cf = await import('cloudflare:workers');
    if (cf?.env) cfWorkersEnv = cf.env;
  } catch {
    // Ignore in non-Workers environments
  }
}

/**
 * Safely extracts the Deploy Hook URL from server-side environment bindings.
 * Never exposed to browser clients.
 */
export function getDeployHookUrl(locals?: any): string | undefined {
  // 1. Cloudflare Workers environment binding (production / workerd)
  if (cfWorkersEnv && typeof cfWorkersEnv.TASKBRIDGE_DEPLOY_HOOK_URL !== 'undefined') {
    const val = String(cfWorkersEnv.TASKBRIDGE_DEPLOY_HOOK_URL).trim();
    if (val) return val;
  }

  // 2. Explicit request locals (e.g. from tests or middleware)
  try {
    if (locals && typeof locals === 'object') {
      if (typeof locals.TASKBRIDGE_DEPLOY_HOOK_URL !== 'undefined') {
        const val = String(locals.TASKBRIDGE_DEPLOY_HOOK_URL).trim();
        if (val) return val;
      }
      if (locals.env && typeof locals.env.TASKBRIDGE_DEPLOY_HOOK_URL !== 'undefined') {
        const val = String(locals.env.TASKBRIDGE_DEPLOY_HOOK_URL).trim();
        if (val) return val;
      }
    }
  } catch {
    // Ignore
  }

  // 3. Node.js process environment (for testing / development)
  if (
    typeof process !== 'undefined' &&
    process.env &&
    typeof process.env.TASKBRIDGE_DEPLOY_HOOK_URL !== 'undefined'
  ) {
    const val = String(process.env.TASKBRIDGE_DEPLOY_HOOK_URL).trim();
    if (val) return val;
  }

  return undefined;
}

/**
 * Compares two opportunity representations to determine if any publicly
 * visible content field was modified.
 */
export function hasPublicContentChanged(prev: any, curr: any): boolean {
  if (!prev || !curr) return true;

  // Status changes always affect visibility / retention
  if (prev.status !== curr.status) return true;

  // Content fields rendered on public directory, search, sitemap, or details
  const fields = [
    'name',
    'slug',
    'url',
    'description',
    'platform',
    'category',
    'eligibility',
    'workType',
    'experience',
    'payment',
    'postedDate',
    'verifiedDate',
    'linkType',
    'featured',
    'favicon',
  ];

  for (const field of fields) {
    const prevVal = prev[field] === null || prev[field] === undefined ? '' : String(prev[field]);
    const currVal = curr[field] === null || curr[field] === undefined ? '' : String(curr[field]);
    if (prevVal !== currVal) return true;
  }

  // Skills array comparison
  const prevSkills = Array.isArray(prev.skills) ? prev.skills.join(',') : String(prev.skills || '');
  const currSkills = Array.isArray(curr.skills) ? curr.skills.join(',') : String(curr.skills || '');
  if (prevSkills !== currSkills) return true;

  return false;
}

/**
 * Decides whether an admin mutation warrants triggering a Cloudflare Pages rebuild.
 *
 * Matrix:
 * - Create draft -> No
 * - Create open/closed/expired -> Yes
 * - Delete draft -> No
 * - Delete open/closed/expired -> Yes
 * - Edit draft to draft -> No
 * - Edit draft to open/closed/expired -> Yes
 * - Edit open/closed/expired to draft -> Yes
 * - Edit open/closed/expired with changes -> Yes
 * - Edit open/closed/expired with no changes -> No
 */
export function shouldTriggerDeploy(
  action: 'create' | 'update' | 'delete',
  previous?: any | null,
  next?: any | null
): boolean {
  if (action === 'create') {
    // Only trigger if newly created record is publicly visible (not draft)
    return Boolean(next && next.status !== 'draft');
  }

  if (action === 'delete') {
    // Only trigger if deleted record was publicly visible (not draft)
    return Boolean(previous && previous.status !== 'draft');
  }

  if (action === 'update') {
    if (!previous || !next) return false;

    const prevIsDraft = previous.status === 'draft';
    const nextIsDraft = next.status === 'draft';

    // 1. Draft remaining draft -> never triggers a build
    if (prevIsDraft && nextIsDraft) {
      return false;
    }

    // 2. Publishing from draft or unpublishing to draft -> always triggers
    if (prevIsDraft !== nextIsDraft) {
      return true;
    }

    // 3. Both are publicly visible (open, closed, expired) -> trigger only if content changed
    return hasPublicContentChanged(previous, next);
  }

  return false;
}

/**
 * Dispatches a Deploy Hook request to trigger a Cloudflare Pages rebuild.
 *
 * Handles timeouts, network failures, missing secrets, and status reporting safely
 * without throwing errors or breaking the calling database operation.
 */
export async function triggerDeployHook(options: TriggerOptions): Promise<DeployHookResult> {
  const {
    action,
    previous,
    next,
    locals,
    fetchFn = fetch,
    timeoutMs = 5000,
    testHookUrl,
  } = options;

  // 1. Evaluate whether the mutation affects public content
  const shouldTrigger = shouldTriggerDeploy(action, previous, next);
  if (!shouldTrigger) {
    return {
      triggered: false,
      status: 'not_applicable',
      message: action === 'delete' ? 'Deleted.' : 'Saved.',
    };
  }

  // 2. Retrieve the configured Deploy Hook URL (server-side only)
  const hookUrl = testHookUrl || getDeployHookUrl(locals);
  if (!hookUrl) {
    return {
      triggered: false,
      status: 'not_configured',
      message:
        action === 'delete'
          ? 'Deleted. Automatic publishing not configured.'
          : 'Saved. Automatic publishing not configured.',
    };
  }

  // 3. Dispatch POST request with bounded timeout
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(hookUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'TaskBridge-Admin-DeployHook/1.0',
      },
      body: JSON.stringify({
        event_type: 'rebuild',
        source: 'taskbridge-admin',
        action,
        timestamp: new Date().toISOString(),
      }),
    });

    clearTimeout(timer);

    if (res.ok) {
      console.log(`[deploy-hook] Rebuild request accepted (HTTP ${res.status}).`);
      return {
        triggered: true,
        status: 'accepted',
        message:
          action === 'delete'
            ? 'Deleted. Website build triggered.'
            : 'Saved. Website build triggered.',
      };
    }

    console.error(`[deploy-hook] Rebuild hook returned non-success status (HTTP ${res.status}).`);
    return {
      triggered: true,
      status: 'failed',
      message:
        action === 'delete'
          ? 'Deleted, but build could not be triggered.'
          : 'Saved, but build could not be triggered.',
    };
  } catch (err: any) {
    clearTimeout(timer);
    const isTimeout = err?.name === 'AbortError';
    console.error(`[deploy-hook] Rebuild hook request failed (${isTimeout ? 'timeout' : 'network error'}).`);

    return {
      triggered: true,
      status: 'failed',
      message:
        action === 'delete'
          ? 'Deleted, but build could not be triggered.'
          : 'Saved, but build could not be triggered.',
    };
  }
}
