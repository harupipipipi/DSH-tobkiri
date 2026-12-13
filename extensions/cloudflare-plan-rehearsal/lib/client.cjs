// Shared contract for a closed set of synthetic Cloudflare Worker exercises.
// No session content, arbitrary resource name, URL, code, token or real cost.
(() => {
  'use strict';
  const pkg = 'dsh-tobkiri-cloudflare-plan-rehearsal', namespace = 'tobkiriCloudflareRehearsal';
  const scenarios = {
    normal: '作成から停止まで',
    missing: '応答が届かない場合',
    refused: '初回の作成を拒否',
    foreign: '同名だが別アカウント',
  };
  const states = {
    empty: '未作成', running: '稼働中', stopped: '停止済み（削除なし）',
    unknown: '結果不明。再作成・再停止はできません。',
    blocked: '所有または版が一致しません。変更できません。',
  };
  const results = {
    applied: '合成資源と一致', recovered: '後から合成資源と一致',
    unknown: '結果不明', refused: '拒否・変更なし',
  };
  const validSlot = s => typeof s === 'string' && Object.hasOwn(scenarios, s);
  const exact = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o)
    && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
  const same = (a, b) => exact(a, Object.keys(b)) && Object.keys(b).every(k => a[k] === b[k]);
  const id = x => typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
  const hash = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
  const canonical = p => JSON.stringify(Object.keys(p).filter(k => k !== 'digest').sort().map(k => [k, p[k]]));

  // Every reviewed field is a scalar. Rebuild it from the fixed scope and
  // the LAST confirmed create receipt, never from a caller's account claim.
  function fields(slot, action, attempt, previous, operation, expires) {
    const create = action === 'create';
    return {
      version: 1, slot, account: 'demo-A', workspace: 'demo-workspace', install: 'demo-install',
      actor: 'owner', authorization: 'demo-grant', target: 'worker-' + slot, resourceId: 'demo-id-' + slot,
      action, attempt, previous,
      before: create ? 'empty' : 'running', after: create ? 'running' : 'stopped', revision: create ? 0 : 1,
      billing: 'simulation-only', exposure: 'no-route', operation, expires,
    };
  }
  function plan(p) {
    if (!p || !validSlot(p.slot) || p.slot === 'foreign' || !id(p.operation) || !hash(p.digest)
        || !Number.isSafeInteger(p.expires) || p.expires <= 0 || p.expires > 8640000000000000) return false;
    const denied = p.slot === 'refused';
    if (p.action === 'create') {
      if (p.previous !== null || !(p.attempt === 1 || (denied && p.attempt === 2))) return false;
    } else if (p.action !== 'stop' || !id(p.previous) || p.attempt !== (denied ? 3 : 2)) return false;
    return same(p, { ...fields(p.slot, p.action, p.attempt, p.previous, p.operation, p.expires), digest: p.digest });
  }
  function sequence(slot, rows) {
    if (!validSlot(slot) || !Array.isArray(rows) || rows.length > 3) return null;
    let state = 'empty', previous = null;
    const ids = new Set();
    for (const [n, r] of rows.entries()) {
      if (!exact(r, ['plan', 'result']) || !plan(r.plan) || r.plan.slot !== slot) return null;
      const p = r.plan;
      if (p.before !== state || p.previous !== previous || p.attempt !== n + 1 || ids.has(p.operation)) return null;
      ids.add(p.operation);
      if (r.result === 'unknown') state = 'unknown';
      else if (slot === 'refused' && n === 0) {
        if (r.result !== 'refused') return null;
      } else {
        if (!['applied', 'recovered'].includes(r.result) || (slot === 'missing' && r.result === 'applied')) return null;
        state = p.after;
        previous = p.operation;
      }
    }
    return { state, previous };
  }
  function request(v) {
    if (!v || !validSlot(v.slot)) return false;
    if (v.type === 'read') return exact(v, ['type', 'slot']);
    if (v.type === 'prepare') return exact(v, ['type', 'slot', 'cursor']) && hash(v.cursor);
    if (v.type === 'check') return exact(v, ['type', 'slot', 'operation']) && id(v.operation);
    return ['confirm', 'cancel'].includes(v.type) && exact(v, ['type', 'slot', 'plan', 'accepted'])
      && v.accepted === (v.type === 'confirm') && plan(v.plan) && v.slot === v.plan.slot;
  }
  function response(v) {
    if (!exact(v, ['slot', 'rows', 'cursor', 'state', 'review', 'notice']) || !hash(v.cursor)
      || !['none', 'cancelled', 'stale', 'unresolved'].includes(v.notice)) return false;
    const log = sequence(v.slot, v.rows);
    if (!log || (v.state !== log.state && v.state !== 'blocked')) return false;
    return v.review === null || (plan(v.review) && v.review.slot === v.slot && v.review.before === v.state
      && v.review.previous === log.previous && v.review.attempt === v.rows.length + 1);
  }
  function codec(name, valid) {
    return { mode: 'strict', typeSymbol: pkg + '#' + name, create: () => ({ parse(v) {
      if (!valid(v)) throw Error('Invalid rehearsal record');
      return v;
    } }) };
  }
  const wire = { package: pkg, descriptors: [{
    id: pkg + '#' + namespace + '/review', namespace, method: 'review', service: namespace,
    invocation: { kind: 'direct' }, result: codec('response', response),
    parameters: [{ source: 'json', name: 'input', wire: 'input', codec: codec('request', request) }],
  }] };
  if (typeof window === 'undefined') {
    module.exports = { wire, request, response, validSlot, canonical, fields, plan, sequence, same, id };
    return;
  }

  window.__ModuleLoader__.load({
    id: pkg,
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = 'Cloudflare 計画の予行';
      const css = [
        '.tk-cf{height:100%;overflow:auto;box-sizing:border-box;padding:16px;font:14px/1.6 system-ui;overflow-wrap:anywhere}',
        '.tk-cf :is(h2,h3,strong){font-weight:650;margin:8px 0}.tk-cf h2{font-size:17px}',
        '.tk-cf p{margin:7px 0}.tk-cf small{display:block;font-size:12px}',
        '.tk-cf :is(select,button){font:inherit;color:inherit;background:transparent;border:1px solid GrayText;border-radius:7px;padding:6px 9px;margin:5px 0;max-width:100%;box-sizing:border-box}',
        '.tk-cf select{display:block;width:100%}.tk-cf button{display:block;cursor:pointer}',
        '.tk-cf .primary{color:white;background:#174f70}.tk-cf button:disabled{opacity:.55;cursor:default}',
        '.tk-cf :focus-visible{outline:2px solid Highlight}.tk-cf [role=status]{border-inline-start:3px solid #389dbe;padding-inline-start:9px}',
        '.tk-cf article,.tk-cf details{border-top:1px solid GrayText;margin:10px 0;padding-top:8px}',
        '.tk-cf summary{cursor:pointer}.tk-cf label{display:block;margin-block:8px}.tk-cf input{margin-right:6px}',
      ].join('\n');
      const action = p => p.action === 'create' ? '作成' : '停止';
      const waiting = {
        read: '状態と結果票を確認中です。',
        prepare: '計画の応答待ちです。',
        confirm: '模擬操作の応答待ちです。受付・結果は未確認です。',
        cancel: '取り消しの応答待ちです。',
        check: '合成資源と照合中です。再実行はしません。',
      };
      const messages = {
        none: '', cancelled: '計画を取り消しました。合成資源の変更はありません。',
        stale: '計画が古いか、対象が変更されました。状態を確認し直してください。',
        unresolved: '結果不明。再実行せず、合成資源と照合してください。',
      };
      async function verify(p) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(p)));
        return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') === p.digest;
      }
      function Plan({ p }) {
        return h('div', null,
          h('strong', null, '演習 ' + p.attempt + ' · Worker の' + action(p)),
          h('p', null, '計画上の変更：', states[p.before], '（版 ', p.revision, '） → ', states[p.after], '（版 ', p.revision + 1, '）'),
          h('p', null, '対象：', p.account, ' / ', p.target),
          h('p', null, '合成資源 ID：', p.resourceId),
          h('p', null, '所有の照合：', p.workspace, ' / ', p.install),
          h('p', null, '実行役：DSH ', p.actor, ' / 合成権限 ', p.authorization),
          h('p', null, '演習の費用なし。外部公開・実アカウントの変更なし。実際の料金は未確認です。'),
          h('small', null, '演習：', scenarios[p.slot], ' · 計画形式 v', p.version),
          h('small', null, '操作 ID：', p.operation),
          p.previous && h('small', null, '作成時の操作 ID：', p.previous),
          h('small', null, '確認期限（UTC）：', new Date(p.expires).toISOString()),
          h('small', null, '計画 SHA-256：', p.digest));
      }
      function install(ctx) {
        const rpc = ctx.remote[namespace], resets = new Set();
        ctx.on('connection/reset', () => { for (const reset of resets) reset(); });
        function Page({ signal }) {
          const [slot, select] = React.useState('normal');
          const [view, set] = React.useState({});
          const [accepted, accept] = React.useState(false);
          const locked = React.useRef(false), generation = React.useRef(0);
          const { value: v, busy, error } = view, p = v?.review;
          React.useEffect(() => {
            function retire() { generation.current++; locked.current = false; }
            function reset() { retire(); set({}); accept(false); }
            resets.add(reset);
            return () => { resets.delete(reset); retire(); };
          }, []);
          React.useEffect(() => {
            if (!p || busy) return;
            const timer = setTimeout(() => {
              if (locked.current) return;
              set({ error: '確認期限が切れました。状態から確認し直してください。' });
              accept(false);
            }, Math.max(0, p.expires - Date.now()));
            return () => clearTimeout(timer);
          }, [p, busy]);
          async function ask(type, payload = {}) {
            if (locked.current || signal.aborted) return;
            const input = { type, slot, ...payload };
            if (!request(input)) return;
            const epoch = ++generation.current;
            locked.current = true;
            set({ busy: true, pending: type });
            try {
              const reply = await rpc.review(input);
              if (!reply.ok || !response(reply.value) || reply.value.slot !== slot) throw Error();
              const value = reply.value;
              const plans = value.rows.map(r => r.plan);
              if (value.review) plans.push(value.review);
              if (!(await Promise.all(plans.map(verify))).every(Boolean)) throw Error();
              if (epoch === generation.current && !signal.aborted) set({ value });
            } catch {
              if (epoch === generation.current && !signal.aborted) set({
                error: '結果を確認できません。再送せず、状態と結果票を読み直してください。',
              });
            } finally {
              if (epoch === generation.current) { locked.current = false; accept(false); }
            }
          }
          const button = (text, fn, disabled = false, primary = false) =>
            h('button', { type: 'button', onClick: fn, disabled: !!busy || disabled, className: primary ? 'primary' : '' }, text);
          return h('section', { className: 'tk-cf', 'aria-label': title },
            h('style', null, css), h('h2', null, title),
            h('p', null, 'オフライン演習専用。実際の Worker は作成・停止しません。'),
            h('small', null, '合成の結果票はこの Host の所有者用です。別の会話でも同じ演習を参照します。'),
            h('label', null, '演習を選択', h('select', { value: slot, disabled: !!busy || !!p,
              onChange: e => { select(e.target.value); set({}); accept(false); } },
              Object.entries(scenarios).map(([key, text]) => h('option', { value: key, key }, text)))),
            !p && button('状態と結果票を確認', () => ask('read')),
            busy && h('p', { role: 'status' }, waiting[view.pending]),
            error && h('p', { role: 'alert' }, error),
            v && h(React.Fragment, null,
              h('p', { role: 'status' }, '合成状態：', states[v.state], ' ', messages[v.notice]),
              v.state === 'stopped' && h('p', null, 'この演習は終了です。下の結果票で計画と照合できます。'),
              slot === 'foreign' && h('p', null, '対象の demo-A と異なる所有者です。他アカウントの資源は参照しません。'),
              p ? h('article', null,
                h(Plan, { p }),
                h('label', null, h('input', { type: 'checkbox', checked: accepted, disabled: !!busy,
                  onChange: e => accept(e.target.checked) }), '所有・対象・費用を確認し、今回の演習だけに同意します'),
                button(action(p) + 'を模擬する', () => ask('confirm', { plan: p, accepted }), !accepted, true),
                button('計画を取り消す', () => ask('cancel', { plan: p, accepted: false })))
                : ['empty', 'running'].includes(v.state)
                  ? button((v.state === 'empty' ? '作成' : '停止') + '計画を表示', () => ask('prepare', { cursor: v.cursor }))
                  : v.state === 'unknown' && button('再実行せずに照合', () => ask('check', { operation: v.rows.at(-1).plan.operation })),
              h('h3', null, '結果票（', v.rows.length, '件）'),
              v.rows.map(r => h('details', { key: r.plan.operation },
                h('summary', null, action(r.plan), '：', results[r.result]), h(Plan, { p: r.plan })))));
        }
        function Tab({ sessionId, useTabInfo }) {
          const { tab } = useTabInfo();
          return !tab.visible || tab.signal.aborted ? null :
            h(Page, { key: JSON.stringify([sessionId, tab.id]), signal: tab.signal });
        }
        ctx.remoteAccess.whenAccess(namespace + '/review', function* () {
          const slot = 'sidebar.right.pane.tab';
          yield ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: pkg }, Tab));
          yield ctx.sidebarRightTabs.register({ id: pkg, kind: 'tobkiri-cloudflare-rehearsal', title: () => title,
            guide: [{ id: 'open', order: 166, title: () => title, description: () => '合成 Worker の計画・結果不明・停止を練習' }] });
        });
      }
      return { inject: ['remote'], async apply(ctx) {
        if (!ctx.remote.$host.isLoopback || !window.isSecureContext
            || !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;
        await ctx.remote.$mount(wire);
        ctx.inject(['remote', 'remote.' + namespace, 'remoteAccess', 'slots', 'sidebarRightTabs'], install);
      } };
    },
  });
})();
