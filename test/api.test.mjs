import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHandler } from '../src/app.mjs';
import { AuthService } from '../src/auth.mjs';
import { createDatabase } from '../src/db.mjs';
import { Repository } from '../src/repository.mjs';
import { LocalStorage } from '../src/storage/local-storage.mjs';

test('API uploads a signed image and keeps custom tags outside storage metadata', async (context) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'photo-tagger-test-'));
  const db = createDatabase();
  const repository = new Repository(db);
  const storage = new LocalStorage({ photosDir: path.join(temp, 'photos'), trashDir: path.join(temp, 'trash') });
  await storage.init();
  const config = { maxUploadBytes: 1024 * 1024, publicUrl: '', auth: {} };
  const auth = new AuthService({ password: '', sessionSecret: 'test', cookieSecure: false, ttlSeconds: 3600 });
  const comfy = { configured: false, checkConnection: async () => ({ connected: false, configured: false }) };
  const jobManager = { enqueue() { throw new Error('not expected'); } };
  const handler = createHandler({ config, repository, storage, comfy, jobManager, auth, publicDir: temp });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(temp, { recursive: true, force: true });
  });

  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(24)
  ]);
  const upload = await fetch(`${baseUrl}/api/photos?name=${encodeURIComponent('Кадр.exe')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: png
  });
  assert.equal(upload.status, 201);
  const photo = (await upload.json()).photo;
  assert.equal(photo.originalName, 'Кадр.png');
  assert.equal(Object.hasOwn(photo, 'storageId'), false);

  const tagResponse = await fetch(`${baseUrl}/api/tags`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Избранное', color: '#5d5fef' })
  });
  const tag = (await tagResponse.json()).tag;
  const update = await fetch(`${baseUrl}/api/photos/${photo.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tagIds: [tag.id] })
  });
  assert.equal(update.status, 200);

  const list = await fetch(`${baseUrl}/api/photos`).then((response) => response.json());
  assert.deepEqual(list.photos[0].tags.map((item) => item.name), ['Избранное']);
  const content = await fetch(`${baseUrl}${list.photos[0].contentUrl}`);
  assert.equal(content.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), png);
  const thumbnail = await fetch(`${baseUrl}${list.photos[0].thumbnailUrl}`);
  assert.equal(thumbnail.status, 200);
  assert.deepEqual(Buffer.from(await thumbnail.arrayBuffer()), png);

  const readiness = await fetch(`${baseUrl}/readyz`);
  assert.equal(readiness.status, 200);
});

test('login rate limit ignores spoofed proxy headers unless proxy trust is explicit', async (context) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'photo-tagger-auth-test-'));
  const db = createDatabase();
  const repository = new Repository(db);
  const storage = new LocalStorage({ photosDir: path.join(temp, 'photos'), trashDir: path.join(temp, 'trash') });
  await storage.init();
  const config = { maxUploadBytes: 1024, maxConcurrentUploads: 1, publicUrl: '', trustProxy: false, auth: {} };
  const auth = new AuthService({
    password: 'correct horse battery staple',
    sessionSecret: 'test-secret-that-is-long-enough-for-hmac',
    cookieSecure: false,
    ttlSeconds: 3600
  });
  const handler = createHandler({
    config,
    repository,
    storage,
    comfy: { configured: false, checkConnection: async () => ({ connected: false, configured: false }) },
    jobManager: { enqueue() { throw new Error('not expected'); } },
    auth,
    publicDir: temp
  });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(temp, { recursive: true, force: true });
  });

  const statuses = [];
  for (let attempt = 0; attempt < 9; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${attempt + 1}` },
      body: JSON.stringify({ password: 'wrong password' })
    });
    statuses.push(response.status);
  }
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401, 401, 401, 429]);
});

test('API enforces the configured upload concurrency limit', async (context) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'photo-tagger-upload-limit-'));
  const db = createDatabase();
  const repository = new Repository(db);
  let releaseUpload;
  let notifyStarted;
  const started = new Promise((resolve) => { notifyStarted = resolve; });
  const storage = {
    name: 'delayed-test',
    checkConnection: async () => ({ connected: true, provider: 'delayed-test' }),
    uploadPhoto: async ({ assetId, buffer }) => {
      notifyStarted();
      await new Promise((resolve) => { releaseUpload = resolve; });
      return { id: assetId, size: buffer.length };
    }
  };
  const config = { maxUploadBytes: 1024, maxConcurrentUploads: 1, publicUrl: '', trustProxy: false, auth: {} };
  const auth = new AuthService({ password: '', sessionSecret: 'test', cookieSecure: false, ttlSeconds: 3600 });
  const handler = createHandler({
    config,
    repository,
    storage,
    comfy: { configured: false, checkConnection: async () => ({ connected: false, configured: false }) },
    jobManager: { enqueue() { throw new Error('not expected'); } },
    auth,
    publicDir: temp
  });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  context.after(async () => {
    releaseUpload?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(temp, { recursive: true, force: true });
  });
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(24)
  ]);

  const first = fetch(`${baseUrl}/api/photos?name=first.png`, { method: 'POST', body: png });
  await started;
  const second = await fetch(`${baseUrl}/api/photos?name=second.png`, { method: 'POST', body: png });
  assert.equal(second.status, 429);
  releaseUpload();
  assert.equal((await first).status, 201);
});
