import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../src/db.mjs';
import { Repository } from '../src/repository.mjs';
import { recoverInterruptedDeletions } from '../src/services/deletion-recovery.mjs';

function deletingPhoto(repository) {
  const created = repository.createPhoto({ originalName: 'photo.jpg', mimeType: 'image/jpeg', size: 12 });
  repository.markPhotoReady(created.id, `storage-${created.id}`, 12);
  return repository.beginPhotoDeletion(created.id);
}

test('restart recovery finalizes a reserved deletion', async () => {
  const db = createDatabase();
  const repository = new Repository(db);
  const photo = deletingPhoto(repository);
  const trashed = [];

  const recovered = await recoverInterruptedDeletions({
    repository,
    storage: { trashPhoto: async (storageId) => trashed.push(storageId) }
  });

  assert.equal(recovered, 1);
  assert.deepEqual(trashed, [photo.storageId]);
  assert.equal(repository.getPhoto(photo.id), null);
  db.close();
});

test('restart recovery keeps the reservation when storage is unavailable', async () => {
  const db = createDatabase();
  const repository = new Repository(db);
  const photo = deletingPhoto(repository);
  const errors = [];

  const recovered = await recoverInterruptedDeletions({
    repository,
    storage: { trashPhoto: async () => { throw new Error('offline'); } },
    onError: (message) => errors.push(message)
  });

  assert.equal(recovered, 0);
  assert.equal(repository.listDeletingPhotos()[0].id, photo.id);
  assert.match(errors[0], /offline/u);
  db.close();
});
