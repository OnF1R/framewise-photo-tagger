import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import test from 'node:test';
import { createHandler } from '../src/app.mjs';

function rawRequest(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const chunks = [];
    socket.setTimeout(2_000, () => socket.destroy(new Error('raw request timed out')));
    socket.on('connect', () => socket.end(payload));
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
  });
}

test('malformed Host is contained by the HTTP error boundary', async (context) => {
  const handler = createHandler({
    config: {},
    repository: {},
    storage: {},
    comfy: {},
    jobManager: {},
    auth: {},
    publicDir: process.cwd()
  });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const invalidResponse = await rawRequest(port,
    'GET /healthz HTTP/1.1\r\nHost: [\r\nConnection: close\r\n\r\n');
  assert.match(invalidResponse, /^HTTP\/1\.1 400 /u);
  assert.match(invalidResponse, /"code":"INVALID_REQUEST"/u);

  const healthyResponse = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(healthyResponse.status, 200);
  assert.deepEqual(await healthyResponse.json(), { ok: true });
});
