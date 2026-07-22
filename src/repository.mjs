import { randomUUID } from 'node:crypto';
import { AppError, assert } from './lib/errors.mjs';
import { cleanTagName, normalizeTagName } from './lib/tag-utils.mjs';

const TAG_COLORS = ['#5d5fef', '#e35d8f', '#168c7e', '#d97832', '#3d73c9', '#8a5cc4', '#56803a', '#b94b4b'];

function now() {
  return new Date().toISOString();
}

function validateTagName(value) {
  const name = cleanTagName(value);
  assert(name.length > 0 && name.length <= 60, 'Название тега должно содержать от 1 до 60 символов', {
    status: 400,
    code: 'INVALID_TAG_NAME'
  });
  return { name, normalizedName: normalizeTagName(name) };
}

function colorFor(value) {
  let hash = 0;
  for (const char of normalizeTagName(value)) {
    hash = ((hash << 5) - hash + char.codePointAt(0)) | 0;
  }
  return TAG_COLORS[Math.abs(hash) % TAG_COLORS.length];
}

function validateColor(value, fallbackName) {
  const color = String(value ?? '');
  return /^#[0-9a-f]{6}$/iu.test(color) ? color.toLowerCase() : colorFor(fallbackName);
}

function mapTag(row) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    source: row.source,
    createdAt: row.created_at,
    usageCount: Number(row.usage_count ?? 0)
  };
}

export class Repository {
  constructor(db) {
    this.db = db;
  }

  transaction(callback) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recoverInterruptedJobs() {
    const timestamp = now();
    this.db.prepare(`
      UPDATE auto_tag_jobs
      SET status = 'failed', error = ?, updated_at = ?
      WHERE status IN ('queued', 'running')
    `).run('Приложение было перезапущено. Задание можно запустить повторно.', timestamp);
  }

  createPhoto({ id = randomUUID(), originalName, mimeType, size }) {
    const timestamp = now();
    this.db.prepare(`
      INSERT INTO photos (id, storage_id, original_name, mime_type, size, status, created_at, updated_at)
      VALUES (?, NULL, ?, ?, ?, 'uploading', ?, ?)
    `).run(id, originalName, mimeType, size, timestamp, timestamp);
    return this.getPhoto(id);
  }

  markPhotoReady(id, storageId, size) {
    const result = this.db.prepare(`
      UPDATE photos
      SET storage_id = ?, size = ?, status = 'ready', error = NULL, updated_at = ?
      WHERE id = ?
    `).run(storageId, size, now(), id);
    assert(result.changes === 1, 'Фотография не найдена', { status: 404, code: 'PHOTO_NOT_FOUND' });
    return this.getPhoto(id);
  }

  markPhotoFailed(id, error) {
    this.db.prepare(`
      UPDATE photos SET status = 'failed', error = ?, updated_at = ? WHERE id = ?
    `).run(String(error).slice(0, 500), now(), id);
  }

  deletePhotoRecord(id) {
    const result = this.db.prepare('DELETE FROM photos WHERE id = ?').run(id);
    return { deleted: result.changes === 1 };
  }

  beginPhotoDeletion(id) {
    return this.transaction(() => {
      const photo = this.getPhoto(id);
      assert(photo && ['ready', 'deleting'].includes(photo.status), 'Фотография не найдена', {
        status: 404,
        code: 'PHOTO_NOT_FOUND'
      });
      if (photo.status === 'deleting') return photo;
      assert(!this.getActiveJobForPhoto(id), 'Дождитесь завершения автотеггинга перед удалением фото', {
        status: 409,
        code: 'PHOTO_JOB_ACTIVE'
      });
      const result = this.db.prepare(`
        UPDATE photos SET status = 'deleting', updated_at = ?
        WHERE id = ? AND status = 'ready'
      `).run(now(), id);
      assert(result.changes === 1, 'Фотография уже изменяется', {
        status: 409,
        code: 'PHOTO_BUSY'
      });
      return photo;
    });
  }

  listDeletingPhotos() {
    return this.hydratePhotos(this.db.prepare(`
      SELECT * FROM photos WHERE status = 'deleting' ORDER BY updated_at
    `).all());
  }

  listPhotos() {
    const rows = this.db.prepare(`
      SELECT * FROM photos WHERE status = 'ready' ORDER BY created_at DESC
    `).all();
    return this.hydratePhotos(rows);
  }

