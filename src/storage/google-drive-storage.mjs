import { Readable } from 'node:stream';
import { AppError } from '../lib/errors.mjs';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_UPLOAD_RECOVERY_ATTEMPTS = 3;

function escapeQuery(value) {
  return String(value).replace(/\\/gu, '\\\\').replace(/'/gu, "\\'");
}

function isGoogleThumbnailUrl(url) {
  return url.protocol === 'https:' && [
    'googleusercontent.com',
    'google.com'
  ].some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
}

async function driveError(response, context) {
  let detail = response.statusText;
  try {
    const payload = await response.json();
    detail = payload.error?.message || detail;
  } catch {
    // Google may return an empty body for proxy/network errors.
  }
  return new AppError(`${context}: ${detail}`, {
    status: response.status === 404 ? 404 : 502,
    code: response.status === 404 ? 'PHOTO_FILE_NOT_FOUND' : 'GOOGLE_DRIVE_ERROR',
    expose: true
  });
}

export class GoogleDriveStorage {
  constructor(config, tokenProvider, fetchImpl = fetch) {
    this.config = config;
    this.tokenProvider = tokenProvider;
    this.fetch = fetchImpl;
    this.name = 'google';
  }

  async init() {
    await this.checkConnection();
  }

  withDriveParams(url) {
    url.searchParams.set('supportsAllDrives', 'true');
    return url;
  }

  async request(url, options = {}, retry = true) {
    const token = await this.tokenProvider.getToken();
    const { headerTimeoutMs = 30_000, signal, ...fetchOptions } = options;
    const controller = signal ? null : new AbortController();
    const timeout = controller ? setTimeout(() => controller.abort(), headerTimeoutMs) : null;
    let response;
    try {
      response = await this.fetch(url, {
        ...fetchOptions,
        headers: {
          Authorization: `Bearer ${token}`,
          ...fetchOptions.headers
        },
        signal: signal ?? controller.signal
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    if (response.status === 401 && retry) {
      this.tokenProvider.invalidate();
      return this.request(url, options, false);
    }
    return response;
  }

  async checkConnection() {
    const url = this.withDriveParams(new URL(`${DRIVE_API}/files/${encodeURIComponent(this.config.folderId)}`));
    url.searchParams.set('fields', 'id,name,mimeType,driveId');
    const response = await this.request(url);
    if (!response.ok) {
      throw await driveError(response, 'Не удалось открыть папку Google Drive');
    }
    const folder = await response.json();
    if (folder.mimeType !== 'application/vnd.google-apps.folder') {
      throw new AppError('GOOGLE_DRIVE_FOLDER_ID указывает не на папку', { code: 'CONFIG_ERROR', expose: true });
    }
    return { connected: true, provider: 'google', folderName: folder.name, sharedDriveId: folder.driveId || null };
  }

  listUrl(query) {
    const url = new URL(`${DRIVE_API}/files`);
    url.searchParams.set('q', query);
    url.searchParams.set('spaces', 'drive');
    url.searchParams.set('pageSize', '100');
    url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,parents,appProperties)');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    url.searchParams.set('supportsAllDrives', 'true');
    if (this.config.sharedDriveId) {
      url.searchParams.set('corpora', 'drive');
      url.searchParams.set('driveId', this.config.sharedDriveId);
    }
    return url;
  }

  async findByAssetId(assetId) {
    const query = [
      `'${escapeQuery(this.config.folderId)}' in parents`,
      'trashed = false',
      `appProperties has { key='ptAssetId' and value='${escapeQuery(assetId)}' }`
    ].join(' and ');
    const response = await this.request(this.listUrl(query));
    if (!response.ok) {
      throw await driveError(response, 'Не удалось проверить файл Google Drive');
    }
    const payload = await response.json();
    return payload.files?.[0] ?? null;
  }

  async uploadPhoto({ assetId, buffer, name, mimeType }) {
    const existing = await this.findByAssetId(assetId);
    if (existing) {
      return { id: existing.id, size: Number(existing.size ?? buffer.length), checksum: existing.md5Checksum ?? null };
    }

    const startUrl = this.withDriveParams(new URL(`${DRIVE_UPLOAD_API}/files`));
    startUrl.searchParams.set('uploadType', 'resumable');
    startUrl.searchParams.set('fields', 'id,name,size,md5Checksum');
    const metadata = {
      name,
      parents: [this.config.folderId],
      appProperties: { ptAssetId: assetId, ptSchema: '1' }
    };
    const start = await this.request(startUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(buffer.length)
      },
      body: JSON.stringify(metadata)
    });
    if (!start.ok) {
      throw await driveError(start, 'Google Drive не начал загрузку');
    }
    const sessionUrl = start.headers.get('location');
    if (!sessionUrl) {
      throw new AppError('Google Drive не вернул URL resumable upload', {
        status: 502,
        code: 'GOOGLE_DRIVE_ERROR',
        expose: true
      });
    }

    try {
      const file = await this.finishResumableUpload(sessionUrl, buffer, mimeType);
      return { id: file.id, size: Number(file.size ?? buffer.length), checksum: file.md5Checksum ?? null };
    } catch (error) {
      const recovered = await this.findByAssetId(assetId).catch(() => null);
      if (recovered) {
        return { id: recovered.id, size: Number(recovered.size ?? buffer.length), checksum: recovered.md5Checksum ?? null };
      }
      throw error;
    }
  }

  acceptedOffset(response) {
    const match = /^bytes=0-(\d+)$/iu.exec(response.headers.get('range') ?? '');
    return match ? Number(match[1]) + 1 : 0;
  }

  async queryUploadStatus(sessionUrl, totalBytes) {
    return this.request(sessionUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': '0',
        'Content-Range': `bytes */${totalBytes}`
      },
      signal: AbortSignal.timeout(30_000)
    }, false);
  }

  async recoverUploadOffset(sessionUrl, totalBytes) {
    const status = await this.queryUploadStatus(sessionUrl, totalBytes);
    if (status.ok) {
      return { file: await status.json() };
    }
    if (status.status === 308) {
      return { offset: this.acceptedOffset(status) };
    }
    throw await driveError(status, 'Google Drive не вернул состояние загрузки');
  }

  async finishResumableUpload(sessionUrl, buffer, mimeType) {
    let offset = 0;
    let recoveryAttempts = 0;

    while (offset < buffer.length) {
      const endExclusive = Math.min(offset + UPLOAD_CHUNK_BYTES, buffer.length);
      let response;
      try {
        response = await this.request(sessionUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': mimeType,
            'Content-Length': String(endExclusive - offset),
            'Content-Range': `bytes ${offset}-${endExclusive - 1}/${buffer.length}`
          },
          body: buffer.subarray(offset, endExclusive),
          signal: AbortSignal.timeout(120_000)
        }, false);
      } catch (error) {
        if (recoveryAttempts >= MAX_UPLOAD_RECOVERY_ATTEMPTS) throw error;
        recoveryAttempts += 1;
        const recovered = await this.recoverUploadOffset(sessionUrl, buffer.length);
        if (recovered.file) return recovered.file;
        if (recovered.offset > offset) recoveryAttempts = 0;
        offset = recovered.offset;
        continue;
      }

      if (response.ok) {
        return response.json();
      }
      if (response.status === 308) {
        const nextOffset = this.acceptedOffset(response);
        if (nextOffset <= offset) {
          recoveryAttempts += 1;
          if (recoveryAttempts > MAX_UPLOAD_RECOVERY_ATTEMPTS) {
            throw new AppError('Google Drive не принимает следующий фрагмент загрузки', {
              status: 502,
              code: 'GOOGLE_DRIVE_ERROR',
              expose: true
            });
          }
        } else {
          recoveryAttempts = 0;
        }
        offset = nextOffset;
        continue;
      }
      if ([408, 429, 500, 502, 503, 504].includes(response.status) && recoveryAttempts < MAX_UPLOAD_RECOVERY_ATTEMPTS) {
        recoveryAttempts += 1;
        const recovered = await this.recoverUploadOffset(sessionUrl, buffer.length);
        if (recovered.file) return recovered.file;
        if (recovered.offset > offset) recoveryAttempts = 0;
        offset = recovered.offset;
        continue;
      }
      throw await driveError(response, 'Google Drive не завершил загрузку');
    }

    const recovered = await this.recoverUploadOffset(sessionUrl, buffer.length);
    if (recovered.file) return recovered.file;
    throw new AppError('Google Drive не подтвердил завершение загрузки', {
      status: 502,
      code: 'GOOGLE_DRIVE_ERROR',
      expose: true
    });
  }

  async getPhoto(storageId, range) {
    const url = this.withDriveParams(new URL(`${DRIVE_API}/files/${encodeURIComponent(storageId)}`));
    url.searchParams.set('alt', 'media');
    const response = await this.request(url, {
      headers: range ? { Range: range } : {}
    });
    if (!response.ok && response.status !== 206) {
      throw await driveError(response, 'Не удалось скачать фотографию');
    }
    return {
      status: response.status,
      size: Number(response.headers.get('content-length') ?? 0),
      contentRange: response.headers.get('content-range'),
      body: Readable.fromWeb(response.body)
    };
  }

  async getThumbnail(storageId) {
    const metadataUrl = this.withDriveParams(new URL(`${DRIVE_API}/files/${encodeURIComponent(storageId)}`));
    metadataUrl.searchParams.set('fields', 'thumbnailLink,mimeType');
    const metadataResponse = await this.request(metadataUrl);
    if (!metadataResponse.ok) {
      throw await driveError(metadataResponse, 'Не удалось получить миниатюру фотографии');
    }
    const metadata = await metadataResponse.json();
    if (!metadata.thumbnailLink) {
      return this.getPhoto(storageId);
    }
    const thumbnailUrl = new URL(metadata.thumbnailLink);
    if (!isGoogleThumbnailUrl(thumbnailUrl)) {
      return this.getPhoto(storageId);
    }
    const response = await this.request(thumbnailUrl);
    if (!response.ok) {
      throw await driveError(response, 'Не удалось скачать миниатюру фотографии');
    }
    return {
      status: response.status,
      size: Number(response.headers.get('content-length') ?? 0),
      mimeType: response.headers.get('content-type') || metadata.mimeType,
      body: Readable.fromWeb(response.body)
    };
  }

  async getPhotoBuffer(storageId) {
    const response = await this.getPhoto(storageId);
    const chunks = [];
    for await (const chunk of response.body) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async trashPhoto(storageId) {
    const url = this.withDriveParams(new URL(`${DRIVE_API}/files/${encodeURIComponent(storageId)}`));
    url.searchParams.set('fields', 'id,trashed');
    const response = await this.request(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true })
    });
    if (response.status === 404) return;
    if (!response.ok) {
      throw await driveError(response, 'Не удалось переместить фотографию в корзину Drive');
    }
  }
}
