import assert from 'node:assert/strict';
import test from 'node:test';
import { GoogleDriveStorage } from '../src/storage/google-drive-storage.mjs';

function jsonResponse(value, init = {}) {
  return new Response(JSON.stringify(value), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json', ...init.headers }
  });
}

test('Google Drive upload is resumable and carries an app-owned idempotency key', async () => {
  const calls = [];
  const fetchMock = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/drive/v3/files?') && options.method !== 'POST') {
      return jsonResponse({ files: [] });
    }
    if (String(url).includes('/upload/drive/v3/files')) {
      return jsonResponse({}, { headers: { Location: 'https://upload.example/session-1' } });
    }
    if (String(url) === 'https://upload.example/session-1') {
      return jsonResponse({ id: 'drive-file-1', size: '16', md5Checksum: 'abc' });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const tokenProvider = { getToken: async () => 'token', invalidate() {} };
  const storage = new GoogleDriveStorage({ folderId: 'folder-1', sharedDriveId: '' }, tokenProvider, fetchMock);
  const assetId = 'af04d3ae-f1da-4478-915a-b4d5bed528ac';
  const result = await storage.uploadPhoto({
    assetId,
    buffer: Buffer.alloc(16),
    name: 'photo.jpg',
    mimeType: 'image/jpeg'
  });

  assert.equal(result.id, 'drive-file-1');
  const start = calls.find((call) => call.options.method === 'POST');
  assert.equal(JSON.parse(start.options.body).appProperties.ptAssetId, assetId);
  const finish = calls.find((call) => call.options.method === 'PUT');
  assert.equal(finish.options.headers['Content-Range'], 'bytes 0-15/16');
});

test('Google Drive upload resumes from the byte confirmed by a 308 response', async () => {
  const calls = [];
  const buffer = Buffer.alloc(8 * 1024 * 1024 + 16);
  const fetchMock = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/drive/v3/files?') && options.method !== 'POST') {
      return jsonResponse({ files: [] });
    }
    if (String(url).includes('/upload/drive/v3/files')) {
      return jsonResponse({}, { headers: { Location: 'https://upload.example/session-308' } });
    }
    if (String(url) === 'https://upload.example/session-308') {
      const range = options.headers['Content-Range'];
      if (range.startsWith('bytes 0-')) {
        return new Response(null, { status: 308, headers: { Range: 'bytes=0-8388607' } });
      }
      return jsonResponse({ id: 'drive-file-308', size: String(buffer.length) });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const storage = new GoogleDriveStorage(
    { folderId: 'folder-1', sharedDriveId: '' },
    { getToken: async () => 'token', invalidate() {} },
    fetchMock
  );

  const result = await storage.uploadPhoto({
    assetId: 'bf04d3ae-f1da-4478-915a-b4d5bed528ac',
    buffer,
    name: 'large.jpg',
    mimeType: 'image/jpeg'
  });

  assert.equal(result.id, 'drive-file-308');
  const chunkRanges = calls
    .filter((call) => call.url === 'https://upload.example/session-308')
    .map((call) => call.options.headers['Content-Range']);
  assert.deepEqual(chunkRanges, [
    `bytes 0-8388607/${buffer.length}`,
    `bytes 8388608-${buffer.length - 1}/${buffer.length}`
  ]);
});

test('Google Drive queries the session after an interrupted upload and sends only the remainder', async () => {
  const buffer = Buffer.alloc(2 * 1024 * 1024);
  const ranges = [];
  let interrupted = false;
  const fetchMock = async (url, options = {}) => {
    if (String(url).includes('/drive/v3/files?') && options.method !== 'POST') {
      return jsonResponse({ files: [] });
    }
    if (String(url).includes('/upload/drive/v3/files')) {
      return jsonResponse({}, { headers: { Location: 'https://upload.example/session-recovery' } });
    }
    if (String(url) === 'https://upload.example/session-recovery') {
      const range = options.headers['Content-Range'];
      ranges.push(range);
      if (range.startsWith('bytes */')) {
        return new Response(null, { status: 308, headers: { Range: 'bytes=0-1048575' } });
      }
      if (!interrupted) {
        interrupted = true;
        throw new Error('connection reset');
      }
      return jsonResponse({ id: 'drive-file-recovered', size: String(buffer.length) });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const storage = new GoogleDriveStorage(
    { folderId: 'folder-1', sharedDriveId: '' },
    { getToken: async () => 'token', invalidate() {} },
    fetchMock
  );

  const result = await storage.uploadPhoto({
    assetId: 'cf04d3ae-f1da-4478-915a-b4d5bed528ac',
    buffer,
    name: 'recover.jpg',
    mimeType: 'image/jpeg'
  });

  assert.equal(result.id, 'drive-file-recovered');
  assert.deepEqual(ranges, [
    `bytes 0-${buffer.length - 1}/${buffer.length}`,
    `bytes */${buffer.length}`,
    `bytes 1048576-${buffer.length - 1}/${buffer.length}`
  ]);
});

test('Google Drive does not exhaust recovery attempts while each interrupted chunk makes progress', async () => {
  const buffer = Buffer.alloc(40 * 1024 * 1024);
  let acceptedBytes = 0;
  let statusQueries = 0;
  const fetchMock = async (url, options = {}) => {
    if (String(url).includes('/drive/v3/files?') && options.method !== 'POST') {
      return jsonResponse({ files: [] });
    }
    if (String(url).includes('/upload/drive/v3/files')) {
      return jsonResponse({}, { headers: { Location: 'https://upload.example/session-many-recoveries' } });
    }
    if (String(url) === 'https://upload.example/session-many-recoveries') {
      const range = options.headers['Content-Range'];
      if (range.startsWith('bytes */')) {
        statusQueries += 1;
        if (acceptedBytes === buffer.length) {
          return jsonResponse({ id: 'drive-file-many-recoveries', size: String(buffer.length) });
        }
        return new Response(null, { status: 308, headers: { Range: `bytes=0-${acceptedBytes - 1}` } });
      }
      const match = /^bytes (\d+)-(\d+)\//u.exec(range);
      acceptedBytes = Number(match[2]) + 1;
      throw new Error('response lost after chunk was accepted');
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const storage = new GoogleDriveStorage(
    { folderId: 'folder-1', sharedDriveId: '' },
    { getToken: async () => 'token', invalidate() {} },
    fetchMock
  );

  const result = await storage.uploadPhoto({
    assetId: 'ef04d3ae-f1da-4478-915a-b4d5bed528ac',
    buffer,
    name: 'many-recoveries.jpg',
    mimeType: 'image/jpeg'
  });

  assert.equal(result.id, 'drive-file-many-recoveries');
  assert.equal(statusQueries, 5);
});
