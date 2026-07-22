import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalStorage } from '../src/storage/local-storage.mjs';

test('local trash operation is idempotent for deletion recovery', async (context) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'photo-tagger-local-storage-'));
  const storage = new LocalStorage({
    photosDir: path.join(temp, 'photos'),
    trashDir: path.join(temp, 'trash')
  });
  context.after(() => rm(temp, { recursive: true, force: true }));
  await storage.init();
  const id = 'df04d3ae-f1da-4478-915a-b4d5bed528ac';
  await storage.uploadPhoto({ assetId: id, buffer: Buffer.from('photo') });

  await storage.trashPhoto(id);
  await assert.doesNotReject(() => storage.trashPhoto(id));
});
