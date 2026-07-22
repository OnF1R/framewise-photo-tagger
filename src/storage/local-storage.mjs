import { createReadStream } from 'node:fs';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../lib/errors.mjs';

function safeId(value) {
  const id = String(value ?? '');
  if (!/^[0-9a-f-]{36}$/iu.test(id)) {
    throw new AppError('Некорректный идентификатор файла', { status: 400, code: 'INVALID_FILE_ID' });
  }
  return id;
}

export class LocalStorage {
  constructor({ photosDir, trashDir }) {
    this.photosDir = photosDir;
    this.trashDir = trashDir;
    this.name = 'local';
  }

  async init() {
    await Promise.all([
      mkdir(this.photosDir, { recursive: true }),
      mkdir(this.trashDir, { recursive: true })
    ]);
  }

  async uploadPhoto({ assetId, buffer }) {
    const id = safeId(assetId);
    await writeFile(path.join(this.photosDir, id), buffer, { flag: 'wx' });
    return { id, size: buffer.length };
  }

  async getPhoto(storageId) {
    const id = safeId(storageId);
    const filePath = path.join(this.photosDir, id);
    try {
      const info = await stat(filePath);
      return {
        status: 200,
        size: info.size,
        body: createReadStream(filePath)
      };
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new AppError('Файл фотографии не найден', { status: 404, code: 'PHOTO_FILE_NOT_FOUND' });
      }
      throw error;
    }
  }

  async getThumbnail(storageId) {
    return this.getPhoto(storageId);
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
    const id = safeId(storageId);
    const source = path.join(this.photosDir, id);
    try {
      await rename(source, path.join(this.trashDir, `${Date.now()}-${id}`));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try {
        await stat(source);
      } catch (sourceError) {
        if (sourceError.code === 'ENOENT') return;
        throw sourceError;
      }
      throw error;
    }
  }

  async checkConnection() {
    await this.init();
    return { connected: true, provider: 'local' };
  }
}
