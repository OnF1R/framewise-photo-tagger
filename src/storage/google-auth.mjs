import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AppError } from '../lib/errors.mjs';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

async function parseJsonResponse(response, context) {
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const detail = payload.error_description || payload.error?.message || payload.error || response.statusText;
    throw new AppError(`${context}: ${detail}`, { status: 502, code: 'GOOGLE_AUTH_ERROR', expose: true });
  }
  return payload;
}

class CachedTokenProvider {
  constructor(fetchImpl = fetch) {
    this.fetch = fetchImpl;
    this.cached = null;
  }

  async getToken() {
    if (this.cached && this.cached.expiresAt - Date.now() > 60_000) {
      return this.cached.value;
    }
    const token = await this.refresh();
    this.cached = {
      value: token.accessToken,
      expiresAt: Date.now() + token.expiresIn * 1000
    };
    return token.accessToken;
  }

  invalidate() {
    this.cached = null;
  }
}

export class RefreshTokenProvider extends CachedTokenProvider {
  constructor({ clientId, clientSecret, refreshToken }, fetchImpl = fetch) {
    super(fetchImpl);
    this.credentials = { clientId, clientSecret, refreshToken };
  }

  async refresh() {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new AppError('Для Google OAuth нужны GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET и GOOGLE_REFRESH_TOKEN', {
        code: 'CONFIG_ERROR',
        expose: true
      });
    }
    const response = await this.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
      }),
      signal: AbortSignal.timeout(15_000)
    });
    const payload = await parseJsonResponse(response, 'Google OAuth не выдал access token');
    return { accessToken: payload.access_token, expiresIn: Number(payload.expires_in || 3600) };
  }
}

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export class ServiceAccountTokenProvider extends CachedTokenProvider {
  constructor(credentials, fetchImpl = fetch) {
    super(fetchImpl);
    this.credentials = credentials;
  }

  async refresh() {
    const { client_email: email, private_key: privateKey, private_key_id: keyId } = this.credentials;
    if (!email || !privateKey) {
      throw new AppError('Некорректные credentials service account', { code: 'CONFIG_ERROR', expose: true });
    }
    const issuedAt = Math.floor(Date.now() / 1000);
    const header = encodeJson({ alg: 'RS256', typ: 'JWT', ...(keyId ? { kid: keyId } : {}) });
    const claims = encodeJson({
      iss: email,
      scope: 'https://www.googleapis.com/auth/drive',
      aud: TOKEN_URL,
      iat: issuedAt,
      exp: issuedAt + 3600
    });
    const unsigned = `${header}.${claims}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const assertion = `${unsigned}.${signer.sign(privateKey, 'base64url')}`;

    const response = await this.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      }),
      signal: AbortSignal.timeout(15_000)
    });
    const payload = await parseJsonResponse(response, 'Google service account не выдал access token');
    return { accessToken: payload.access_token, expiresIn: Number(payload.expires_in || 3600) };
  }
}

export async function createGoogleTokenProvider(config, fetchImpl = fetch) {
  if (config.authMode === 'oauth') {
    return new RefreshTokenProvider(config, fetchImpl);
  }
  if (config.authMode !== 'service-account') {
    throw new AppError('GOOGLE_AUTH_MODE должен быть oauth или service-account', {
      code: 'CONFIG_ERROR',
      expose: true
    });
  }

  let raw = config.serviceAccountJson;
  if (!raw && config.serviceAccountFile) {
    raw = await readFile(config.serviceAccountFile, 'utf8');
  }
  if (!raw) {
    throw new AppError('Для service account задайте GOOGLE_SERVICE_ACCOUNT_JSON или GOOGLE_SERVICE_ACCOUNT_FILE', {
      code: 'CONFIG_ERROR',
      expose: true
    });
  }
  let credentials;
  try {
    credentials = JSON.parse(raw);
  } catch {
    throw new AppError('Не удалось прочитать JSON service account', { code: 'CONFIG_ERROR', expose: true });
  }
  return new ServiceAccountTokenProvider(credentials, fetchImpl);
}
