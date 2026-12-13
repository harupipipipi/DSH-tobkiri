import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { broker, validBook } from '../lib/custody.js';

const peer = { principal: { kind: 'owner' }, id: 'local', signal: { aborted: false } };
function table() {
  const rows = new Map();
  return {
    get: id => rows.get(id),
    get size() { return rows.size; },
    async put(id, value) { rows.set(id, value); },
    async update(id, fn) { rows.set(id, fn(rows.get(id))); },
    clear() { rows.clear(); },
  };
}
function instance(tables = { marker: table(), data: table() }, scope = 'one') {
  let clock = 1000, writable = true;
  const api = broker({ profile: scope, scope, open: async () => tables, now: () => clock, elapsed: () => clock });
  const mount = name => api.mount(name, '0.1.0', 'receipt-view/v1');
  const cards = mount('cards'), grid = mount('grid');
  const ask = (body, role = null, identity = peer) => api.request(role, body, identity, () => writable);
  const status = () => ask({ op: 'status' });
  const preview = async (action, slot, role, value) => {
    const req = { op: 'prepare', action, slot, stamp: (await status()).stamp };
    return ask(value == null ? req : { ...req, value }, role);
  };
  const approve = id => ask({ op: 'approve', id });
  async function act(...args) {
    const p = await preview(...args);
    assert.ok(p.id, p.error);
    const result = await approve(p.id);
    assert.equal(result.receipt?.id, p.id, result.error);
    return result.receipt;
  }
  return { tables, api, cards, grid, mount, ask, status, preview, approve, act,
    book: () => tables.data.get('main'), stop: () => { writable = false; },
    view: async role => ask({ op: 'view', stamp: (await status()).stamp }, role),
    expire: () => { clock += 60001; } };
}
async function setup() {
  const ui = instance();
  await ui.act('register', null);
  return ui;
}

