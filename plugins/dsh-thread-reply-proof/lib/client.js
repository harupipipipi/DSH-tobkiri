// Fixed, synthetic ordinary messages only. No injectable sender or arbitrary target.
// A trial owns a single registration, an immutable review and at most one attempt.
(() => {
  'use strict';
  const routes = Object.freeze({
    slackThread: 'Slack ・ 仮想チャンネル A / スレッド 1',
    slackParent: 'Slack ・ 仮想チャンネル A / 親投稿 2',
    discordThread: 'Discord ・ 仮想チャンネル A / スレッド 1',
    discordChannel: 'Discord ・ 仮想チャンネル A / 通常投稿 2',
  });
  const answer = 'テストの返信です。';
  const sender = 'trial-member';
  const parent = 'trial-channel-A';
  const thread = 'trial-thread-1';
  const rootTs = '0000000000.000011';
  const topTs = '0000000000.000022';

  function freeze(object) {
    for (const value of Object.values(object)) if (value && typeof value === 'object') freeze(value);
    return Object.freeze(object);
  }

  // Registration is separate from the provider event. Names, conversation
  // defaults, inbound text and event IDs never confer authority.
  function registration(name) {
    const slack = name.startsWith('slack');
    const bot = slack ? 'slack:trial-app' : 'discord:trial-app';
    const space = slack ? 'trial-workspace' : 'trial-guild';
    const target = slack ? (name === 'slackThread' ? rootTs : topTs)
      : name === 'discordThread' ? thread : undefined;
    const channel = space + '/' + parent;
    const chat = bot + '|' + channel;
    return freeze({
      name, slack, bot, space, chat, channel, target,
      session: 'trial-session', generation: 1, revision: 1, sourceId: 'trial-source',
    });
  }

  // Synthetic snapshots, not permissions read from or granted to a live bot.
  function snapshot(r) {
    return {
      revision: r.revision, sessionId: r.session, generation: r.generation,
      source: { id: r.sourceId, bot: r.bot, users: [sender], chats: [r.channel], writable: true },
      binding: { chat: r.chat, thread: r.target, writable: true },
      mounted: true, member: true, quotePresent: true, locked: false, archived: false,
      channel: r.slack ? undefined : { guild_id: r.space, id: r.target ?? parent,
        ...r.target ? { type: 11, parent_id: parent } : { type: 0 } },
      scopes: r.slack ? ['channels:history', 'chat:write']
        : ['VIEW_CHANNEL', 'READ_MESSAGE_HISTORY', r.target ? 'SEND_MESSAGES_IN_THREADS' : 'SEND_MESSAGES'],
    };
  }

  function envelope(r) {
    if (r.slack) return {
      type: 'event_callback', api_app_id: 'trial-app', team_id: 'trial-workspace',
      event_id: 'trial-event-' + r.name, is_ext_shared_channel: false,
      authorizations: [{ team_id: 'trial-workspace', user_id: 'trial-bot', is_bot: true, is_enterprise_install: false }],
      event: { type: 'message', channel_type: 'channel', channel: parent, user: sender, text: 'trial-input',
        ...r.name === 'slackThread' ? { thread_ts: rootTs, ts: '0000000000.000012' } : { ts: topTs } },
    };
    return { op: 0, t: 'MESSAGE_CREATE', d: {
      guild_id: 'trial-guild', channel_id: r.name === 'discordThread' ? thread : parent,
      type: 0, id: 'trial-message-' + r.name, author: { id: sender, bot: false }, content: 'trial-input',
    } };
  }

  // Always derive placement from the admitted event, then compare it with
  // the pinned conversation and the independently held channel metadata.
  function placement(r, e, live) {
    if (r.slack) {
      const a = e.authorizations[0], m = e.event;
      if (e.type !== 'event_callback' || e.api_app_id !== 'trial-app' || e.team_id !== r.space ||
          e.is_ext_shared_channel !== false || e.authorizations.length !== 1 || a.team_id !== r.space ||
          a.is_bot !== true || a.user_id !== 'trial-bot' || a.is_enterprise_install !== false ||
          m.type !== 'message' || m.channel_type !== 'channel' || m.subtype || m.bot_id || m.user !== sender ||
          m.channel !== parent) return 'outside';
      if (!m.ts || !m.channel || !e.event_id || (r.name === 'slackThread' && !m.thread_ts)) return 'missing';
      const root = Object.hasOwn(m, 'thread_ts') ? m.thread_ts : m.ts;
      if (root !== r.target || (m.ts === root) !== (r.name === 'slackParent')) return 'outside';
      return {
        id: m.ts, event: e.event_id, body: m.text,
        request: { channel: m.channel, thread_ts: root, reply_broadcast: false, text: answer,
          mrkdwn: false, unfurl_links: false, unfurl_media: false },
      };
    }
    const m = e.d, context = live.channel;
    if (e.op !== 0 || e.t !== 'MESSAGE_CREATE' || m.type !== 0 || m.guild_id !== r.space ||
        m.author.id !== sender || m.author.bot !== false || m.webhook_id) return 'outside';
    if (!m.channel_id || !m.id || !context) return 'missing';
    if (m.channel_id !== (r.target ?? parent) || context.id !== m.channel_id ||
        context.guild_id !== r.space || (r.target ? context.type !== 11 || context.parent_id !== parent
          : context.type !== 0)) return 'outside';
    return {
      id: m.id, event: m.id, body: m.content,
      request: { channel_id: m.channel_id, content: answer,
        message_reference: { type: 0, guild_id: m.guild_id, channel_id: m.channel_id,
          message_id: m.id, fail_if_not_exists: true },
        allowed_mentions: { parse: [], replied_user: false } },
    };
  }

  function expired(live, deadline) {
    const now = Date.now() + (live.testAdvance ?? 0);
    return !Number.isSafeInteger(now) || !Number.isSafeInteger(deadline) || now >= deadline || now < deadline - 120000;
  }

  function check(r, live, deadline) {
    const { source, binding, scopes } = live;
    if (expired(live, deadline)) return 'expired';
    if (!live.quotePresent) return 'missing';
    if (!live.mounted || live.locked || live.archived) return 'unavailable';
    if (live.sessionId !== r.session || live.generation !== r.generation ||
        live.revision !== r.revision || source.id !== r.sourceId) return 'stale';
    if (source.bot !== r.bot || source.chats.length !== 1 || source.chats[0] !== r.channel ||
        source.users.length !== 1 || source.users[0] !== sender || source.writable !== true ||
        binding.chat !== r.chat || binding.thread !== r.target || binding.writable !== true) return 'forbidden';
    const needs = r.slack ? ['channels:history', 'chat:write']
      : ['VIEW_CHANNEL', 'READ_MESSAGE_HISTORY', r.target ? 'SEND_MESSAGES_IN_THREADS' : 'SEND_MESSAGES'];
    if (!live.member || !needs.every(scope => scopes.includes(scope))) return 'forbidden';
  }

  // The same Slack timestamp can occur in another channel. Qualify the
  // message key, not just the chat key, before projecting to DSH IM.
  function plan(r, location, deadline, live) {
    const quote = r.chat + '/' + location.id;
    return freeze({
      route: r.name, source: r.sourceId, revision: r.revision, generation: r.generation, deadline,
      authority: { bot: live.source.bot, space: r.space, sender: live.source.users[0],
        writable: live.source.writable, binding: { ...live.binding }, scopes: [...live.scopes] },
      chat: r.chat, options: { session: r.session, quote, operationId: 'trial-reply/' + quote,
        ...r.target ? { thread: r.target } : {} },
      request: location.request,
    });
  }

  // There is deliberately no callback accepting a send function. Even success
  // requires a matching receipt; transport loss and drift are terminal.
  async function memoryReceipt(outbox, ticket, outcome) {
    outbox.push(ticket); // Count actual transport entries, including missing responses.
    const q = ticket.request;
    if (outcome === 'timeout') throw Error('No receipt');
    if (outcome === 'refused') return { status: 'failed' };
    const self = 'trial-bot';
    if (q.channel) return { status: 'confirmed', ok: true, channel: q.channel,
      message: { user: self, ts: '0000000000.000099', thread_ts: outcome === 'drift' ? 'other' : q.thread_ts,
        text: q.text } };
    return { status: 'confirmed', id: 'trial-answer', author: { id: self },
      channel_id: outcome === 'drift' ? 'other' : q.channel_id, content: q.content,
      message_reference: { ...q.message_reference } };
  }

  function settle(ticket, result) {
    if (result.status === 'failed') return 'refused';
    if (result.status !== 'confirmed') return 'uncertain';
    const q = ticket.request;
    const matches = q.channel
      ? result.ok === true && result.channel === q.channel && result.message?.user === 'trial-bot' &&
        result.message.ts && result.message.thread_ts === q.thread_ts && result.message.text === q.text
      : result.id && result.author?.id === 'trial-bot' && result.channel_id === q.channel_id &&
        result.content === q.content && result.message_reference?.message_id === q.message_reference.message_id &&
        result.message_reference.channel_id === q.channel_id &&
        result.message_reference.guild_id === q.message_reference.guild_id;
    return matches ? 'confirmed' : 'uncertain';
  }

  // Only fixed faults may be selected. No external event, config, address,
  // permission object, transcript or user-supplied response is ingested.
  function sample(r, variant) {
    const e = envelope(r);
    switch (variant) {
      case 'original': break;
      case 'retry': if (r.slack) e.event_id += '-again'; break;
      case 'drift': if (r.slack) e.event.text += '!'; else e.d.content += '!'; break;
      case 'reused-event': if (!r.slack || r.name !== 'slackThread') return; e.event.ts = '0000000000.000013'; break;
      case 'workspace': if (r.slack) e.team_id = 'other'; else e.d.guild_id = 'other'; break;
      case 'sender': if (r.slack) e.event.user = 'other'; else e.d.author.id = 'other'; break;
      case 'bot': if (r.slack) e.event.bot_id = 'self'; else e.d.author.bot = true; break;
      case 'edit': if (r.slack) e.event.subtype = 'message_changed'; else e.t = 'MESSAGE_UPDATE'; break;
      case 'channel': if (r.slack) e.event.channel = 'other'; else e.d.channel_id = parent + '-other'; break;
      case 'sibling': if (r.slack) e.event.thread_ts = '0000000000.000055'; else e.d.channel_id = 'trial-thread-2'; break;
      case 'anchor': if (r.slack) delete e.event.ts; else delete e.d.id; break;
      case 'parent': if (r.slack) delete e.event.thread_ts; else e.d.channel_id = parent; break;
      case 'external': if (!r.slack) return; e.is_ext_shared_channel = true; break;
      case 'app': if (!r.slack) return; e.api_app_id = 'other'; break;
      case 'install': if (!r.slack) return; e.authorizations[0].team_id = 'other'; break;
      default: return;
    }
    return e;
  }

  function createTrial() {
    let route, live, deadline, admitted, ticket;
    const outbox = [];
    let phase = 'disabled';
    const state = code => {
      // Expiry can coincide with a duplicate. Keep both facts visible; a
      // settled trial must never be relabelled by the registration deadline.
      const open = phase === 'registered' || phase === 'accepted';
      const shown = open && (code === 'expired' || expired(live, deadline)) ? 'expired' : phase;
      return Object.freeze({ code: code ?? shown, phase: shown, deadline, attempts: outbox.length, ticket, attempt: outbox[0] });
    };
    function register(name) {
      if (phase !== 'disabled' || typeof name !== 'string' || !Object.hasOwn(routes, name)) return state('invalid');
      route = registration(name);
      live = snapshot(route);
      deadline = Date.now() + 120000; // Local test lifetime, not an API response window.
      phase = 'registered';
      return state();
    }
    function receive(variant = 'original') {
      if (!route) return state();
      const input = sample(route, variant);
      if (!input) return state('invalid');
      const found = placement(route, input, live);
      if (typeof found === 'string') return state(found);
      if (admitted) {
        // An envelope retry with another event ID cannot reopen the same
        // native message. A changed revision invalidates an unspent review.
        if (found.id === admitted.id && found.body === admitted.body) return state('duplicate');
        if (found.event !== admitted.event && found.id !== admitted.id) return state('outside');
        if (phase === 'accepted') phase = 'changed';
        return state('changed');
      }
      const reason = check(route, live, deadline);
      if (reason) return state(reason);
      if (variant !== 'original' || phase !== 'registered') return state('invalid');
      admitted = found;
      ticket = plan(route, admitted, deadline, live);
      phase = 'accepted';
      return state();
    }
    function vary(fault) {
      if (!['registered', 'accepted'].includes(phase)) return state('invalid');
      switch (fault) {
        case 'expired': live.testAdvance = 120000; break;
        case 'missing': live.quotePresent = false; break;
        case 'unavailable': live.mounted = false; break;
        case 'archived': live.archived = true; break;
        case 'locked': live.locked = true; break;
        case 'member': live.member = false; break;
        case 'session': live.sessionId = 'previous'; break;
        case 'generation': live.generation++; break;
        case 'revision': live.revision++; break;
        case 'source': live.source.id = 'other'; break;
        case 'bot': live.source.bot = 'other'; break;
        case 'all-chats': live.source.chats = []; break;
        case 'any-sender': live.source.users = []; break;
        case 'readonly': live.source.writable = false; break;
        case 'unbound': live.binding.writable = false; break;
        case 'other-chat': live.binding.chat = 'other'; break;
        case 'other-thread': live.binding.thread = 'other'; break;
        case 'whole-chat': if (!route.target) return state('invalid'); delete live.binding.thread; break;
        case 'parent': if (route.name !== 'discordThread') return state('invalid'); live.channel.parent_id = 'other'; break;
        case 'history': live.scopes = live.scopes.filter(s => !s.includes('HISTORY') && !s.includes('history')); break;
        case 'view': if (route.slack) return state('invalid'); live.scopes = live.scopes.filter(s => s !== 'VIEW_CHANNEL'); break;
        case 'send':
          live.scopes = route.slack ? ['channels:history']
            : ['VIEW_CHANNEL', 'READ_MESSAGE_HISTORY', route.target ? 'SEND_MESSAGES' : 'SEND_MESSAGES_IN_THREADS'];
          break;
        default: return state('invalid');
      }
      return state('varied');
    }
    async function confirm(review, outcome = 'matched') {
      if (phase !== 'accepted' || review !== ticket) return state('invalid');
      if (!['matched', 'timeout', 'refused', 'drift'].includes(outcome)) return state('invalid');
      const resolved = placement(route, envelope(route), live);
      const reason = typeof resolved === 'string' ? resolved : check(route, live, deadline);
      if (reason || resolved.body !== admitted.body || resolved.event !== admitted.event ||
          JSON.stringify(plan(route, resolved, deadline, live)) !== JSON.stringify(ticket)) {
        phase = reason || 'changed';
        return state();
      }
      // No await or callback between checking the latest permission, reserving
      // the one operation and committing the exact reviewed in-memory request.
      phase = 'pending';
      let result;
      try { result = settle(ticket, await memoryReceipt(outbox, ticket, outcome)); }
      catch { result = 'uncertain'; }
      if (phase === 'pending') phase = result;
      return state();
    }
    function close() {
      if (phase === 'pending') phase = 'uncertain';
      else if (['disabled', 'registered', 'accepted'].includes(phase)) phase = 'cancelled';
      route = live = admitted = ticket = undefined;
      return state();
    }
    return Object.freeze({ register, receive, vary, confirm, close, state: () => state() });
  }

  if (typeof window === 'undefined') {
    module.exports = { createTrial, routes };
    return;
  }

  window.__ModuleLoader__.load({
    id: 'dsh-tobkiri-thread-reply-proof',
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = 'スレッド返信の検証';
      const tone = { color: 'light-dark(#075d58,#98e6d2)' };
      const box = { border: '1px solid #8998b470', padding: '8px 12px', borderRadius: 8, font: 'inherit',
        maxWidth: '100%', background: 'Canvas', color: 'CanvasText', cursor: 'pointer' };
      const row = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' };
      const stages = {
        disabled: '未登録', registered: '登録済み ・ 未受信', accepted: '受付済み ・ 返信の確認待ち',
        pending: '照合中 ・ 再試行不可', confirmed: '模擬返信の宛先と結果が一致',
        outside: '送信先が登録と不一致', changed: '受信内容が変化 ・ 返信なし',
        missing: '元の送信先が不明', unavailable: '利用不可', expired: '試験の有効期限切れ',
        stale: '登録またはセッションの版が変化', forbidden: 'この会話への返信権限なし',
        refused: '模擬送信が拒否されました', uncertain: '結果不明 ・ 再送しません',
      };
      const scenarios = {
        matched: '正常な応答', 'other-thread': '別スレッドの許可', send: '送信権限なし',
        generation: 'セッションの世代交代', missing: '元の投稿が消失', unavailable: '接続不可',
        expired: '期限切れ', timeout: '応答なし', drift: '別の宛先の応答', refused: '投稿拒否',
      };
      function button(text, action, disabled = false, accent = false) {
        return h('button', { type: 'button', onClick: action, disabled, style: { ...box,
          ...accent && { color: 'white', background: '#08695f' },
          ...disabled && { opacity: 0.55, cursor: 'auto' } } }, text);
      }
      function choices(label, value, set, items, disabled) {
        return h('label', null, label + ' ', h('select', { style: box, value, disabled,
          onChange: e => set(e.target.value) },
        Object.entries(items).map(([id, text]) => h('option', { key: id, value: id }, text))));
      }
      function Review({ ticket }) {
        const q = ticket.request;
        const receipt = q.channel ? 'channel A → 親投稿 ' + q.thread_ts + '（全体通知なし）'
          : q.channel_id + ' → ' + q.message_reference.message_id + '（メンションなし）';
        const permissions = ticket.authority.scopes.join(' / ');
        return h('section', { style: { padding: '12px 14px', border: '1px solid #8998b470', borderRadius: 10 } },
          h('b', null, routes[ticket.route]), h('div', { style: tone }, receipt),
          h('div', { style: { marginBlock: 6 } }, '返信文：' + answer),
          h('small', null, '必要な権限：' + permissions),
          h('details', null, h('summary', { style: { cursor: 'pointer', marginTop: 7 } }, '固定した宛先・引用・世代を見る'),
            h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 } },
              JSON.stringify(ticket, null, 2))));
      }
      function Panel({ close }) {
        const dialog = React.useRef(null);
        const trial = React.useRef(null);
        const [name, select] = React.useState('');
        const [scenario, choose] = React.useState('matched');
        const [view, show] = React.useState({ phase: 'disabled', attempts: 0 });
        React.useLayoutEffect(() => {
          dialog.current.showModal();
          return () => { trial.current?.close(); trial.current = null; };
        }, []);
        React.useEffect(() => {
          if (view.phase !== 'registered' && view.phase !== 'accepted') return;
          const task = trial.current;
          const timer = setTimeout(() => {
            if (task && trial.current === task) show(task.state());
          }, Math.max(0, view.deadline - Date.now()));
          return () => clearTimeout(timer);
        }, [view]);
        const start = () => {
          trial.current = createTrial();
          show(trial.current.register(name));
        };
        const reset = () => {
          trial.current?.close();
          trial.current = null;
          show({ phase: 'disabled', attempts: 0 });
          select('');
          choose('matched');
        };
        async function reply() {
          const task = trial.current;
          const transport = ['matched', 'refused', 'timeout', 'drift'].includes(scenario);
          if (!transport && task.vary(scenario).code !== 'varied') return;
          const result = task.confirm(view.ticket, transport ? scenario : 'matched');
          show(task.state());
          const next = await result;
          if (trial.current === task) show(next);
        }
        const idle = view.phase === 'disabled', reviewing = view.phase === 'accepted';
        return h('dialog', { ref: dialog, 'aria-label': title, onClose: close,
          style: { padding: 20, margin: 'auto', width: 'min(660px,95vw)', boxSizing: 'border-box', maxHeight: '92dvh',
            overflow: 'auto', overflowWrap: 'anywhere', border: '1px solid #8998b470', color: 'CanvasText', background: 'Canvas',
            font: '14px/1.55 system-ui,sans-serif', borderRadius: 15, colorScheme: 'light dark' } },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 14 } },
          h('header', { style: { ...row, justifyContent: 'space-between' } },
            h('strong', { style: { fontSize: 18 } }, title), button('閉じて破棄', () => dialog.current.close())),
          h('div', { style: { ...tone, borderRadius: 10, padding: 12, background: '#10a28317' } },
            h('b', null, '合成データ専用 ・ 外部送信なし'), h('br'),
            'Slack・Discord には接続しません。受付と返信の結果を分けて確認できます。'),
          h('div', { style: row },
            choices('試験先', name, select, { '': '選択してください', ...routes }, !idle),
            idle ? button('登録', start, !name, true) : button('試験をリセット', reset)),
          !idle && h('div', { style: row },
            button('合成メッセージを受信', () => show(trial.current.receive()), view.phase !== 'registered'),
            button('同じ投稿を再受信', () => show(trial.current.receive()), !view.ticket || view.phase === 'pending')),
          view.ticket && h(Review, { ticket: view.ticket }),
          view.ticket && h('div', { style: row },
            choices('確定時の条件', scenario, choose, scenarios, !reviewing),
            button('この宛先に一度だけ模擬返信', reply, !reviewing, true)),
          h('div', { role: 'status', style: { fontWeight: 600, ...tone } },
            stages[view.phase] + ' ・ 試行 ' + view.attempts + ' 回',
            view.code === 'duplicate' && h('div', null, '重複受信を除外')),
          h('small', null, '登録から120秒間のみ有効。別の会話や親チャンネルへの代替送信は行いません。',
            '記録はこの試験の間だけ保持します。')));
      }
      function Launcher({ wide }) {
        const [open, set] = React.useState(false);
        return h(React.Fragment, null,
          h('button', { type: 'button', title, 'aria-label': title, onClick: () => set(true),
            style: { ...row, color: 'inherit', padding: '8px 10px', font: 'inherit', cursor: 'pointer' } },
          h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
            stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round' },
          h('path', { d: 'M9 5 3 11l6 6v-4h4c4 0 6 1 8 5 0-7-3-10-8-10H9V5Z' })),
          wide && title),
          open && h(Panel, { close: () => set(false) }));
      }
      function apply(ctx) {
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) || window !== window.top ||
            window.dshDesktop || '__TAURI_INTERNALS__' in window || '__DSH_NATIVE_PICKER__' in window ||
            !globalThis.HTMLDialogElement?.prototype.showModal) return;
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'tobkiri.thread-reply-proof', order: 95,
        }, Launcher));
      }
      return { inject: ['slots'], apply };
    },
  });
})();
