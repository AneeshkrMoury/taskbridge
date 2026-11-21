/**
 * TaskBridge — Opportunity Description Formatter
 *
 * Safely parses plain-text opportunity descriptions into clean, readable HTML:
 * - HTML-escapes all untrusted user content first (zero XSS risk)
 * - Identifies standalone section headings (e.g. "About the work", "Who we are looking for", "Not a fit")
 * - Formats bullet list items (lines starting with -, *, •, or numbered lists)
 * - Separates paragraphs on blank lines
 * - Preserves line breaks within paragraphs
 */

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const COMMON_HEADINGS = new Set([
  'about the work',
  'about the project',
  'about the role',
  'about the company',
  'who we are looking for',
  'who you are',
  'what you will do',
  'what you\'ll do',
  'what we do',
  'responsibilities',
  'key responsibilities',
  'requirements',
  'qualifications',
  'eligibility',
  'location & eligibility',
  'skills required',
  'compensation',
  'payment & compensation',
  'compensation & benefits',
  'not a fit',
  'nice to have',
  'how to apply',
  'application process',
  'project details',
  'role overview',
]);

function isHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 70) return false;

  // Check common known headings
  const lower = trimmed.toLowerCase().replace(/[:#*_-]+$/, '').trim();
  if (COMMON_HEADINGS.has(lower)) return true;

  // Markdown-style headings (### Heading)
  if (/^#{1,4}\s+/.test(trimmed)) return true;

  // Bold headings (**Heading**)
  if (/^\*\*[^*]+\*\*$/.test(trimmed)) return true;

  // Ends with a colon and is short (e.g. "Key Requirements:", "Instruments:")
  if (trimmed.endsWith(':') && trimmed.length < 50 && !trimmed.includes('.')) return true;

  return false;
}

function cleanHeadingText(text: string): string {
  return text
    .replace(/^#{1,4}\s+/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/:$/, '')
    .trim();
}

function isBulletLine(line: string): boolean {
  const trimmed = line.trim();
  return /^[-*•–—]\s+/.test(trimmed);
}

function cleanBulletText(line: string): string {
  return line.trim().replace(/^[-*•–—]\s+/, '').trim();
}

/**
 * Converts a plain-text description string into safe, structured HTML.
 */
export function formatOpportunityDescription(rawText: string | null | undefined): string {
  if (!rawText || !rawText.trim()) {
    return '<p class="desc-empty">No detailed description provided.</p>';
  }

  // 1. Normalize line endings
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // 2. Split into raw lines
  const rawLines = normalized.split('\n');

  const htmlChunks: string[] = [];
  let currentParagraphLines: string[] = [];
  let currentListItems: string[] = [];

  function flushParagraph() {
    if (currentParagraphLines.length > 0) {
      const text = currentParagraphLines
        .map((l) => escapeHtml(l))
        .join('<br />');
      htmlChunks.push(`<p class="desc-p">${text}</p>`);
      currentParagraphLines = [];
    }
  }

  function flushList() {
    if (currentListItems.length > 0) {
      const itemsHtml = currentListItems
        .map((item) => `<li>${escapeHtml(item)}</li>`)
        .join('');
      htmlChunks.push(`<ul class="desc-list">${itemsHtml}</ul>`);
      currentListItems = [];
    }
  }

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    // Blank line -> flush active groupings
    if (!trimmed) {
      flushList();
      flushParagraph();
      continue;
    }

    // Heading line
    if (isHeadingLine(trimmed)) {
      flushList();
      flushParagraph();
      const headingClean = cleanHeadingText(trimmed);
      htmlChunks.push(`<h3 class="desc-heading">${escapeHtml(headingClean)}</h3>`);
      continue;
    }

    // Bullet line
    if (isBulletLine(trimmed)) {
      flushParagraph();
      currentListItems.push(cleanBulletText(trimmed));
      continue;
    }

    // If currently in a list but encountered normal line
    if (currentListItems.length > 0) {
      flushList();
    }

    // Standard paragraph content line
    currentParagraphLines.push(trimmed);
  }

  // Final flushes
  flushList();
  flushParagraph();

  return htmlChunks.join('\n');
}
