import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthService } from '../src/auth.mjs';
import { loadConfig } from '../src/config.mjs';

test('signed session cookie rejects tampering', () => {
  const auth = new AuthService({
    password: 'correct horse battery staple',
    sessionSecret: 'a-secret-long-enough-for-this-test',
    cookieSecure: true,
    ttlSeconds: 3600
  });
  assert.equal(auth.login('wrong', '127.0.0.1').ok, false);
  const login = auth.login('correct horse battery staple', '127.0.0.1');
  assert.equal(login.ok, true);
  assert.match(login.cookie, /HttpOnly; SameSite=Strict/u);
  assert.match(login.cookie, /; Secure/u);

  const cookie = login.cookie.split(';')[0];
  assert.equal(auth.isAuthenticated({ headers: { cookie } }), true);
  assert.equal(auth.isAuthenticated({ headers: { cookie: `${cookie}x` } }), false);
});

test('production requires app secrets and service account requires a Shared Drive', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }, process.cwd()), /APP_PASSWORD/u);
  assert.throws(() => loadConfig({
    NODE_ENV: 'production',
    APP_PASSWORD: 'replace-with-a-long-password',
    SESSION_SECRET: 'replace-with-at-least-32-random-bytes'
  }, process.cwd()), /APP_PASSWORD/u);
  assert.throws(() => loadConfig({
    NODE_ENV: 'production',
    APP_PASSWORD: 'a-long-password',
    SESSION_SECRET: 'a-session-secret-with-at-least-32-chars',
    STORAGE_DRIVER: 'google',
    GOOGLE_AUTH_MODE: 'service-account',
    GOOGLE_DRIVE_FOLDER_ID: 'folder'
  }, process.cwd()), /GOOGLE_SHARED_DRIVE_ID/u);
});

test('development binds to loopback unless explicitly overridden', () => {
  assert.equal(loadConfig({ NODE_ENV: 'development' }, process.cwd()).host, '127.0.0.1');
  assert.equal(loadConfig({ NODE_ENV: 'development', HOST: '0.0.0.0' }, process.cwd()).host, '0.0.0.0');
});
