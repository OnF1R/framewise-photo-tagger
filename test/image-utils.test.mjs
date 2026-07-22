import assert from 'node:assert/strict';
import test from 'node:test';
import { detectImageMime, sanitizeFileName } from '../src/lib/image-utils.mjs';

test('detectImageMime trusts signatures rather than client content-type', () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(8)
  ]);
  assert.equal(detectImageMime(png), 'image/png');
  assert.equal(detectImageMime(Buffer.from('<svg></svg>')), null);
});

test('sanitizeFileName strips paths and replaces a spoofed extension', () => {
  assert.equal(sanitizeFileName('../bad<script>.exe', 'image/jpeg'), 'bad script.jpg');
});
