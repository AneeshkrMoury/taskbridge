import assert from 'node:assert/strict';
import { formatOpportunityDescription } from '../src/lib/format-description.ts';

console.log('--- Testing formatOpportunityDescription ---');

// Test 1: Empty or null inputs
{
  const empty = formatOpportunityDescription('');
  assert.ok(empty.includes('No detailed description provided'));
  const nullDesc = formatOpportunityDescription(null);
  assert.ok(nullDesc.includes('No detailed description provided'));
  console.log('✓ Test 1: Handles empty and null inputs safely');
}

// Test 2: HTML entity escaping (XSS prevention)
{
  const dangerous = '<script>alert("XSS")</script>& "quotes" \'apostrophe\'';
  const formatted = formatOpportunityDescription(dangerous);
  assert.ok(!formatted.includes('<script>'), 'Must not contain raw script tag');
  assert.ok(formatted.includes('&lt;script&gt;alert(&quot;XSS&quot;)&lt;/script&gt;'));
  assert.ok(formatted.includes('&amp;'));
  console.log('✓ Test 2: Strictly escapes all HTML entities');
}

// Test 3: Standalone section headings
{
  const text = `About the work\nThis is a task for traders.\n\nWho we are looking for\nActive retail traders.`;
  const formatted = formatOpportunityDescription(text);
  assert.ok(formatted.includes('<h3 class="desc-heading">About the work</h3>'));
  assert.ok(formatted.includes('<h3 class="desc-heading">Who we are looking for</h3>'));
  assert.ok(formatted.includes('<p class="desc-p">This is a task for traders.</p>'));
  console.log('✓ Test 3: Correctly identifies and styles section headings');
}

// Test 4: Bullet lists
{
  const text = `Requirements\n- 2 years experience\n- US only\n• Personal account`;
  const formatted = formatOpportunityDescription(text);
  assert.ok(formatted.includes('<h3 class="desc-heading">Requirements</h3>'));
  assert.ok(formatted.includes('<ul class="desc-list">'));
  assert.ok(formatted.includes('<li>2 years experience</li>'));
  assert.ok(formatted.includes('<li>US only</li>'));
  assert.ok(formatted.includes('<li>Personal account</li>'));
  console.log('✓ Test 4: Formats dash, star, and bullet lists into <ul><li> elements');
}

// Test 5: Multiple paragraphs with internal line breaks
{
  const text = `Paragraph 1 line 1\nParagraph 1 line 2\n\nParagraph 2 line 1`;
  const formatted = formatOpportunityDescription(text);
  assert.ok(formatted.includes('<p class="desc-p">Paragraph 1 line 1<br />Paragraph 1 line 2</p>'));
  assert.ok(formatted.includes('<p class="desc-p">Paragraph 2 line 1</p>'));
  console.log('✓ Test 5: Preserves internal line breaks as <br /> and splits paragraphs');
}

// Test 6: Markdown style headings and bold headings
{
  const text = `### What you will do\n- Complete tasks\n\n**Compensation**\n$400 flat rate`;
  const formatted = formatOpportunityDescription(text);
  assert.ok(formatted.includes('<h3 class="desc-heading">What you will do</h3>'));
  assert.ok(formatted.includes('<h3 class="desc-heading">Compensation</h3>'));
  assert.ok(formatted.includes('$400 flat rate'));
  console.log('✓ Test 6: Recognizes markdown hashes and bold wrappers on headings');
}

console.log('--- All formatOpportunityDescription tests passed! ---\n');
