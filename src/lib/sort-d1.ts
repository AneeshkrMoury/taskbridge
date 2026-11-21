/**
 * Sort utility for D1 ListingRecord arrays.
 *
 * Same logic as src/lib/sort.ts but works with ListingRecord directly
 * (uses .postedDate, .featured, .name instead of .data.xxx).
 */
import type { ListingRecord } from './db';

export type SortKey = 'featured' | 'newest' | 'name';

export const SORTS: Record<SortKey, string> = {
  featured: 'Featured',
  newest: 'Newest',
  name: 'A–Z',
};

/**
 * Compare two ListingRecords by postedDate (newest first).
 * Safe against missing or invalid dates.
 */
function compareDates(a: ListingRecord, b: ListingRecord): number {
  const timeA = a.postedDate ? Date.parse(a.postedDate) : NaN;
  const timeB = b.postedDate ? Date.parse(b.postedDate) : NaN;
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
 * Order D1 ListingRecords:
 * - 'featured' (default): Featured first, then newest postedDate, then alphabetical.
 * - 'newest': Newest postedDate first, then alphabetical.
 * - 'name': Alphabetical A-Z by name.
 */
export function sortD1Listings(items: ListingRecord[], key: SortKey = 'featured'): ListingRecord[] {
  const out = [...items];

  switch (key) {
    case 'name':
      return out.sort((a, b) => a.name.localeCompare(b.name));

    case 'newest':
      return out.sort((a, b) => {
        const dateDiff = compareDates(a, b);
        if (dateDiff !== 0) return dateDiff;
        return a.name.localeCompare(b.name);
      });

    case 'featured':
    default:
      return out.sort((a, b) => {
        const featA = a.featured ? 1 : 0;
        const featB = b.featured ? 1 : 0;
        if (featB !== featA) return featB - featA;

        const dateDiff = compareDates(a, b);
        if (dateDiff !== 0) return dateDiff;

        return a.name.localeCompare(b.name);
      });
  }
}
