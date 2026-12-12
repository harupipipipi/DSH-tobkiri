import assert from 'node:assert/strict';
import test from 'node:test';

let plugin;
globalThis.window = { __ModuleLoader__: { load(entry) { plugin = entry.factory(() => ({})); } } };
await import('../lib/client.js');
delete globalThis.window;

const api = plugin.media();
const input = (index = 0) => ({
  task: api.models[index].task, model: api.models[index].id, option: 2, prompt: '試験用サンプル', scenario: 'ok',
});
const noDelay = async () => {};
const noAccess = () => assert.fail('unexpected preview');
const signal = new AbortController().signal;
const run = (ticket, data, inspect = noAccess, watch = () => {}) =>
  ticket.run(data, signal, watch, inspect, noDelay);

test('no chat provider, model, tool, credential or remote injection; closed model inventory', () => {
  assert.deepEqual(plugin.inject, ['slots']);
  assert.deepEqual(api.models.map(x => [x.task, x.id]), [
    ['image', 'fal-ai/flux/schnell'], ['video', 'fal-ai/ltx-video'],
    ['music', 'fal-ai/stable-audio'], ['music', 'stable-audio-2.5'],
  ]);
  assert(Object.isFrozen(api.models) && api.models.every(Object.isFrozen));
});

test('exact selected fal endpoint, body, return mode and safety settings', () => {
  const data = input(), prompt = data.prompt;
  const expected = [
    { prompt, seed: 2, image_size: { width: 512, height: 512 }, num_images: 1, num_inference_steps: 4,
      output_format: 'png', sync_mode: true, enable_safety_checker: true },
    { prompt, seed: 2, num_inference_steps: 30, enable_safety_checker: true },
    { prompt, seconds_total: 2, steps: 100, sync_mode: true, enable_safety_checker: true },
  ];
  for (const [i, body] of expected.entries()) {
    const req = api.wire(api.fields(input(i)));
    assert.equal(req.method, 'POST');
    assert.equal(req.endpoint, 'https://fal.run/' + input(i).model);
    assert.deepEqual(req.headers, { Accept: 'application/json', Authorization: 'Key <not-set>',
      'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(req.body), body);
    assert(!JSON.stringify(api.review(input(i))).includes(prompt));
  }
});

test('Stability multipart round trip uses a real boundary and explicit model, duration and WAV', async () => {
  const data = input(3), req = api.wire(api.fields(data));
  assert.equal(req.endpoint, 'https://api.stability.ai/v2beta/audio/stable-audio-2/text-to-audio');
  assert.deepEqual(req.headers, { Accept: 'audio/*', Authorization: 'Bearer <not-set>' });
  const encoded = new Response(req.body);
  assert.match(encoded.headers.get('content-type'), /^multipart\/form-data; boundary=/);
  assert.deepEqual(Object.fromEntries(await encoded.formData()),
    { prompt: data.prompt, model: 'stable-audio-2.5', output_format: 'wav', duration: '2', steps: '8' });
});

test('reject undeclared models, cross-task selection, extra options, missing or oversize text and bad limits', () => {
  for (const patch of [{ model: '' }, { task: 'music' }, { model: 'unknown' }, { prompt: '  ' },
    { prompt: 'あ'.repeat(107) }, { prompt: 'line\nbreak' }, { prompt: 'https://fixture.invalid' },
    { scenario: 'other' }, { endpoint: '' }, { option: 0 }, { option: 1.5 }, { option: 65536 },
    { option: NaN }, { authorization: 'NOT_SET' }, { enable_safety_checker: false }])
    assert.throws(() => api.review({ ...input(), ...patch }), /^(Error: )?(prompt|settings)$/);
  for (const index of [2, 3]) assert.throws(() => api.review({ ...input(index), option: 4 }), /settings/);
  assert.doesNotThrow(() => api.review({ ...input(), prompt: 'a'.repeat(320), option: 65535 }));
});

test('every fixture reaches inspection exactly once, never on acceptance alone', async () => {
  for (const [index, spec] of api.models.entries()) {
    const data = input(index), ticket = api.review(data), events = [];
    const receipt = await run(ticket, data, async blob => {
      events.push('inspect');
      assert.equal(blob.type, spec.mime);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      assert.deepEqual([...bytes.slice(0, 4)], spec.task === 'image' ? [137, 80, 78, 71] :
        spec.task === 'video' ? [26, 69, 223, 163] : [82, 73, 70, 70]);
      if (spec.task === 'music') assert.equal(blob.size, 44100 * 2 * 4 + 44);
      return true;
    }, event => events.push(event));
    assert.deepEqual(events, ['accepted', 'running', 'inspect']);
    assert.equal(receipt.source, spec.title);
    assert.equal(receipt.mime, spec.mime);
    assert(!JSON.stringify(receipt).includes(data.prompt));
    await assert.rejects(run(ticket, data), /used/);
  }
});

test('one review never follows an edited prompt, option, provider, media or scenario', async () => {
  for (const patch of [{ prompt: '異なる内容' }, { option: 1 }, { model: input(3).model },
    { model: input().model, task: 'image' }, { scenario: 'lost' }]) {
    const data = input(2), ticket = api.review(data);
    await assert.rejects(run(ticket, { ...data, ...patch }), /changed/);
    await assert.rejects(run(ticket, data), /used/);
  }
  let now = 0;
  const ticket = api.review(input(), () => now);
  now = 60000;
  await assert.rejects(run(ticket, input()), /expired/);
});

test('a quota refusal, authorization failure, retirement, 202 or wrong type produces no result or retry', async () => {
  for (const index of [0, 1, 2, 3]) {
    for (const [scenario, reason] of [['limit', 'limit'], ['auth', 'auth'], ['retired', 'retired'],
      ['lost', 'unknown'], ['format', 'format']]) {
      const data = { ...input(index), scenario }, ticket = api.review(data);
      await assert.rejects(run(ticket, data), { message: reason });
      await assert.rejects(run(ticket, data), /used/);
    }
    for (const [status, reason] of [[402, 'limit'], [403, 'failed'], [500, 'unknown']]) {
      assert.throws(() => api.result(api.fields(input(index)), { status }), { message: reason });
    }
  }
});

test('reject foreign references, filtered images, corrupt audio, malformed JSON and cross-media replies', async () => {
  const image = api.fields(input()), video = api.fields(input(1)), music = api.fields(input(3));
  const reply = await api.fixture(image, api.wire(image)), object = JSON.parse(reply.json);
  for (const patch of [{ images: [] }, { has_nsfw_concepts: [true] }, { seed: 99 }, { prompt: 'other' }])
    assert.throws(() => api.result(image, { ...reply, json: JSON.stringify({ ...object, ...patch }) }), /format/);
  assert.throws(() => api.result(image, { ...reply, json: 'not json' }), /format/);
  assert.throws(() => api.result(video, reply), /format/);
  const movies = await api.fixture(video, api.wire(video)), item = JSON.parse(movies.json);
  item.video.url = 'https://other.invalid/untrusted.webm';
  assert.throws(() => api.result(video, { ...movies, json: JSON.stringify(item) }), /format/);
  const wav = await api.fixture(music, api.wire(music));
  assert.throws(() => api.result(music, { ...wav, finish: 'FILTERED' }), /format/);
  wav.bytes[45] ^= 1;
  assert.throws(() => api.result(music, wav), /format/);
});

test('offline transport refuses a different destination, method, authentication or duplicate multipart field', async () => {
  const plan = api.fields(input(3)), req = api.wire(plan);
  for (const patch of [{ endpoint: api.wire(api.fields(input(2))).endpoint }, { method: 'GET' }, { headers: {} }])
    await assert.rejects(api.fixture(plan, { ...req, ...patch }), /changed/);
  req.body.append('duration', '2');
  await assert.rejects(api.fixture(plan, req), /format/);
});

test('cancellation at any stage and decode failure cannot report success', async () => {
  for (const phase of ['before', 'accepted', 'running', 'decode']) {
    const ctl = new AbortController(), data = input();
    if (phase === 'before') ctl.abort();
    const watch = status => { if (status === phase) ctl.abort(); };
    await assert.rejects(api.review(data).run(data, ctl.signal, watch,
      () => { watch('decode'); return true; }, noDelay), /cancelled/);
  }
  await assert.rejects(run(api.review(input()), input(), () => false), /decode/);
});

test('simultaneous submits do not duplicate inspection', async () => {
  const data = input(), ticket = api.review(data);
  let inspections = 0;
  const first = run(ticket, data, () => { inspections++; return true; });
  await assert.rejects(run(ticket, data), /used/);
  await first;
  assert.equal(inspections, 1);
});
