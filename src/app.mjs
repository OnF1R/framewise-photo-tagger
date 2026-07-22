import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { AppError, assert } from './lib/errors.mjs';
import { detectImageMime, sanitizeFileName } from './lib/image-utils.mjs';
import { readBuffer, readJson, sendJson, setSecurityHeaders } from './lib/http-utils.mjs';

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function serializePhoto(photo) {
  const { storageId, ...safe } = photo;
  const id = encodeURIComponent(photo.id);
  return {
    ...safe,
    contentUrl: `/api/photos/${id}/content`,
    thumbnailUrl: `/api/photos/${id}/thumbnail`
  };
}

function clientIp(request, config) {
  if (config.trustProxy) {
    const forwarded = String(request.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    if (isIP(forwarded)) return forwarded;
  }
  return String(request.socket.remoteAddress ?? 'unknown');
}

function checkOrigin(request, config) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    return;
  }
  const origin = request.headers.origin;
  if (!origin) {
    return;
  }
  const forwardedProto = config.trustProxy
    ? String(request.headers['x-forwarded-proto'] ?? 'http').split(',')[0]
    : 'http';
  const expected = config.publicUrl
    ? new URL(config.publicUrl).origin
    : `${forwardedProto}://${request.headers.host}`;
  assert(origin === expected, 'Запрос пришёл с другого origin', {
    status: 403,
    code: 'ORIGIN_MISMATCH'
  });
}

function parseRequestUrl(request) {
  try {
    return new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  } catch (cause) {
    throw new AppError('Некорректный HTTP-запрос', {
      status: 400,
      code: 'INVALID_REQUEST',
      cause
    });
  }
}

async function connectionState(check, provider) {
  try {
    return await check();
  } catch (error) {
    return { connected: false, provider, reason: error.code || 'connection_failed' };
  }
}

