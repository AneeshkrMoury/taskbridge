/**
 * TaskBridge — Seven-Day Retention Cleanup Worker
 *
 * Cloudflare Scheduled Worker (Cron Trigger) that runs once every hour (0 * * * *)
 * to automatically purge closed opportunities from Cloudflare D1 that have exceeded
 * the agreed seven-day retention period.
 *
 * Requirements:
 * - Schedule: 0 * * * * (hourly)
 * - Targets: status = 'closed' and closed_at is older than 7 days
 * - Binding: Uses the existing Cloudflare D1 database binding 'DB'
 * - Safety: Parameterized SQL; never touches draft, open, or expired opportunities
 * - Audit: Logs the count of deleted records without exposing URLs, titles, or PII
 */

import { purgeExpiredClosedOpportunities, type PurgeResult } from '../src/lib/db.ts';

export interface Env {
  DB: any;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
}

export interface ScheduledEvent {
  cron: string;
  type: string;
  scheduledTime: number; // Unix timestamp in milliseconds
}

export interface ExecutionContext {
  waitUntil(promise: Promise<any>): void;
  passThroughOnException(): void;
}

/**
 * Core scheduled event handler logic for hourly closed opportunity cleanup.
 *
 * @param event - Cloudflare ScheduledEvent or simulated cron event
 * @param env - Worker environment containing the D1 database binding 'DB'
 * @param ctx - Optional Cloudflare execution context supporting waitUntil
 */
export async function handleScheduled(
  event: ScheduledEvent | any,
  env: Env,
  ctx?: ExecutionContext
): Promise<PurgeResult> {
  if (!env || !env.DB) {
    throw new Error(
      "Missing required D1 database binding 'DB' in cleanup worker environment."
    );
  }

  // Use event.scheduledTime (UTC epoch ms) if provided by Cloudflare Cron Trigger, otherwise current time
  const referenceTime = event?.scheduledTime
    ? new Date(event.scheduledTime)
    : new Date();

  const result = await purgeExpiredClosedOpportunities(env.DB, referenceTime);
  return result;
}

export default {
  /**
   * Cloudflare Cron Trigger entrypoint.
   */
  async scheduled(
    event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(handleScheduled(event, env, ctx));
    } else {
      await handleScheduled(event, env, ctx);
    }
  },

  /**
   * HTTP handler: Read-only health check.
   *
   * Security constraint: HTTP requests CANNOT trigger database mutations or deletions.
   * All cleanup operations are triggered exclusively via the Cloudflare Cron engine (scheduled handler).
   */
  async fetch(
    request: Request,
    _env: Env,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    // Only GET requests to /health or / are accepted for liveness verification
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (url.pathname === '/health' || url.pathname === '/') {
      return new Response(
        JSON.stringify({
          status: 'ok',
          worker: 'taskbridge-cleanup',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    return new Response('Not Found', { status: 404 });
  },
};
