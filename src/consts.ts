const env = (key: string, fallback: string): string =>
  (import.meta.env[key] as string | undefined)?.trim() || fallback;

export const SITE_TITLE = env('SITE_TITLE', 'TaskBridge');

export const SITE_TAGLINE = env(
  'SITE_TAGLINE',
  'Discover verified remote AI projects and opportunities.'
);

export const SITE_DESCRIPTION = env(
  'SITE_DESCRIPTION',
  'Explore verified AI training, coding, data annotation and remote project opportunities.'
);

export const PER_CATEGORY = Number(env('PER_CATEGORY', '10'));
export const PER_PAGE = Number(env('PER_PAGE', '30'));