export function createHandler({ config, repository, storage, comfy, jobManager, auth, publicDir }) {
  let activeUploads = 0;
  return async function handler(request, response) {
    setSecurityHeaders(response);

    try {
      const url = parseRequestUrl(request);
      if (url.pathname === '/healthz') {
        return sendJson(response, 200, { ok: true });
      }

      if (url.pathname === '/readyz') {
        const storageStatus = await connectionState(() => storage.checkConnection(), storage.name);
        return sendJson(response, storageStatus.connected ? 200 : 503, {
          ok: Boolean(storageStatus.connected),
          storage: { connected: Boolean(storageStatus.connected), provider: storage.name }
        });
      }

      if (url.pathname === '/api/session' && request.method === 'GET') {
        return sendJson(response, 200, {
          authenticated: auth.isAuthenticated(request),
          authRequired: auth.required
        });
      }

      if (url.pathname === '/api/login' && request.method === 'POST') {
        checkOrigin(request, config);
        const body = await readJson(request, 16 * 1024);
        const result = auth.login(body.password, clientIp(request, config));
        if (!result.ok) {
          return sendJson(response, result.throttled ? 429 : 401, {
            error: {
              code: result.throttled ? 'LOGIN_THROTTLED' : 'INVALID_PASSWORD',
              message: result.throttled ? 'Слишком много попыток. Попробуйте позже.' : 'Неверный пароль'
            }
          });
        }
        return sendJson(response, 200, { authenticated: true }, { 'Set-Cookie': result.cookie });
      }

      if (url.pathname.startsWith('/api/')) {
        if (!auth.isAuthenticated(request)) {
          return sendJson(response, 401, { error: { code: 'UNAUTHORIZED', message: 'Нужен вход в приложение' } });
        }
        checkOrigin(request, config);

        if (url.pathname === '/api/logout' && request.method === 'POST') {
          return sendJson(response, 200, { authenticated: false }, { 'Set-Cookie': auth.clearCookie() });
        }

        if (url.pathname === '/api/status' && request.method === 'GET') {
          const [storageStatus, comfyStatus] = await Promise.all([
            connectionState(() => storage.checkConnection(), storage.name),
            comfy.checkConnection()
          ]);
          return sendJson(response, 200, {
            storage: storageStatus,
            comfy: comfyStatus,
            limits: {
              maxUploadBytes: config.maxUploadBytes,
              maxConcurrentUploads: config.maxConcurrentUploads
            }
          });
        }

        if (url.pathname === '/api/photos' && request.method === 'GET') {
          return sendJson(response, 200, { photos: repository.listPhotos().map(serializePhoto) });
        }

        if (url.pathname === '/api/photos' && request.method === 'POST') {
          assert(activeUploads < (config.maxConcurrentUploads ?? 2), 'Слишком много одновременных загрузок', {
            status: 429,
            code: 'UPLOAD_BUSY'
          });
          activeUploads += 1;
          try {
            const buffer = await readBuffer(request, config.maxUploadBytes);
            const mimeType = detectImageMime(buffer);
            assert(mimeType, 'Поддерживаются JPG, PNG, GIF, WebP и AVIF', {
              status: 415,
              code: 'UNSUPPORTED_IMAGE'
            });
            const originalName = sanitizeFileName(url.searchParams.get('name'), mimeType);
            const photo = repository.createPhoto({ originalName, mimeType, size: buffer.length });
            try {
              const stored = await storage.uploadPhoto({
                assetId: photo.id,
                buffer,
                name: originalName,
                mimeType
              });
              const ready = repository.markPhotoReady(photo.id, stored.id, stored.size ?? buffer.length);
              return sendJson(response, 201, { photo: serializePhoto(ready) });
            } catch (error) {
              repository.markPhotoFailed(photo.id, error.message);
              throw error;
            }
          } finally {
            activeUploads -= 1;
          }
        }

        let match = url.pathname.match(/^\/api\/photos\/([0-9a-f-]{36})\/thumbnail$/iu);
        if (match && ['GET', 'HEAD'].includes(request.method)) {
          const photo = repository.requireReadyPhoto(match[1]);
          const file = await storage.getThumbnail(photo.storageId);
          response.writeHead(file.status, {
            'Content-Type': file.mimeType || photo.mimeType,
            'Cache-Control': 'private, max-age=300',
            ...(file.size ? { 'Content-Length': file.size } : {})
          });
          if (request.method === 'HEAD') {
            file.body.destroy();
            response.end();
            return;
          }
          response.once('close', () => file.body.destroy());
          file.body.on('error', (error) => response.destroy(error));
          file.body.pipe(response);
          return;
        }

        match = url.pathname.match(/^\/api\/photos\/([0-9a-f-]{36})\/content$/iu);
        if (match && ['GET', 'HEAD'].includes(request.method)) {
          const photo = repository.requireReadyPhoto(match[1]);
          const file = await storage.getPhoto(photo.storageId, request.headers.range);
          const headers = {
            'Content-Type': photo.mimeType,
            'Cache-Control': 'private, max-age=300',
            ...(file.size ? { 'Content-Length': file.size } : {}),
            ...(file.contentRange ? { 'Content-Range': file.contentRange, 'Accept-Ranges': 'bytes' } : {})
          };
          response.writeHead(file.status, headers);
          if (request.method === 'HEAD') {
            file.body.destroy();
            response.end();
            return;
          }
          response.once('close', () => file.body.destroy());
          file.body.on('error', (error) => response.destroy(error));
          file.body.pipe(response);
          return;
        }

        match = url.pathname.match(/^\/api\/photos\/([0-9a-f-]{36})$/iu);
        if (match && request.method === 'PATCH') {
          const body = await readJson(request);
          assert(Array.isArray(body.tagIds), 'tagIds должен быть массивом', {
            status: 400,
            code: 'INVALID_TAGS'
          });
          return sendJson(response, 200, { photo: serializePhoto(repository.setPhotoTags(match[1], body.tagIds)) });
        }
        if (match && request.method === 'DELETE') {
          const photo = repository.beginPhotoDeletion(match[1]);
          await storage.trashPhoto(photo.storageId);
          repository.deletePhotoRecord(photo.id);
          return sendJson(response, 200, { deleted: true });
        }

        match = url.pathname.match(/^\/api\/photos\/([0-9a-f-]{36})\/auto-tag$/iu);
        if (match && request.method === 'POST') {
          const job = jobManager.enqueue(match[1]);
          return sendJson(response, 202, { job });
        }

        match = url.pathname.match(/^\/api\/photos\/([0-9a-f-]{36})\/suggestions\/accept$/iu);
        if (match && request.method === 'POST') {
          const body = await readJson(request);
          assert(body.names === undefined || Array.isArray(body.names), 'names должен быть массивом', {
            status: 400,
            code: 'INVALID_SUGGESTIONS'
          });
          return sendJson(response, 200, {
            photo: serializePhoto(repository.acceptSuggestions(match[1], body.names))
          });
        }

        match = url.pathname.match(/^\/api\/photos\/([0-9a-f-]{36})\/suggestions$/iu);
        if (match && request.method === 'DELETE') {
          return sendJson(response, 200, {
            photo: serializePhoto(repository.rejectSuggestions(match[1]))
          });
        }

        if (url.pathname === '/api/tags' && request.method === 'GET') {
          return sendJson(response, 200, { tags: repository.listTags() });
        }
        if (url.pathname === '/api/tags' && request.method === 'POST') {
          const body = await readJson(request);
          return sendJson(response, 201, { tag: repository.createTag({
            name: body.name,
            color: body.color,
            source: 'manual'
          }) });
        }

        match = url.pathname.match(/^\/api\/tags\/([0-9a-f-]{36})$/iu);
        if (match && request.method === 'PATCH') {
          return sendJson(response, 200, { tag: repository.updateTag(match[1], await readJson(request)) });
        }
        if (match && request.method === 'DELETE') {
          return sendJson(response, 200, repository.deleteTag(match[1]));
        }

        if (url.pathname === '/api/bulk/tags' && request.method === 'POST') {
          const body = await readJson(request);
          assert(Array.isArray(body.photoIds) && Array.isArray(body.tagIds), 'photoIds и tagIds должны быть массивами', {
            status: 400,
            code: 'INVALID_BULK_REQUEST'
          });
          const mode = body.mode === 'remove' ? 'remove' : 'add';
          const updated = repository.bulkUpdatePhotoTags(body.photoIds, body.tagIds, mode).map(serializePhoto);
          return sendJson(response, 200, { photos: updated });
        }

        if (url.pathname === '/api/jobs' && request.method === 'GET') {
          return sendJson(response, 200, { jobs: repository.listJobs(url.searchParams.get('limit')) });
        }
        match = url.pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})$/iu);
        if (match && request.method === 'GET') {
          const job = repository.getJob(match[1]);
          assert(job, 'Задание не найдено', { status: 404, code: 'JOB_NOT_FOUND' });
          return sendJson(response, 200, { job });
        }

        throw new AppError('API-метод не найден', { status: 404, code: 'NOT_FOUND' });
      }

      if (!['GET', 'HEAD'].includes(request.method)) {
        throw new AppError('Метод не поддерживается', { status: 405, code: 'METHOD_NOT_ALLOWED' });
      }
      const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const filePath = path.resolve(publicDir, requested);
      if (!filePath.startsWith(`${path.resolve(publicDir)}${path.sep}`) && filePath !== path.resolve(publicDir, 'index.html')) {
        throw new AppError('Файл не найден', { status: 404, code: 'NOT_FOUND' });
      }
      let info;
      try {
        info = await stat(filePath);
      } catch {
        throw new AppError('Файл не найден', { status: 404, code: 'NOT_FOUND' });
      }
      if (!info.isFile()) {
        throw new AppError('Файл не найден', { status: 404, code: 'NOT_FOUND' });
      }
      response.writeHead(200, {
        'Content-Type': STATIC_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600'
      });
      if (request.method === 'HEAD') {
        response.end();
      } else {
        createReadStream(filePath).pipe(response);
      }
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      const appError = error instanceof AppError ? error : new AppError('Внутренняя ошибка приложения', { cause: error });
      if (!appError.expose) {
        console.error(error);
      }
      sendJson(response, appError.status, {
        error: {
          code: appError.code,
          message: appError.expose ? appError.message : 'Внутренняя ошибка приложения'
        }
      });
    }
  };
}
