export const prerender = false;

import type { APIRoute } from 'astro';
import {
  getD1,
  getOpportunityById,
  updateOpportunity,
  deleteOpportunity,
  opportunityInputSchema,
  generateSlug,
} from '../../../../lib/db.ts';
import { triggerDeployHook } from '../../../../lib/deploy-hook.ts';

async function parseRequestBody(request: Request): Promise<any> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return await request.json();
  }
  if (contentType.includes('form')) {
    const formData = await request.formData();
    const data: Record<string, any> = {};
    for (const [key, value] of formData.entries()) {
      data[key] = value;
    }
    return data;
  }
  return {};
}

function normalizeInput(raw: any) {
  const data = { ...raw };

  if (typeof data.skills === 'string') {
    data.skills = data.skills
      .split(',')
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
  } else if (!Array.isArray(data.skills)) {
    data.skills = [];
  }

  if (typeof data.featured === 'string') {
    data.featured = data.featured === 'true' || data.featured === '1' || data.featured === 'on';
  } else {
    data.featured = Boolean(data.featured);
  }

  if ((!data.slug || !data.slug.trim()) && data.name) {
    data.slug = generateSlug(data.name);
  }

  if (!data.category || data.category === '') delete data.category;
  if (!data.postedDate || data.postedDate === '') delete data.postedDate;
  if (!data.verifiedDate || data.verifiedDate === '') delete data.verifiedDate;
  if (!data.url || data.url.trim() === '') data.url = '';

  return data;
}

export const GET: APIRoute = async (context) => {
  const id = Number(context.params.id);
  if (isNaN(id) || id <= 0) {
    return new Response(JSON.stringify({ error: 'Invalid opportunity ID' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const db = await getD1(context.locals);
    const listing = await getOpportunityById(db, id);

    if (!listing) {
      return new Response(JSON.stringify({ error: `Opportunity with ID ${id} not found` }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ success: true, listing }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    console.error(`[admin/api/listings/${id}] Error:`, err);
    return new Response(JSON.stringify({ error: err.message || 'Server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

export const PUT: APIRoute = async (context) => {
  const id = Number(context.params.id);
  if (isNaN(id) || id <= 0) {
    return new Response(JSON.stringify({ error: 'Invalid opportunity ID' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const db = await getD1(context.locals);
    const rawBody = await parseRequestBody(context.request);
    const normalized = normalizeInput(rawBody);

    const parseResult = opportunityInputSchema.safeParse(normalized);
    if (!parseResult.success) {
      const issues = parseResult.error.issues.map((i) => ({
        field: i.path.join('.'),
        message: i.message,
      }));
      return new Response(
        JSON.stringify({
          error: 'Validation failed',
          issues,
          message: issues.map((i) => `${i.field}: ${i.message}`).join(', '),
        }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    // Fetch previous state before updating to detect public content changes
    const previous = await getOpportunityById(db, id);
    if (!previous) {
      return new Response(JSON.stringify({ error: `Opportunity with ID ${id} not found` }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const updated = await updateOpportunity(db, id, parseResult.data);

    // Trigger Cloudflare Pages deploy hook if public opportunities are affected
    const deployHook = await triggerDeployHook({
      action: 'update',
      previous,
      next: updated,
      locals: context.locals,
    });

    return new Response(
      JSON.stringify({
        success: true,
        listing: updated,
        deployHook,
        message: deployHook.message,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err: any) {
    console.error(`[admin/api/listings/${id}] Error updating:`, err);
    const isConflict = err.message && err.message.includes('already in use');
    const isNotFound = err.message && err.message.includes('not found');
    const status = isNotFound ? 404 : isConflict ? 409 : 500;
    return new Response(JSON.stringify({ error: err.message || 'Failed to update opportunity' }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

export const DELETE: APIRoute = async (context) => {
  const id = Number(context.params.id);
  if (isNaN(id) || id <= 0) {
    return new Response(JSON.stringify({ error: 'Invalid opportunity ID' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const db = await getD1(context.locals);

    // Fetch previous state before deletion to know if public website was affected
    const previous = await getOpportunityById(db, id);
    if (!previous) {
      return new Response(JSON.stringify({ error: `Opportunity with ID ${id} not found` }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    await deleteOpportunity(db, id);

    // Trigger Cloudflare Pages deploy hook if the deleted opportunity was publicly visible
    const deployHook = await triggerDeployHook({
      action: 'delete',
      previous,
      locals: context.locals,
    });

    return new Response(
      JSON.stringify({
        success: true,
        message: deployHook.message,
        id,
        deployHook,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err: any) {
    console.error(`[admin/api/listings/${id}] Error deleting:`, err);
    const isNotFound = err.message && err.message.includes('not found');
    return new Response(JSON.stringify({ error: err.message || 'Failed to delete opportunity' }), {
      status: isNotFound ? 404 : 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
