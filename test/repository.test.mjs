import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../src/db.mjs';
import { Repository } from '../src/repository.mjs';

function readyPhoto(repository, name = 'photo.jpg') {
  const photo = repository.createPhoto({ originalName: name, mimeType: 'image/jpeg', size: 12 });
  return repository.markPhotoReady(photo.id, `storage-${photo.id}`, 12);
}

test('custom tags are case-insensitive and attached transactionally', () => {
  const db = createDatabase();
  const repository = new Repository(db);
  const photo = readyPhoto(repository);
  const tag = repository.createTag({ name: 'Ночной город', color: '#112233' });

  assert.throws(() => repository.createTag({ name: '  НОЧНОЙ   ГОРОД  ' }), /существует/u);
  const updated = repository.setPhotoTags(photo.id, [tag.id]);
  assert.deepEqual(updated.tags.map((item) => item.name), ['Ночной город']);
  db.close();
});

test('ComfyUI results stay suggestions until explicitly accepted', () => {
  const db = createDatabase();
  const repository = new Repository(db);
  const photo = readyPhoto(repository);

  const suggested = repository.replaceSuggestions(photo.id, ['portrait', 'warm light']);
  assert.equal(suggested.tags.length, 0);
  assert.deepEqual(suggested.suggestions.map((item) => item.name), ['portrait', 'warm light']);

  const accepted = repository.acceptSuggestions(photo.id, ['portrait']);
  assert.deepEqual(accepted.tags.map((item) => item.name), ['portrait']);
  assert.deepEqual(accepted.suggestions.map((item) => item.name), ['warm light']);
  db.close();
});

test('bulk tag update rolls back completely when any photo is invalid', () => {
  const db = createDatabase();
  const repository = new Repository(db);
  const photo = readyPhoto(repository);
  const tag = repository.createTag({ name: 'Проверка', color: '#112233' });

  assert.throws(
    () => repository.bulkUpdatePhotoTags([photo.id, 'missing-photo'], [tag.id], 'add'),
    /не найдены/u
  );
  assert.deepEqual(repository.getPhoto(photo.id).tags, []);
  db.close();
});

test('photo deletion reservation blocks a new job and remains recoverable after restart', () => {
  const db = createDatabase();
  const repository = new Repository(db);
  const photo = readyPhoto(repository);

  repository.beginPhotoDeletion(photo.id);
  assert.throws(() => repository.createJob(photo.id), /не найдена/u);
  repository.recoverInterruptedJobs();
  assert.deepEqual(repository.listDeletingPhotos().map((item) => item.id), [photo.id]);
  assert.equal(repository.beginPhotoDeletion(photo.id).status, 'deleting');
  db.close();
});
