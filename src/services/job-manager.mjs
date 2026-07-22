import { AppError } from '../lib/errors.mjs';

export class JobManager {
  constructor({ repository, storage, comfy }) {
    this.repository = repository;
    this.storage = storage;
    this.comfy = comfy;
    this.queue = [];
    this.queued = new Set();
    this.running = false;
  }

  enqueue(photoId) {
    if (!this.comfy.configured) {
      throw new AppError('Интеграция ComfyUI не настроена', {
        status: 503,
        code: 'COMFYUI_NOT_CONFIGURED',
        expose: true
      });
    }
    const job = this.repository.createJob(photoId);
    if (job.status === 'queued' && !this.queued.has(job.id)) {
      this.queue.push(job.id);
      this.queued.add(job.id);
      queueMicrotask(() => {
        this.drain().catch((error) => console.error('Не удалось обработать очередь ComfyUI', error));
      });
    }
    return job;
  }

  async drain() {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const jobId = this.queue.shift();
        this.queued.delete(jobId);
        await this.process(jobId);
      }
    } finally {
      this.running = false;
    }
  }

  async process(jobId) {
    const job = this.repository.getJob(jobId);
    if (!job || job.status !== 'queued') {
      return;
    }
    try {
      this.repository.updateJob(jobId, { status: 'running', error: null });
      const photo = this.repository.requireReadyPhoto(job.photoId);
      const buffer = await this.storage.getPhotoBuffer(photo.storageId);
      const result = await this.comfy.run({
        jobId,
        buffer,
        mimeType: photo.mimeType,
        onPrompt: (promptId) => this.repository.updateJob(jobId, { promptId })
      });
      this.repository.replaceSuggestions(photo.id, result.tags);
      this.repository.updateJob(jobId, {
        status: 'completed',
        promptId: result.promptId,
        result: { tags: result.tags },
        error: null
      });
    } catch (error) {
      try {
        this.repository.updateJob(jobId, {
          status: 'failed',
          error: error instanceof AppError || error?.message ? error.message : 'Неизвестная ошибка ComfyUI'
        });
      } catch (updateError) {
        if (updateError.code !== 'JOB_NOT_FOUND') throw updateError;
      }
    }
  }
}
