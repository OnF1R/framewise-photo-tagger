export async function recoverInterruptedDeletions({ repository, storage, onError = console.warn }) {
  let recovered = 0;
  for (const photo of repository.listDeletingPhotos()) {
    try {
      await storage.trashPhoto(photo.storageId);
      repository.deletePhotoRecord(photo.id);
      recovered += 1;
    } catch (error) {
      onError(`Не удалось завершить удаление ${photo.id}: ${error.message}`);
    }
  }
  return recovered;
}