test('explicit enrolment only; no known state vs unused vs missing', async () => {
  const x = instance();
  assert.equal((await x.status()).rev, 0);
  const p = await x.preview('register', null);
  assert.equal(x.tables.marker.size + x.tables.data.size, 0);
  await x.approve(p.id);
  assert.equal((await x.status()).stores.order.phase, 'unused');
  await x.act('write', 'order', 'cards', 'oldest');
  const broken = structuredClone(x.book());
  delete broken.stores.order.value;
  await x.tables.data.put('main', broken);
  assert.equal((await x.status()).error, 'missing');
  assert.equal((await x.preview('register', null)).error, 'missing');
  assert.deepEqual(broken, x.book());
});
test('a partial enrolment is quarantined, never autocreated on retry', async () => {
  const x = instance();
  const p = await x.preview('register', null);
  x.tables.data.put = async () => { throw Error(); };
  assert.equal((await x.approve(p.id)).error, 'unknown');
  assert.equal(x.tables.marker.size, 1);
  const next = instance(x.tables);
  assert.equal((await next.status()).error, 'missing');
  assert.equal((await next.preview('register', null)).error, 'missing');
  assert.equal(next.tables.data.size, 0);
});
test('no profile/writer override, private settings, slots or receipts through other consumer', async () => {
  const x = await setup();
  await x.act('write', 'limit', 'cards', 10);
  assert.deepEqual((await x.view('grid')).settings, {});
  assert.equal((await x.view('other')).error, 'inactive');
  assert.equal((await x.ask({ op: 'status' }, 'cards')).error, 'invalid');
  assert.equal((await x.ask({ op: 'status', profile: 'other' })).error, 'invalid');
  assert.equal((await x.ask({ op: 'status' }, null, { ...peer, principal: { kind: 'viewer' } })).error, 'denied');
  assert.equal((await x.ask({ op: 'status' }, null, { ...peer, signal: { aborted: true } })).error, 'denied');
  assert.equal((await instance(x.tables, 'other').status()).error, 'missing');
  assert.equal((await x.preview('write', 'limit', 'grid', 5)).error, 'private');
  assert.equal((await x.preview('write', 'limit', 'cards', 'arbitrary')).error, 'invalid');
  assert.equal((await x.ask({ op: 'prepare', action: 'write', slot: 'order', writer: 'cards',
    value: 'oldest', stamp: (await x.status()).stamp }, 'grid')).error, 'invalid');
  assert.equal((await x.view('cards')).settings.limit.value, 10);
});
test('first approved pair does not spill to a second store or survive remount', async () => {
  const x = await setup();
  for (const slot of ['limit', 'order']) await x.act('paired', slot);
  assert.equal((await x.act('write', 'limit', 'grid', 5)).action, 'allow');
  assert.equal((await x.act('write', 'limit', 'grid', 10)).action, 'write');
  assert.equal((await x.act('write', 'order', 'grid', 'newest')).action, 'allow');
  x.grid();
  x.mount('grid');
  assert.equal((await x.act('write', 'limit', 'grid', 5)).action, 'allow');
  assert.equal((await x.status()).stores.order.allowed, null);
});
test('readonly revokes issued and pending grants without changing stored value', async () => {
  const x = await setup();
  await x.act('paired', 'order');
  await x.act('write', 'order', 'grid', 'newest');
  const late = await x.preview('write', 'order', 'grid', 'oldest');
  await x.act('readonly', 'order');
  const rev = x.book().rev;
  assert.equal((await x.approve(late.id)).error, 'stale');
  assert.equal((await x.preview('write', 'order', 'grid', 'oldest')).error, 'readonly');
  assert.deepEqual((await x.view('grid')).settings.order, { value: 'newest', writable: false });
  assert.equal(x.book().rev, rev);
  await x.act('paired', 'order');
  assert.equal((await x.preview('write', 'order', 'grid', 'oldest')).intent.action, 'allow');
});
test('owner-only, peer-bound, explicit cancellation, lifetime and writable checks', async () => {
  const x = await setup();
  const p = await x.preview('paired', 'order');
  const req = { op: 'approve', id: p.id };
  assert.equal((await x.ask(req, 'grid')).error, 'invalid');
  assert.equal((await x.ask(req, null, { ...peer, id: 'second' })).error, 'expired');
  assert.equal((await x.ask({ ...req, op: 'cancel' })).cancelled, true);
  assert.equal((await x.approve(p.id)).error, 'expired');
  const q = await x.preview('paired', 'order');
  x.expire();
  assert.equal((await x.approve(q.id)).error, 'expired');
  const r = await x.preview('paired', 'order');
  x.stop();
  assert.equal((await x.approve(r.id)).error, 'denied');
  assert.equal(x.book().rev, 1);
});
test('active source, missing target, duplicate and incompatible formats and versions fail closed', async () => {
  const x = await setup();
  assert.equal((await x.preview('handoff', 'order')).error, 'owner-active');
  x.cards();
  const p = await x.preview('handoff', 'order');
  const duplicate = x.mount('grid');
  assert.equal((await x.status()).error, 'incompatible');
  duplicate();
  assert.equal((await x.approve(p.id)).error, 'expired');
  x.grid();
  assert.equal((await x.preview('handoff', 'order')).error, 'inactive');
  for (const [version, schema] of [['0.1.0', 'other/v1'], ['9.0.0', 'receipt-view/v1']]) {
    const off = x.api.mount('grid', version, schema);
    assert.equal((await x.preview('handoff', 'order')).error, 'incompatible');
    off();
  }
  assert.equal(x.book().rev, 1);
});
test('handoff preserves exactly one stored value; orphan is unavailable before approval', async () => {
  const x = await setup();
  await x.act('paired', 'order');
  await x.act('write', 'order', 'grid', 'oldest');
  x.cards();
  assert.deepEqual((await x.view('grid')).settings, {});
  const a = await x.preview('handoff', 'order'), b = await x.preview('handoff', 'order');
  const results = await Promise.all([x.approve(a.id), x.approve(b.id), x.approve(a.id)]);
  assert.deepEqual(results.map(r => r.error), [undefined, 'stale', 'expired']);
  assert.equal(x.book().rev, 4);
  assert.deepEqual(x.book().stores.order, { phase: 'stored', owner: 'grid', mode: 'private', value: 'oldest' });
  assert.equal((await x.status()).stores.order.allowed, null);
  x.mount('cards');
  assert.equal((await x.view('cards')).settings.order, undefined);
  assert.equal((await x.view('grid')).settings.order.value, 'oldest');
});
test('unknown durable outcome blocks writes until reopen, same-ID lookup never reapplies', async () => {
  for (const didCommit of [false, true]) {
    const x = await setup();
    x.cards();
    const p = await x.preview('handoff', 'limit');
    const update = x.tables.data.update;
    x.tables.data.update = async (...args) => {
      if (didCommit) await update(...args);
      throw Error();
    };
    assert.equal((await x.approve(p.id)).error, 'unknown');
    assert.equal((await x.status()).error, 'unknown');
    await x.api.close();
    const y = instance(x.tables);
    const r = await y.ask({ op: 'lookup', id: p.id });
    assert.equal(r.receipt?.id ?? null, didCommit ? p.id : null);
    assert.equal((await y.approve(p.id)).error, 'expired');
    assert.equal(y.book().rev, didCommit ? 2 : 1);
    assert.equal(y.book().stores.limit.owner, didCommit ? 'grid' : 'cards');
  }
});
test('erased value is absent from the persisted row and receipts, re-enrolment is explicit', async () => {
  const x = await setup();
  await x.act('write', 'order', 'cards', 'oldest');
  x.cards();
  await x.act('erase', 'order');
  assert(!JSON.stringify(x.book()).includes('oldest'));
  assert.equal(x.book().stores.order.phase, 'erased');
  await x.act('reset', 'order');
  assert.equal(x.book().stores.order.phase, 'unused');
  assert.equal(x.book().stores.order.owner, 'grid');
});
test('bounded receipts hold metadata only; aged-out IDs are unknown, not proof of failure', async () => {
  const x = await setup();
  const id = x.book().receipts[0].id;
  for (let i = 0; i < 66; i++) await x.act('write', 'order', 'cards', i % 2 ? 'newest' : 'oldest');
  assert.equal(x.book().receipts.length, 64);
  assert(validBook('one', x.book()));
  assert(!/newest|oldest|value|peer|profile/.test(JSON.stringify(x.book().receipts)));
  assert.equal((await x.ask({ op: 'lookup', id })).receipt, null);
  const clone = structuredClone(x.book());
  clone.receipts[1].id = clone.receipts[0].id;
  assert.equal(validBook('one', clone), false);
});
test('a plausible but inconsistent owner, policy or usage phase fails closed', async () => {
  const x = await setup();
  await x.act('write', 'order', 'cards', 'newest');
  for (const change of [{ owner: 'grid' }, { phase: 'unused', value: null }, { mode: 'paired' }]) {
    const copy = structuredClone(x.book());
    Object.assign(copy.stores.order, change);
    assert.equal(validBook('one', copy), false);
  }
  const result = await x.status();
  result.receipts[0].action = 'erase';
  assert.equal(x.book().receipts[0].action, 'write');
});

