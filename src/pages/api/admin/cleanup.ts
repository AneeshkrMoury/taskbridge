export const prerender = false;

import type { APIRoute } from 'astro';
import { getD1, purgeExpiredClosedOpportunities } from '../../../lib/db.ts';

export const POST: APIRoute = async (context) => {
  try {
    const db = await getD1(context.locals);
    const result = await purgeExpiredClosedOpportunities(db);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message || 'Cleanup operation failed' }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
};
