export const prerender = false;

import type { APIRoute } from 'astro';
import {
  getD1,
  listOpportunities,
  createOpportunity,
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

  // Handle skills normalization
  if (typeof data.skills === 'string') {
    data.skills = data.skills
      .split(',')
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
  } else if (!Array.isArray(data.skills)) {
    data.skills = [];
  }

  // Handle boolean featured normalization
  if (typeof data.featured === 'string') {
    data.featured = data.featured === 'true' || data.featured === '1' || data.featured === 'on';
  } else {
    data.featured = Boolean(data.featured);
  }

  // Auto-generate slug if blank and name provided
  if ((!data.slug || !data.slug.trim()) && data.name) {
    data.slug = generateSlug(data.name);
  }

  // Treat empty string dates/category as null/undefined
  if (!data.category || data.category === '') delete data.category;
  if (!data.postedDate || data.postedDate === '') delete data.postedDate;
  if (!data.verifiedDate || data.verifiedDate === '') delete data.verifiedDate;
  if (!data.url || data.url.trim() === '') data.url = '';

  return data;
}

export const GET: APIRoute = async (context) => {
  try {
    const db = await getD1(context.locals);
    const searchParams = context.url.searchParams;

    const filter = {
      search: searchParams.get('search') || undefined,
      status: searchParams.get('status') || undefined,
      category: searchParams.get('category') || undefined,
      page: searchParams.get('page') ? Number(searchParams.get('page')) : 1,
      limit: searchParams.get('limit') ? Number(searchParams.get('limit')) : 20,
    };

    const result = await listOpportunities(db, filter);

    return new Response(JSON.stringify({ success: true, ...result }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    console.error('[admin/api/listings] Error fetching listings:', err);
    return new Response(JSON.stringify({ error: err.message || 'Failed to fetch opportunities' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

export const POST: APIRoute = async (context) => {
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

    const created = await createOpportunity(db, parseResult.data);

    // Trigger Cloudflare Pages deploy hook if public opportunities are affected
    const deployHook = await triggerDeployHook({
      action: 'create',
      next: created,
      locals: context.locals,
    });

    return new Response(
      JSON.stringify({
        success: true,
        listing: created,
        deployHook,
        message: deployHook.message,
      }),
      {
        status: 201,
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );
  } catch (err: any) {
    console.error('[admin/api/listings] Error creating listing:', err);
    const isConflict = err.message && err.message.includes('already in use');
    return new Response(JSON.stringify({ error: err.message || 'Failed to create opportunity' }), {
      status: isConflict ? 409 : 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
