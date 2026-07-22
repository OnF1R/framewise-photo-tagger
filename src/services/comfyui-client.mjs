import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { AppError, assert } from '../lib/errors.mjs';
import { extensionForMime } from '../lib/image-utils.mjs';
import { getJsonPointer, parseTagText } from '../lib/tag-utils.mjs';

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function safeSubfolder(value) {
  return String(value ?? 'photo-tagger')
    .replace(/[^a-z0-9/_-]+/giu, '-')
    .replace(/\.{2,}/gu, '')
    .replace(/^\/+|\/+$/gu, '') || 'photo-tagger';
}

export class ComfyUiClient {
  constructor(config, { fetchImpl = fetch, workflowLoader, sleepFn = sleep } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.workflowLoader = workflowLoader ?? (() => readFile(config.workflowFile, 'utf8').then(JSON.parse));
    this.sleep = sleepFn;
  }

  get configured() {
    return Boolean(
      this.config.baseUrl &&
      this.config.workflowFile &&
      this.config.inputNodeId &&
      this.config.outputNodeId
    );
  }

  url(pathname) {
    return new URL(pathname.replace(/^\//u, ''), `${this.config.baseUrl}/`);
  }

  headers(extra = {}) {
    return {
      ...(this.config.apiKey ? { 'X-API-Key': this.config.apiKey } : {}),
      ...extra
    };
  }

  async requestJson(pathname, options = {}, timeoutMs = this.config.httpTimeoutMs) {
    let response;
    try {
      response = await this.fetch(this.url(pathname), {
        ...options,
        headers: this.headers(options.headers),
        signal: options.signal ?? AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      throw new AppError(`ComfyUI недоступен: ${error.message}`, {
        status: 502,
        code: 'COMFYUI_UNAVAILABLE',
        expose: true,
        cause: error
      });
    }

    const text = await response.text();
    let payload = {};
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      // Non-JSON is converted into a controlled upstream error below.
    }
    if (!response.ok) {
      const detail = payload.error?.message || payload.error?.details || payload.error || response.statusText;
      throw new AppError(`ComfyUI отклонил запрос: ${detail}`, {
        status: 502,
        code: 'COMFYUI_ERROR',
        expose: true
      });
    }
    return payload;
  }

  async checkConnection() {
    if (!this.configured) {
      return { connected: false, configured: false, reason: 'not_configured' };
    }
    try {
      const [stats, workflow] = await Promise.all([
        this.requestJson('/system_stats', {}, this.config.connectTimeoutMs),
        this.workflowLoader()
      ]);
      this.validateWorkflow(workflow);
      return {
        connected: true,
        configured: true,
        version: stats.system?.comfyui_version || stats.system?.version || null
      };
    } catch (error) {
      return { connected: false, configured: true, reason: error.code || 'connection_failed' };
    }
  }

  validateWorkflow(workflow) {
    const inputNode = workflow?.[this.config.inputNodeId];
    assert(inputNode?.inputs && Object.hasOwn(inputNode.inputs, this.config.inputField),
      `В workflow не найден input ${this.config.inputNodeId}.${this.config.inputField}`,
      { status: 500, code: 'COMFYUI_WORKFLOW_INVALID', expose: true });
    assert(workflow?.[this.config.outputNodeId],
      `В workflow не найден output node ${this.config.outputNodeId}`,
      { status: 500, code: 'COMFYUI_WORKFLOW_INVALID', expose: true });
  }

  parseOutput(value) {
    if (this.config.outputParser === 'json-array' && typeof value === 'string') {
      try {
        return parseTagText(JSON.parse(value));
      } catch {
        throw new AppError('ComfyUI вернул некорректный JSON-массив тегов', {
          status: 502,
          code: 'TAGGER_OUTPUT_INVALID',
          expose: true
        });
      }
    }
    return parseTagText(value);
  }

  async run({ jobId, buffer, mimeType, onPrompt }) {
    assert(this.configured, 'Интеграция ComfyUI не настроена', {
      status: 503,
      code: 'COMFYUI_NOT_CONFIGURED',
      expose: true
    });
    const deadline = Date.now() + this.config.jobTimeoutMs;
    const remaining = () => Math.max(1, deadline - Date.now());
    const workflow = structuredClone(await this.workflowLoader());
    this.validateWorkflow(workflow);

    const uploadName = `${randomUUID()}${extensionForMime(mimeType)}`;
    const form = new FormData();
    form.append('image', new Blob([buffer], { type: mimeType }), uploadName);
    form.append('type', 'input');
    form.append('subfolder', `${safeSubfolder(this.config.uploadSubfolder)}/${jobId}`);
    form.append('overwrite', 'false');
    const uploaded = await this.requestJson(
      '/upload/image',
      { method: 'POST', body: form },
      Math.min(this.config.uploadTimeoutMs ?? this.config.httpTimeoutMs, remaining())
    );
    assert(uploaded.name, 'ComfyUI не вернул имя загруженного файла', {
      status: 502,
      code: 'COMFYUI_UPLOAD_INVALID',
      expose: true
    });
    const imageReference = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
    workflow[this.config.inputNodeId].inputs[this.config.inputField] = imageReference.replace(/\\/gu, '/');

    const queued = await this.requestJson('/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, extra_data: { app_job_id: jobId } })
    }, Math.min(this.config.httpTimeoutMs, remaining()));
    assert(queued.prompt_id, 'ComfyUI не вернул prompt_id', {
      status: 502,
      code: 'COMFYUI_PROMPT_INVALID',
      expose: true
    });
    if (queued.node_errors && Object.keys(queued.node_errors).length > 0) {
      throw new AppError('ComfyUI обнаружил ошибку в workflow', {
        status: 502,
        code: 'COMFYUI_WORKFLOW_REJECTED',
        expose: true
      });
    }
    onPrompt?.(queued.prompt_id);

    while (Date.now() < deadline) {
      const payload = await this.requestJson(
        `/history/${encodeURIComponent(queued.prompt_id)}`,
        {},
        Math.min(this.config.httpTimeoutMs, remaining())
      );
      const history = payload?.[queued.prompt_id];
      if (!history) {
        await this.sleep(this.config.pollIntervalMs);
        continue;
      }
      if (history.status?.status_str && history.status.status_str !== 'success') {
        throw new AppError('ComfyUI завершил workflow с ошибкой', {
          status: 502,
          code: 'COMFYUI_EXECUTION_FAILED',
          expose: true
        });
      }
      if (history.status?.completed || history.outputs) {
        const nodeOutput = history.outputs?.[this.config.outputNodeId];
        assert(nodeOutput, `ComfyUI не вернул output node ${this.config.outputNodeId}`, {
          status: 502,
          code: 'TAGGER_OUTPUT_MISSING',
          expose: true
        });
        const output = getJsonPointer(nodeOutput, this.config.outputPointer);
        assert(output !== undefined, `В output node нет поля ${this.config.outputPointer}`, {
          status: 502,
          code: 'TAGGER_OUTPUT_MISSING',
          expose: true
        });
        return { promptId: queued.prompt_id, tags: this.parseOutput(output) };
      }
      await this.sleep(this.config.pollIntervalMs);
    }

    throw new AppError('ComfyUI не завершил задание вовремя', {
      status: 504,
      code: 'COMFYUI_TIMEOUT',
      expose: true
    });
  }
}
