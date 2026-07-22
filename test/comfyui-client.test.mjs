import assert from 'node:assert/strict';
import test from 'node:test';
import { ComfyUiClient } from '../src/services/comfyui-client.mjs';

function config() {
  return {
    baseUrl: 'http://comfy:8188',
    apiKey: '',
    workflowFile: 'fixture.json',
    inputNodeId: '12',
    inputField: 'image',
    outputNodeId: '42',
    outputPointer: '/tags',
    outputParser: 'comma',
    uploadSubfolder: 'photo-tagger',
    connectTimeoutMs: 1000,
    httpTimeoutMs: 1000,
    jobTimeoutMs: 5000,
    pollIntervalMs: 1
  };
}

test('ComfyUI client uses the server-returned upload name and configured output', async () => {
  let historyCalls = 0;
  const fetchMock = async (url, options = {}) => {
    const path = new URL(url).pathname;
    if (path === '/upload/image') {
      return Response.json({ name: 'renamed (1).jpg', subfolder: 'photo-tagger/job-1', type: 'input' });
    }
    if (path === '/prompt') {
      const body = JSON.parse(options.body);
      assert.equal(body.prompt['12'].inputs.image, 'photo-tagger/job-1/renamed (1).jpg');
      return Response.json({ prompt_id: 'prompt-1', node_errors: {} });
    }
    if (path === '/history/prompt-1') {
      historyCalls += 1;
      return historyCalls === 1
        ? Response.json({})
        : Response.json({
            'prompt-1': {
              status: { status_str: 'success', completed: true },
              outputs: { '42': { tags: ['portrait, warm light, portrait'] } }
            }
          });
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  const client = new ComfyUiClient(config(), {
    fetchImpl: fetchMock,
    workflowLoader: async () => ({
      '12': { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
      '42': { class_type: 'WD14Tagger|pysssss', inputs: {} }
    }),
    sleepFn: async () => {}
  });

  const prompts = [];
  const result = await client.run({
    jobId: 'job-1',
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]),
    mimeType: 'image/jpeg',
    onPrompt: (id) => prompts.push(id)
  });
  assert.deepEqual(result.tags, ['portrait', 'warm light']);
  assert.deepEqual(prompts, ['prompt-1']);
});

test('missing configured output node is a controlled integration error', async () => {
  const client = new ComfyUiClient(config(), {
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      if (path === '/upload/image') return Response.json({ name: 'x.jpg', subfolder: '' });
      if (path === '/prompt') return Response.json({ prompt_id: 'p', node_errors: {} });
      return Response.json({ p: { status: { status_str: 'success', completed: true }, outputs: {} } });
    },
    workflowLoader: async () => ({
      '12': { class_type: 'LoadImage', inputs: { image: '' } },
      '42': { class_type: 'Output', inputs: {} }
    }),
    sleepFn: async () => {}
  });

  await assert.rejects(() => client.run({
    jobId: 'job',
    buffer: Buffer.alloc(12),
    mimeType: 'image/jpeg'
  }), (error) => error.code === 'TAGGER_OUTPUT_MISSING');
});
