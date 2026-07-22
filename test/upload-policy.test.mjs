import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('upload concurrency follows the server limit and starts conservatively', async () => {
  const { uploadConcurrencyLimit, uploadWorkersToStart } = await import('../public/upload-policy.js');

  assert.equal(uploadConcurrencyLimit(null), 1);
  assert.equal(uploadConcurrencyLimit({ limits: { maxConcurrentUploads: 1 } }), 1);
  assert.equal(uploadConcurrencyLimit({ limits: { maxConcurrentUploads: 4 } }), 4);
  assert.equal(uploadConcurrencyLimit({ limits: { maxConcurrentUploads: 99 } }), 8);
  assert.equal(uploadConcurrencyLimit({ limits: { maxConcurrentUploads: 'invalid' } }), 1);

  assert.equal(uploadWorkersToStart(null, 0, 4), 1);
  assert.equal(uploadWorkersToStart(null, 1, 3), 0);
  assert.equal(uploadWorkersToStart({ limits: { maxConcurrentUploads: 3 } }, 1, 3), 2);
  assert.equal(uploadWorkersToStart({ limits: { maxConcurrentUploads: 3 } }, 3, 1), 0);
  assert.equal(uploadWorkersToStart({ limits: { maxConcurrentUploads: 3 } }, 2, 0), 0);
});

test('temporary upload saturation uses a bounded backoff', async () => {
  const { uploadBusyRetryDelay } = await import('../public/upload-policy.js');

  assert.equal(uploadBusyRetryDelay(0), 500);
  assert.equal(uploadBusyRetryDelay(1), 1000);
  assert.equal(uploadBusyRetryDelay(4), 5000);
  assert.equal(uploadBusyRetryDelay(23), 5000);
  assert.equal(uploadBusyRetryDelay(24), null);
});

test('the upload queue wires status refresh and transient busy retry policies', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.match(source, /uploadWorkersToStart\(state\.status, state\.uploadWorkers, state\.uploadWorkQueue\.length\)/u);
  assert.match(source, /payload\.error\?\.code === 'UPLOAD_BUSY'/u);
  assert.match(source, /finish\('retrying'\)/u);
  assert.match(source, /outcome !== 'retrying'/u);
  assert.match(source, /state\.status = await api\('\/api\/status'\);[\s\S]*?pumpUploadQueue\(\);/u);
});
