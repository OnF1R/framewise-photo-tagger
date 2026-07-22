import assert from 'node:assert/strict';
import test from 'node:test';
import { AppError } from '../src/lib/errors.mjs';
import { JobManager } from '../src/services/job-manager.mjs';

test('job manager tolerates a job removed while an upstream operation fails', async () => {
  let updates = 0;
  const repository = {
    getJob: () => ({ id: 'job-1', photoId: 'photo-1', status: 'queued' }),
    updateJob() {
      updates += 1;
      if (updates > 1) throw new AppError('Задание не найдено', { status: 404, code: 'JOB_NOT_FOUND' });
    },
    requireReadyPhoto() {
      throw new AppError('Фотография не найдена', { status: 404, code: 'PHOTO_NOT_FOUND' });
    }
  };
  const manager = new JobManager({ repository, storage: {}, comfy: { configured: true } });

  await assert.doesNotReject(() => manager.process('job-1'));
});