test('the first peer write needs an allow receipt after a witnessed policy or owner change', async () => {
  const x = await setup();
  await x.act('paired', 'order');
  await x.act('write', 'order', 'grid', 'newest');
  x.cards();
  await x.act('handoff', 'order');
  x.mount('cards');
  await x.act('paired', 'order');
  const proposal = await x.preview('write', 'order', 'cards', 'oldest');
  assert.equal(proposal.intent.action, 'allow');
  await x.approve(proposal.id);
  const broken = structuredClone(x.book());
  broken.receipts[0].action = 'write';
  await x.tables.data.put('main', broken);
  assert.equal((await x.status()).error, 'missing');
  assert.equal((await x.preview('private', 'order')).error, 'missing');
  assert.deepEqual(x.book(), broken);
});

test('an older unrecorded grant is possible, but a retained peer write still proves paired mode', async () => {
  const x = await setup();
  await x.act('paired', 'order');
  await x.act('write', 'order', 'grid', 'newest');
  await x.act('write', 'order', 'grid', 'oldest');
  for (let i = 0; i < 63; i++) await x.act('write', 'limit', 'cards', i % 2 ? 5 : 10);
  assert.equal(x.book().receipts.at(-1).rev, 4);
  assert(validBook('one', x.book()));
  for (const mode of ['private', 'readonly']) {
    const broken = structuredClone(x.book());
    broken.stores.order.mode = mode;
    assert.equal(validBook('one', broken), false);
  }
  await x.act('readonly', 'order');
  assert(validBook('one', x.book()));
});

