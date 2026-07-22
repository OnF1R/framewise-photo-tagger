import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('gallery updates announce only the result summary', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const summary = html.match(/<p\b[^>]*\bid="librarySummary"[^>]*>/u)?.[0] ?? '';
  const gallery = html.match(/<section\b[^>]*\bid="gallery"[^>]*>/u)?.[0] ?? '';

  assert.match(summary, /\brole="status"/u);
  assert.match(summary, /\baria-live="polite"/u);
  assert.match(summary, /\baria-atomic="true"/u);
  assert.doesNotMatch(gallery, /\baria-live=/u);
  assert.match(gallery, /\baria-busy="true"/u);
});
