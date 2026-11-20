
import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

export const CATEGORY_SLUGS = [
  'ai-training',
  'coding',
  'data-annotation',
  'expert-projects',
  'language-projects',
  'other-opportunities',
] as const;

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

const listingSchema = z
  .object({
    name: z.string(),
    slug: z.string(),
    url: z.string().url().optional(),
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

    status: z.enum(['draft', 'open', 'closed', 'expired']).default('draft'),
    linkType: z.enum(['direct', 'referral']).default('direct'),

    featured: z.boolean().default(false),
    favicon: z.string().default(''),
  })
  .superRefine((data, ctx) => {
    if (data.status !== 'draft') {
      if (!data.url || data.url.trim() === '') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'A valid application URL is required for open, closed, or expired listings',
          path: ['url'],
        });
      }
    }
  });

const categorySchema = z.object({
  name: z.string(),
  slug: z.string(),
  description: z.string().default(''),
  icon: z.string().default(''),
  order: z.number().default(0),
});

const pageSchema = z.object({
  title: z.string(),
  slug: z.string(),
  body: z.string().default(''),
  inFooter: z.boolean().default(true),
  order: z.number().default(0),
});

const listings = defineCollection({
  loader: glob({
    pattern: '**/*.json',
    base: './src/content/listings',
  }),
  schema: listingSchema,
});

const categories = defineCollection({
  loader: glob({
    pattern: '**/*.json',
    base: './src/content/categories',
  }),
  schema: categorySchema,
});

const pages = defineCollection({
  loader: glob({
    pattern: '**/*.json',
    base: './src/content/pages',
  }),
  schema: pageSchema,
});

export const collections = { listings, categories, pages };
