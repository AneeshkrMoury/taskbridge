export const prerender = false;

import type { APIRoute } from 'astro';
import { getD1, getOpportunityStats } from '../../../lib/db.ts';

export const GET: APIRoute = async (context) => {
  try {
    const db = await getD1(context.locals);
    const stats = await getOpportunityStats(db);

    return new Response(JSON.stringify({ success: true, stats }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    console.error('[admin/api/stats] Error retrieving stats:', err);
    return new Response(JSON.stringify({ error: err.message || 'Failed to fetch database stats' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
