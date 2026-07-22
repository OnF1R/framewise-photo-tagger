import assert from 'node:assert/strict';
import test from 'node:test';
import { extractComfyTags, normalizeTagName, parseTagText } from '../src/lib/tag-utils.mjs';

test('normalizeTagName collapses unicode spaces and ignores case', () => {
  assert.equal(normalizeTagName('  Ночной\u00a0 ГОРОД  '), 'ночной город');
});

test('parseTagText accepts common tagger formats and removes duplicates', () => {
  assert.deepEqual(
    parseTagText(['portrait, Blue sky\noutdoor', '  blue   sky ; #cinematic  ']),
    ['portrait', 'Blue sky', 'outdoor', 'cinematic']
  );
});

test('extractComfyTags reads the configured node and field only', () => {
  const payload = {
    prompt_1: {
      outputs: {
        '17': { text: ['cat, window, warm light'] },
        '99': { text: ['must not leak'] }
      }
    }
  };

  assert.deepEqual(extractComfyTags(payload, {
    promptId: 'prompt_1',
    outputNodeId: '17',
    outputField: 'text'
  }), ['cat', 'window', 'warm light']);
});
