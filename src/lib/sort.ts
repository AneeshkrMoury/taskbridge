import type { CollectionEntry } from 'astro:content';

export type Listing = CollectionEntry<'listings'>;
export type SortKey = 'featured' | 'newest' | 'name';

export const SORTS: Record<SortKey, string> = {
  featured: 'Featured',
  newest: 'Newest',
  name: 'A–Z',
};

/**
 * Compare two listings by postedDate (newest first).
 * Safe against missing or invalid dates.
 */
function compareDates(a: Listing, b: Listing): number {
  const timeA = a.data.postedDate ? Date.parse(a.data.postedDate) : NaN;
  const timeB = b.data.postedDate ? Date.parse(b.data.postedDate) : NaN;
  const validA = !isNaN(timeA);
  const validB = !isNaN(timeB);

  if (validA && validB) {
    if (timeB !== timeA) return timeB - timeA;
  } else if (validA) {
    return -1;
  } else if (validB) {
    return 1;
  }
  return 0;
}

/**
 * Order listings:
 * - 'featured' (default): Featured opportunities first, then newest postedDate, with alphabetical fallback.
 * - 'newest': Newest postedDate first, then alphabetical fallback.
 * - 'name': Alphabetical A-Z by opportunity name.
 */
export function sortListings(items: Listing[], key: SortKey = 'featured'): Listing[] {
  const out = [...items];

  switch (key) {
    case 'name':
      return out.sort((a, b) => a.data.name.localeCompare(b.data.name));

    case 'newest':
      return out.sort((a, b) => {
        const dateDiff = compareDates(a, b);
        if (dateDiff !== 0) return dateDiff;
        return a.data.name.localeCompare(b.data.name);
      });

    case 'featured':
    default:
      return out.sort((a, b) => {
        const featA = a.data.featured ? 1 : 0;
        const featB = b.data.featured ? 1 : 0;
        if (featB !== featA) return featB - featA;

        const dateDiff = compareDates(a, b);
        if (dateDiff !== 0) return dateDiff;

        return a.data.name.localeCompare(b.data.name);
      });
  }
}