// Execute the shipped dialog callbacks against two in-memory brokers. No real
// profiles, HTTP, browser or React scheduling; each repaint is explicit.
function dialog(dispatch) {
  let entry, manager, index;
  const hooks = [], box = { showModal() {} }, input = { value: '' };
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(spec) { entry = spec; } } }, location: { hostname: '127.0.0.1' },
    AbortSignal: { timeout() {} },
    async fetch(route, request) {
      const who = route.split('/').at(-1);
      const data = await dispatch(JSON.parse(request.body), who === 'owner' ? null : who);
      return { ok: !data.error, json: async () => data };
    },
  });
  const react = {
    createElement(type, props, ...children) {
      if (props?.ref) props.ref.current = type === 'dialog' ? box : input;
      return { type, props, children };
    },
    useRef(value) { return hooks[index++] ??= { current: value }; },
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i], next => { hooks[i] = next; }];
    },
  };
  const ctx = { inject(_, run) { run(ctx); }, slots: {
    inject(_, run) { run(); }, register(_, value) { manager = value; },
  } };
  entry.factory(() => react).apply(ctx);
  function render() {
    const nodes = [];
    function walk(item) {
      if (Array.isArray(item)) return item.map(walk).join('');
      if (!item?.type) return typeof item === 'string' || typeof item === 'number' ? String(item) : '';
      const text = walk(item.children);
      nodes.push({ ...item, text });
      return text;
    }
    index = 0;
    walk(manager({ wide: true }));
    return nodes;
  }
  return {
    input, message: () => render().find(n => n.props?.role === 'status').text,
    async click(label) {
      const button = render().find(n => n.type === 'button' && (n.text === label || n.props['aria-label'] === label));
      assert(button && !button.props.disabled, label);
      await button.props.onClick();
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test('a confirmed handoff stays confirmed if refresh fails or switches profile or enrolment', async () => {
  for (const switched of [null, 'two', 'one']) {
    const one = await setup(), two = instance(undefined, switched ?? 'two');
    await two.act('register', null);
    const untouched = structuredClone(two.book());
    one.cards();
    let confirmed, foreignViews = 0;
    const ui = dialog(async (req, actor) => {
      if (confirmed) {
        if (!switched) throw Error('refresh unavailable');
        if (actor) foreignViews++;
        return two.ask(req, actor);
      }
      const result = await one.ask(req, actor);
      if (req.op === 'approve') confirmed = result.receipt.id;
      return result;
    });
    await ui.click('表示データの管理');
    await ui.click('並び順を表へ引き渡す');
    await ui.click('承認して確定');
    assert.equal(one.book().stores.order.owner, 'grid');
    assert.deepEqual(two.book(), untouched);
    assert.match(ui.message(), /保存しました。/);
    assert(ui.message().includes(confirmed) && ui.message().includes('one'));
    assert.doesNotMatch(ui.message(), /結果を確認できません/);
    assert.match(ui.message(), /再読込/);
    assert.equal(foreignViews, 0);
  }
});

test('a matching operation id alone does not confirm a different handoff revision or recipient', async () => {
  for (const patch of [{ rev: 1 }, { to: 'cards' }, { slot: 'limit' }, { action: 'erase' }]) {
    const one = await setup();
    one.cards();
    let id;
    const ui = dialog(async (req, actor) => {
      const result = await one.ask(req, actor);
      if (req.op === 'approve') {
        id = req.id;
        Object.assign(result.receipt, patch);
      }
      return result;
    });
    await ui.click('表示データの管理');
    await ui.click('並び順を表へ引き渡す');
    await ui.click('承認して確定');
    assert.match(ui.message(), /結果を確認できません/);
    assert(ui.message().includes(id));
    ui.input.value = id;
    await ui.click('照合する');
    assert.match(ui.message(), /保存確認済み：引き渡し/);
    assert.equal(one.book().rev, 2);
  }
});

test('losing the actual receipt stays unknown; lookup in another profile must not confirm it here', async () => {
  const one = await setup(), two = instance(undefined, 'two');
  const other = await two.act('register', null);
  one.cards();
  let id, active = one;
  const ui = dialog(async (req, actor) => {
    const r = await active.ask(req, actor);
    if (req.op === 'approve') { id = r.receipt.id; throw Error('lost reply'); }
    return r;
  });
  await ui.click('表示データの管理');
  await ui.click('並び順を表へ引き渡す');
  await ui.click('承認して確定');
  assert.match(ui.message(), /結果を確認できません/);
  assert(ui.message().includes(id));
  await ui.click('再読込');
  active = two;
  ui.input.value = id; // Visible in the old profile, absent in the new one.
  await ui.click('照合する');
  assert.doesNotMatch(ui.message(), /見つかりません|保存確認済み/);
  assert.match(ui.message(), /再読込/);
  active = one;
  await ui.click('再読込');
  active = two;
  ui.input.value = other.id;
  await ui.click('照合する');
  assert.doesNotMatch(ui.message(), /保存確認済み/);
  active = one;
  await ui.click('再読込');
  ui.input.value = id;
  await ui.click('照合する');
  assert.match(ui.message(), /保存確認済み：引き渡し/);
  assert.equal(one.book().receipts.filter(r => r.id === id).length, 1);
});