  getPhoto(id) {
    const row = this.db.prepare('SELECT * FROM photos WHERE id = ?').get(id);
    if (!row) {
      return null;
    }
    return this.hydratePhotos([row])[0];
  }

  requireReadyPhoto(id) {
    const photo = this.getPhoto(id);
    assert(photo && photo.status === 'ready', 'Фотография не найдена', {
      status: 404,
      code: 'PHOTO_NOT_FOUND'
    });
    return photo;
  }

  hydratePhotos(rows) {
    if (rows.length === 0) {
      return [];
    }

    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(',');
    const tagRows = this.db.prepare(`
      SELECT pt.photo_id, pt.source AS relation_source,
             t.id, t.name, t.color, t.source, t.created_at
      FROM photo_tags pt
      JOIN tags t ON t.id = pt.tag_id
      WHERE pt.photo_id IN (${placeholders})
      ORDER BY t.name COLLATE NOCASE
    `).all(...ids);
    const suggestionRows = this.db.prepare(`
      SELECT photo_id, name, confidence, created_at
      FROM tag_suggestions
      WHERE photo_id IN (${placeholders})
      ORDER BY name COLLATE NOCASE
    `).all(...ids);

    const tagsByPhoto = new Map(ids.map((id) => [id, []]));
    const suggestionsByPhoto = new Map(ids.map((id) => [id, []]));
    for (const row of tagRows) {
      tagsByPhoto.get(row.photo_id).push({ ...mapTag(row), relationSource: row.relation_source });
    }
    for (const row of suggestionRows) {
      suggestionsByPhoto.get(row.photo_id).push({
        name: row.name,
        confidence: row.confidence,
        createdAt: row.created_at
      });
    }

    return rows.map((row) => ({
      id: row.id,
      storageId: row.storage_id,
      originalName: row.original_name,
      mimeType: row.mime_type,
      size: Number(row.size),
      status: row.status,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      autoTaggedAt: row.auto_tagged_at,
      tags: tagsByPhoto.get(row.id),
      suggestions: suggestionsByPhoto.get(row.id)
    }));
  }

  listTags() {
    return this.db.prepare(`
      SELECT t.*, COUNT(pt.photo_id) AS usage_count
      FROM tags t
      LEFT JOIN photo_tags pt ON pt.tag_id = t.id
      GROUP BY t.id
      ORDER BY t.name COLLATE NOCASE
    `).all().map(mapTag);
  }

