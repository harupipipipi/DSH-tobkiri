import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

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

// Inspect the actual packaged form with its fixed samples. Give the launcher
// only its sidebar slot; the synthetic form has no chat API or network client.
function form() {
  let launcher, entry, opened = false;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useRef: () => ({ current: null }), useLayoutEffect() {},
    useState: value => [typeof value === 'function' ? value() : opened, v => { opened = v; }],
  };
  const win = { __ModuleLoader__: { load(value) { entry = value.factory(() => react); } } };
  win.top = win;
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: win, location: { hostname: 'localhost' }, HTMLDialogElement: class { showModal() {} }, crypto, btoa,
  });
  entry.apply({ slots: {
    inject(name, provide) { assert.equal(name, 'sidebar.footer.action'); provide(); },
    register(_, component) { launcher = component; },
  } });
  launcher({ wide: true }).children[0].props.onClick();
  const modal = launcher({ wide: true }).children[1];
  const html = modal.type(modal.props).children[1].props.srcDoc;
  class Field {
    value = '';
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
    replaceChildren(...items) { this.items = items; this.value = items[0]?.value ?? ''; }
    add(item) { this.items.push(item); }
  }
  const nodes = Object.fromEntries([...html.matchAll(/ id="(\w+)"/g)].map(match => [match[1], new Field()]));
  const timers = new Map();
  let clock = 0;
  const events = { addEventListener() {} };
  runInNewContext(html.match(/<script nonce="[^"]+">([^]+)<\/script>/)[1], {
    window: events, document: { ...events, getElementById: id => nodes[id] },
    Option: class { constructor(title, value) { this.title = title; this.value = value; } },
    performance: { now: () => clock }, TextEncoder, FormData, Response, AbortController, atob, btoa,
    setTimeout(fn, ms) {
      if (ms === 430) return queueMicrotask(fn); // only the simulated transport pause
      timers.set(fn, clock + ms);
      return fn;
    },
    clearTimeout(fn) { timers.delete(fn); },
  });
  function edit(id, value) {
    nodes[id].value = String(value);
    nodes.settings.oninput();
    nodes[id].onchange?.();
  }
  function select(i) {
    const data = input(i);
    for (const id of ['task', 'model', 'prompt', 'option']) edit(id, data[id]);
  }
  function advance(ms) {
    clock += ms;
    for (const [fn, due] of timers) if (due <= clock) { timers.delete(fn); fn(); }
  }
  return { nodes, edit, select, advance, html };
}

test('form keeps only media choices and clears parameter hints when the task is deselected', () => {
  const { nodes, edit, select } = form();
  for (const [i, spec] of api.models.entries()) {
    select(i);
    assert.deepEqual(nodes.model.items.map(item => item.value),
      ['', ...api.models.filter(m => m.task === spec.task).map(m => m.id)]);
    nodes.review.onclick();
    assert.equal(nodes.run.disabled, false);
    assert.ok(nodes.details.textContent.includes(spec.id));
    assert.ok(!nodes.details.textContent.includes(input(i).prompt));
    edit('task', '');
    assert.equal(nodes.run.disabled, true);
    assert.equal(nodes.model.disabled, true);
    assert.equal(nodes.label.textContent, 'パラメーター');
    assert.match(nodes.cap.textContent, /会話用/);
  }
});

test('the form retires the reviewed action at 60 seconds without expiring a later review', () => {
  const { nodes, edit, select, advance } = form();
  select(0);
  nodes.review.onclick();
  advance(59000);
  nodes.review.onclick();
  advance(59999);
  assert.equal(nodes.run.disabled, false);
  advance(1);
  assert.equal(nodes.run.disabled, true);
  assert.match(nodes.status.textContent, /期限切れ/);
  edit('prompt', 'あ'.repeat(107));
  nodes.review.onclick();
  assert.equal(nodes.run.disabled, true);
  assert.match(nodes.status.textContent, /320 バイト/);
  edit('prompt', input().prompt);
  nodes.review.onclick();
  assert.match(nodes.status.textContent, /実サービスの利用可否は未確認/);
  edit('option', 0);
  nodes.review.onclick();
  advance(60000);
  assert.match(nodes.status.textContent, /指定範囲/);
});

test('simulated failures never claim a real account or provider outcome', async () => {
  const { nodes, edit, select } = form();
  select(0);
  for (const [scenario, result] of [['auth', /認証/], ['limit', /上限/], ['retired', /提供終了/],
    ['lost', /結果不明/], ['format', /未対応/]]) {
    edit('scenario', scenario);
    nodes.review.onclick();
    await nodes.run.onclick();
    assert.match(nodes.status.textContent, /^合成応答/, scenario);
    assert.match(nodes.status.textContent, result);
    assert.doesNotMatch(nodes.status.textContent, /試験完了/);
    assert.equal(nodes.run.disabled, true);
  }
});

test('the music sample duration follows the selected seconds, not the text', async () => {
  const { html } = form();
  for (const i of [2, 3]) for (const option of [1, 3]) {
    const data = { ...input(i), option };
    const result = await run(api.review(data), data, () => true);
    assert.equal(result.size, 44 + option * 44100 * 4);
  }
  assert.match(html.match(/<small>(外部送信[^<]+)<\/small>/)[1], /音楽の試験音は選んだ秒数/);
});
