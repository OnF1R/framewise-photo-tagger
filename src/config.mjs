import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { AppError } from './lib/errors.mjs';

function integer(value, fallback, min, max) {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(parsed, min), max);
}

function boolean(value, fallback = false) {
  if (value == null || value === '') {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function trimUrl(value) {
  return String(value ?? '').trim().replace(/\/+$/u, '');
}

function isExampleSecret(value) {
  return /^(replace-with|change-me|changeme|example[-_])/iu.test(String(value ?? '').trim());
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  const nodeEnv = env.NODE_ENV || 'development';
  const dataDir = path.resolve(cwd, env.DATA_DIR || 'data');
  const storageDriver = (env.STORAGE_DRIVER || 'local').toLowerCase();
  const appPassword = env.APP_PASSWORD || '';
  const sessionSecret = env.SESSION_SECRET || (nodeEnv === 'production' ? '' : randomBytes(32).toString('hex'));

  if (nodeEnv === 'production' && (
    appPassword.length < 12 ||
    sessionSecret.length < 32 ||
    isExampleSecret(appPassword) ||
    isExampleSecret(sessionSecret)
  )) {
    throw new AppError('В production APP_PASSWORD должен быть не короче 12 символов, SESSION_SECRET — 32 символов', {
      code: 'CONFIG_ERROR',
      expose: true
    });
  }
  if (!['local', 'google'].includes(storageDriver)) {
    throw new AppError('STORAGE_DRIVER должен быть local или google', { code: 'CONFIG_ERROR', expose: true });
  }

  const config = {
    nodeEnv,
    host: env.HOST || (nodeEnv === 'production' ? '0.0.0.0' : '127.0.0.1'),
    port: integer(env.PORT, 8080, 1, 65535),
    publicUrl: trimUrl(env.PUBLIC_URL),
    trustProxy: boolean(env.TRUST_PROXY, false),
    dataDir,
    databasePath: path.resolve(dataDir, env.DATABASE_FILE || 'photo-tagger.sqlite'),
    storageDriver,
    maxUploadBytes: integer(env.MAX_UPLOAD_MB, 25, 1, 100) * 1024 * 1024,
    maxConcurrentUploads: integer(env.MAX_CONCURRENT_UPLOADS, 2, 1, 8),
    auth: {
      password: appPassword,
      sessionSecret,
      cookieSecure: boolean(env.COOKIE_SECURE, trimUrl(env.PUBLIC_URL).startsWith('https://')),
      ttlSeconds: integer(env.SESSION_TTL_HOURS, 168, 1, 24 * 90) * 60 * 60
    },
    local: {
      photosDir: path.join(dataDir, 'photos'),
      trashDir: path.join(dataDir, 'trash')
    },
    google: {
      folderId: env.GOOGLE_DRIVE_FOLDER_ID || '',
      sharedDriveId: env.GOOGLE_SHARED_DRIVE_ID || '',
      authMode: (env.GOOGLE_AUTH_MODE || 'oauth').toLowerCase(),
      clientId: env.GOOGLE_CLIENT_ID || '',
      clientSecret: env.GOOGLE_CLIENT_SECRET || '',
      refreshToken: env.GOOGLE_REFRESH_TOKEN || '',
      serviceAccountJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
      serviceAccountFile: env.GOOGLE_SERVICE_ACCOUNT_FILE || ''
    },
    comfy: {
      baseUrl: trimUrl(env.COMFYUI_BASE_URL || env.COMFYUI_URL),
      apiKey: env.COMFYUI_API_KEY || '',
      workflowFile: env.COMFYUI_WORKFLOW_FILE || env.COMFYUI_WORKFLOW_PATH || '',
      inputNodeId: env.COMFYUI_INPUT_NODE_ID || '',
      inputField: env.COMFYUI_INPUT_FIELD || 'image',
      outputNodeId: env.COMFYUI_OUTPUT_NODE_ID || '',
      outputPointer: env.COMFYUI_OUTPUT_POINTER || '/tags',
      outputParser: env.COMFYUI_OUTPUT_PARSER || 'comma',
      uploadSubfolder: env.COMFYUI_UPLOAD_SUBFOLDER || 'photo-tagger',
      connectTimeoutMs: integer(env.COMFYUI_CONNECT_TIMEOUT_MS, 3000, 500, 30000),
      httpTimeoutMs: integer(env.COMFYUI_HTTP_TIMEOUT_MS, 15000, 1000, 120000),
      uploadTimeoutMs: integer(env.COMFYUI_UPLOAD_TIMEOUT_MS, 120000, 5000, 600000),
      jobTimeoutMs: integer(env.COMFYUI_JOB_TIMEOUT_MS, 300000, 5000, 1800000),
      pollIntervalMs: integer(env.COMFYUI_POLL_INTERVAL_MS, 1500, 250, 10000)
    }
  };

  if (storageDriver === 'google' && !config.google.folderId) {
    throw new AppError('Для Google Drive задайте GOOGLE_DRIVE_FOLDER_ID', {
      code: 'CONFIG_ERROR',
      expose: true
    });
  }
  if (storageDriver === 'google' && config.google.authMode === 'service-account' && !config.google.sharedDriveId) {
    throw new AppError('Service account поддерживается только с GOOGLE_SHARED_DRIVE_ID', {
      code: 'CONFIG_ERROR',
      expose: true
    });
  }

  return config;
}