  createTag({ name: rawName, color, source = 'manual' }) {
    const { name, normalizedName } = validateTagName(rawName);
    const id = randomUUID();
    try {
      this.db.prepare(`
        INSERT INTO tags (id, name, normalized_name, color, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, name, normalizedName, validateColor(color, name), source, now());
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        throw new AppError('Такой тег уже существует', { status: 409, code: 'TAG_EXISTS' });
      }
      throw error;
    }
    return mapTag(this.db.prepare('SELECT *, 0 AS usage_count FROM tags WHERE id = ?').get(id));
  }

  updateTag(id, { name: rawName, color }) {
    const existing = this.db.prepare('SELECT * FROM tags WHERE id = ?').get(id);
    assert(existing, 'Тег не найден', { status: 404, code: 'TAG_NOT_FOUND' });
    const { name, normalizedName } = validateTagName(rawName ?? existing.name);
    try {
      this.db.prepare(`
        UPDATE tags SET name = ?, normalized_name = ?, color = ? WHERE id = ?
      `).run(name, normalizedName, validateColor(color ?? existing.color, name), id);
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        throw new AppError('Такой тег уже существует', { status: 409, code: 'TAG_EXISTS' });
      }
      throw error;
    }
    return mapTag(this.db.prepare(`
      SELECT t.*, COUNT(pt.photo_id) AS usage_count
      FROM tags t LEFT JOIN photo_tags pt ON pt.tag_id = t.id
      WHERE t.id = ? GROUP BY t.id
    `).get(id));
  }

  deleteTag(id) {
    const existing = this.db.prepare(`
      SELECT t.*, COUNT(pt.photo_id) AS usage_count
      FROM tags t LEFT JOIN photo_tags pt ON pt.tag_id = t.id
      WHERE t.id = ? GROUP BY t.id
    `).get(id);
    assert(existing, 'Тег не найден', { status: 404, code: 'TAG_NOT_FOUND' });
    this.db.prepare('DELETE FROM tags WHERE id = ?').run(id);
    return { deleted: true, usageCount: Number(existing.usage_count) };
  }

  setPhotoTags(photoId, tagIds) {
    this.requireReadyPhoto(photoId);
    const uniqueIds = [...new Set(tagIds ?? [])];
    assert(uniqueIds.length <= 50, 'У фотографии может быть не более 50 тегов', {
      status: 400,
      code: 'TOO_MANY_TAGS'
    });

    return this.transaction(() => {
      if (uniqueIds.length > 0) {
        const placeholders = uniqueIds.map(() => '?').join(',');
        const found = this.db.prepare(`SELECT id FROM tags WHERE id IN (${placeholders})`).all(...uniqueIds);
        assert(found.length === uniqueIds.length, 'Один или несколько тегов не найдены', {
          status: 400,
          code: 'TAG_NOT_FOUND'
        });
      }

      this.db.prepare('DELETE FROM photo_tags WHERE photo_id = ?').run(photoId);
      const insert = this.db.prepare(`
        INSERT INTO photo_tags (photo_id, tag_id, source, created_at) VALUES (?, ?, 'manual', ?)
      `);
      const timestamp = now();
      uniqueIds.forEach((tagId) => insert.run(photoId, tagId, timestamp));
      return this.getPhoto(photoId);
    });
  }

  bulkUpdatePhotoTags(photoIds, tagIds, mode = 'add') {
    const uniquePhotoIds = [...new Set(photoIds ?? [])];
    const uniqueTagIds = [...new Set(tagIds ?? [])];
    assert(uniquePhotoIds.length > 0 && uniquePhotoIds.length <= 1000, 'Выберите от 1 до 1000 фотографий', {
      status: 400,
      code: 'INVALID_BULK_PHOTOS'
    });
    assert(uniqueTagIds.length > 0 && uniqueTagIds.length <= 50, 'Выберите от 1 до 50 тегов', {
      status: 400,
      code: 'INVALID_BULK_TAGS'
    });

    return this.transaction(() => {
      const photoPlaceholders = uniquePhotoIds.map(() => '?').join(',');
      const photos = this.db.prepare(`
        SELECT id, status FROM photos WHERE id IN (${photoPlaceholders})
      `).all(...uniquePhotoIds);
      assert(photos.length === uniquePhotoIds.length && photos.every((photo) => photo.status === 'ready'),
        'Одна или несколько фотографий не найдены', { status: 404, code: 'PHOTO_NOT_FOUND' });

      const tagPlaceholders = uniqueTagIds.map(() => '?').join(',');
      const tags = this.db.prepare(`SELECT id FROM tags WHERE id IN (${tagPlaceholders})`).all(...uniqueTagIds);
      assert(tags.length === uniqueTagIds.length, 'Один или несколько тегов не найдены', {
        status: 400,
        code: 'TAG_NOT_FOUND'
      });

      const timestamp = now();
      const add = this.db.prepare(`
        INSERT INTO photo_tags (photo_id, tag_id, source, created_at)
        VALUES (?, ?, 'manual', ?)
        ON CONFLICT(photo_id, tag_id) DO UPDATE SET source = 'manual'
      `);
      const remove = this.db.prepare('DELETE FROM photo_tags WHERE photo_id = ? AND tag_id = ?');
      for (const photoId of uniquePhotoIds) {
        for (const tagId of uniqueTagIds) {
          if (mode === 'remove') remove.run(photoId, tagId);
          else add.run(photoId, tagId, timestamp);
        }
        this.db.prepare('UPDATE photos SET updated_at = ? WHERE id = ?').run(timestamp, photoId);
      }
      const updatedRows = this.db.prepare(`SELECT * FROM photos WHERE id IN (${photoPlaceholders})`).all(...uniquePhotoIds);
      const byId = new Map(this.hydratePhotos(updatedRows).map((photo) => [photo.id, photo]));
      return uniquePhotoIds.map((id) => byId.get(id));
    });
  }

  replaceSuggestions(photoId, names) {
    this.requireReadyPhoto(photoId);
    return this.transaction(() => {
      this.db.prepare('DELETE FROM tag_suggestions WHERE photo_id = ?').run(photoId);
      const insert = this.db.prepare(`
        INSERT OR IGNORE INTO tag_suggestions
          (photo_id, name, normalized_name, confidence, created_at)
        VALUES (?, ?, ?, NULL, ?)
      `);
      const timestamp = now();
      for (const rawName of names) {
        const { name, normalizedName } = validateTagName(rawName);
        insert.run(photoId, name, normalizedName, timestamp);
      }
      this.db.prepare('UPDATE photos SET auto_tagged_at = ?, updated_at = ? WHERE id = ?')
        .run(timestamp, timestamp, photoId);
      return this.getPhoto(photoId);
    });
  }

  acceptSuggestions(photoId, requestedNames) {
    this.requireReadyPhoto(photoId);
    return this.transaction(() => {
      const all = this.db.prepare(`
        SELECT * FROM tag_suggestions WHERE photo_id = ? ORDER BY name COLLATE NOCASE
      `).all(photoId);
      const requested = requestedNames?.map(normalizeTagName);
      const accepted = requested?.length
        ? all.filter((item) => requested.includes(item.normalized_name))
        : all;
      const timestamp = now();

      for (const suggestion of accepted) {
        let tag = this.db.prepare('SELECT id FROM tags WHERE normalized_name = ?').get(suggestion.normalized_name);
        if (!tag) {
          const tagId = randomUUID();
          this.db.prepare(`
            INSERT INTO tags (id, name, normalized_name, color, source, created_at)
            VALUES (?, ?, ?, ?, 'comfy', ?)
          `).run(tagId, suggestion.name, suggestion.normalized_name, colorFor(suggestion.name), timestamp);
          tag = { id: tagId };
        }
        this.db.prepare(`
          INSERT INTO photo_tags (photo_id, tag_id, source, created_at)
          VALUES (?, ?, 'comfy', ?)
          ON CONFLICT(photo_id, tag_id) DO NOTHING
        `).run(photoId, tag.id, timestamp);
        this.db.prepare(`
          DELETE FROM tag_suggestions WHERE photo_id = ? AND normalized_name = ?
        `).run(photoId, suggestion.normalized_name);
      }

      return this.getPhoto(photoId);
    });
  }

  rejectSuggestions(photoId) {
    this.requireReadyPhoto(photoId);
    this.db.prepare('DELETE FROM tag_suggestions WHERE photo_id = ?').run(photoId);
    return this.getPhoto(photoId);
  }

  createJob(photoId) {
    this.requireReadyPhoto(photoId);
    const active = this.db.prepare(`
      SELECT * FROM auto_tag_jobs WHERE photo_id = ? AND status IN ('queued', 'running')
      ORDER BY created_at DESC LIMIT 1
    `).get(photoId);
    if (active) {
      return this.mapJob(active);
    }
    const id = randomUUID();
    const timestamp = now();
    this.db.prepare(`
      INSERT INTO auto_tag_jobs (id, photo_id, status, created_at, updated_at)
      VALUES (?, ?, 'queued', ?, ?)
    `).run(id, photoId, timestamp, timestamp);
    return this.getJob(id);
  }

  getActiveJobForPhoto(photoId) {
    const row = this.db.prepare(`
      SELECT * FROM auto_tag_jobs
      WHERE photo_id = ? AND status IN ('queued', 'running')
      ORDER BY created_at DESC LIMIT 1
    `).get(photoId);
    return row ? this.mapJob(row) : null;
  }

  updateJob(id, changes) {
    const existing = this.db.prepare('SELECT * FROM auto_tag_jobs WHERE id = ?').get(id);
    assert(existing, 'Задание не найдено', { status: 404, code: 'JOB_NOT_FOUND' });
    this.db.prepare(`
      UPDATE auto_tag_jobs
      SET status = ?, prompt_id = ?, error = ?, result_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      changes.status ?? existing.status,
      changes.promptId ?? existing.prompt_id,
      changes.error === undefined ? existing.error : changes.error,
      changes.result === undefined ? existing.result_json : JSON.stringify(changes.result),
      now(),
      id
    );
    return this.getJob(id);
  }

  getJob(id) {
    const row = this.db.prepare('SELECT * FROM auto_tag_jobs WHERE id = ?').get(id);
    return row ? this.mapJob(row) : null;
  }

  listJobs(limit = 30) {
    return this.db.prepare(`
      SELECT * FROM auto_tag_jobs ORDER BY created_at DESC LIMIT ?
    `).all(Math.min(Math.max(Number(limit) || 30, 1), 1000)).map((row) => this.mapJob(row));
  }

  mapJob(row) {
    return {
      id: row.id,
      photoId: row.photo_id,
      promptId: row.prompt_id,
      status: row.status,
      error: row.error,
      result: row.result_json ? JSON.parse(row.result_json) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }
}
