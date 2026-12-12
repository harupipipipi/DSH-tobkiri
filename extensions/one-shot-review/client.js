// Web client only. All authority stays in DSH's original approval composer.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-one-shot-review',
  factory(require) {
    const { createElement: h, useState, useEffect } = require('react')
    const { Modal } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const slot = 'conversation.session.header.utilities'
    const identities = new WeakMap()
    const border = '1px solid var(--dsw-alias-border-l3, #8885)'
    const secondary = 'var(--dsw-alias-label-secondary, inherit)'
    const flex = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }

    // Workspace membership comes from the Host's registry. A path prefix,
    // display title, retained child or archived row is not proof of membership.
    function scopeOf(anchor, sessions, spaces) {
      if (sessions.phase !== 'ready' || spaces.phase !== 'ready' ||
        spaces.state !== 'idle' || spaces.error !== null) return null
      const matches = spaces.items.filter(item => item.sessionIds.includes(anchor))
      if (matches.length !== 1) return null
      const space = matches[0]
      const ids = new Set(space.sessionIds)
      for (const id of spaces.archivedSessionIds) ids.delete(id)
      for (const other of spaces.items) {
        if (other === space) continue
        for (const id of other.sessionIds) ids.delete(id)
      }
      const members = new Map()
      for (const id of sessions.ids) {
        if (!ids.has(id)) continue
        const row = sessions.byId[id]
        if (row?.id !== id || row.origin === 'subagent' || row.origin === 'side') continue
        members.set(id, row)
      }
      return members.has(anchor) ? { space, members } : null
    }

    function same(a, b) {
      return a === b || Boolean(a && b && a.identity === b.identity && a.key === b.key &&
        a.id === b.id && a.tool === b.tool && a.call === b.call &&
        a.reason === b.reason && a.text === b.text)
    }

    // A synchronous read via the resource owner's guard. Immediately dispose:
    // a future grant must never complete a click that was denied today.
    function allowed(service, id, action) {
      let now = false
      const stop = service.whenAccess(id, action, () => {
        now = true
        return () => {}
      })
      stop()
      return now
    }

    function bind(ctx, anchor) {
      const pending = ctx.uiSession.pendingInteractions

      function describe(id, request) {
        if (request?.kind !== 'approval' || request.sessionId !== id || request.answerable !== true ||
          typeof request.key !== 'string' || !request.key ||
          typeof request.toolName !== 'string' || !request.toolName) return null
        const text = request.displayReason === undefined
          ? request.reason : ctx.locale.resolveText(request.displayReason)
        // Keep render identity only for comparisons. It is NOT a version or a
        // capability. Never call an interaction method or read its result.
        if (!identities.has(request)) identities.set(request, {})
        return { identity: identities.get(request), key: request.key, id, call: request.callId, tool: request.toolName,
          reason: request.reason, text: typeof text === 'string' ? text : '' }
      }

      return {
        hooks: { reviewQueue: pending },
        reviewScope: (sessions, spaces) => scopeOf(anchor, sessions, spaces),
        describe,
        same,
        reviewOne(workspaceId, expected) {
          try {
            const live = scopeOf(anchor, ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot())
            if (!live || live.space.workspaceId !== workspaceId ||
              live.members.get(expected.id)?.blank !== false ||
              !allowed(ctx.uiWorkspace, workspaceId, 'workspace/follow') ||
              !allowed(ctx.uiSession, anchor, 'session/follow') ||
              !allowed(ctx.uiSession, expected.id, 'session/follow') ||
              !same(expected, describe(expected.id, pending.getSnapshot().get(expected.id)))) return false
            ctx.uiWorkspace.openSession(expected.id)
            return true
          } catch {
            // Do not retry navigation, print a reason, or fall back to another item.
            return false
          }
        },
      }
    }

    function button(label, onClick, props = {}) {
      return h('button', { type: 'button', onClick, ...props, style: {
        border, color: 'inherit', borderRadius: 8, background: 'transparent',
        font: 'inherit', fontSize: 13, padding: '5px 10px', cursor: 'pointer',
      } }, label)
    }

    // Per-session state lives only while this dialog and access grant exist.
    function Item({ api, session, workspaceId, pending, close, count }) {
      const current = api.describe(session.id, pending)
      const [view, setView] = useState({ item: current, status: 'idle' })
      const active = Boolean(current)
      useEffect(() => {
        if (!active) return
        count(n => n + 1)
        return () => count(n => n - 1)
      }, [active, count])

      if (!api.same(view.item, current)) {
        setView({ item: current, status: current ? 'changed' : 'gone' })
        return null
      }
      const name = session.title || session.displayTitle
      if (!current) return view.status === 'gone'
        ? h('p', { role: 'status' }, h('bdi', null, name), '：提示終了（期限切れ・取消などの理由は不明）')
        : null

      const choose = status => setView({ item: current, status })
      const selected = view.status === 'selected'
      const held = view.status === 'held'
      const open = () => {
        if (api.reviewOne(workspaceId, current)) close()
        else choose('stale')
      }
      return h('article', { style: { display: 'grid', gap: 8, padding: 12, border, borderRadius: 12 } },
        h('div', { style: flex },
          h('strong', null, h('bdi', null, current.tool)), h('bdi', { style: { color: secondary } }, name)),
        h('div', { dir: 'auto', style: { whiteSpace: 'pre-wrap' } }, current.text || '理由は未提示です。'),
        h('small', { style: { color: secondary } }, '期限・内容の版：DSH からの提供なし'),
        view.status === 'changed' && h('div', { role: 'status' }, '提示が変わりました。内容を確認し直してください。'),
        view.status === 'stale' && h('div', { role: 'alert' }, '現在の提示を確認できません。一覧を開き直してください。'),
        held && h('div', { role: 'status' }, 'この一覧で保留中。要求は待機したままです。'),
        selected && h('div', null, '移動先で最新の対象・内容を確認し、許可または拒否を選んでください。'),
        view.status !== 'stale' && h('div', { style: flex },
          selected ? button('標準の確認画面へ', open) : button('この要求を確認', () => choose('selected')),
          button(held ? '保留を解除' : '保留', () => choose(held ? 'idle' : 'held')),
          selected && button('選択を戻す', () => choose('idle'))))
    }

    function Member(props) {
      const allowed = props.api.useSessionAccess(props.session.id, 'session/follow')
      return allowed ? h(Item, props) : null
    }

    function Queue({ api, scope, close }) {
      const queue = api.useReviewQueue(s => s)
      const [total, count] = useState(0)
      // Only subscribe to member rows that can have an approval. Retain their
      // ids (not content) until close so a withdrawal is explicitly visible.
      const [seen, setSeen] = useState(new Set())
      const ids = new Set(seen)
      for (const [id, request] of queue) {
        if (scope.members.get(id)?.blank === false && request.kind === 'approval') ids.add(id)
      }
      if (ids.size !== seen.size) setSeen(ids)
      return h(Modal, {
        open: true, title: '承認待ちの確認', closeLabel: '閉じる', onClose: close,
        description: '同じワークスペースで各会話が今提示する1件のみ。ここでは承認・拒否されません。保留の印は閉じると消えます。',
      }, h('div', { style: { display: 'grid', gap: 12, maxHeight: '55dvh',
        overflowY: 'auto', overflowWrap: 'anywhere', padding: 2, fontSize: 14 } },
      h('strong', null, h('bdi', null, scope.space.title)),
      total === 0 && h('p', null, '現在確認できる要求はありません。'),
      [...ids].map(id => {
        const session = scope.members.get(id)
        return session?.blank === false && h(Member, { api, key: id, session, workspaceId: scope.space.workspaceId,
          pending: queue.get(id), count, close })
      })))
    }

    function Workspace({ api, scope }) {
      const allowed = api.useWorkspaceAccess(scope.space.workspaceId, 'workspace/follow')
      return allowed ? h(Action, { api, scope }) : null
    }

    function Action({ api, scope }) {
      const [open, setOpen] = useState(false)
      return h('div', null,
        button('承認待ち', () => setOpen(true), { 'aria-haspopup': 'dialog' }),
        open && h(Queue, { api, scope, close: () => setOpen(false) }))
    }

    function Header(api) {
      const scope = api.reviewScope(api.useSessions(s => s), api.useWorkspaces(s => s))
      const allowed = api.useSessionAccess(api.sessionId, 'session/follow')
      return scope && allowed
        ? h(Workspace, { api, scope, key: JSON.stringify([api.sessionId, scope.space.workspaceId]) })
        : null
    }

    function apply(ctx) {
      ctx.inject(['slots', 'uiSession', 'uiWorkspace', 'sessions', 'workspaces', 'locale', 'remoteAccess'], s => {
        s.remoteAccess.whenAccess('session/list', () => s.slots.inject(slot, () =>
          s.slots.register({ name: slot, id: 'tobkiri.one-shot-review', order: -6,
            inject: anchor => bind(s, anchor) }, Header)))
      })
    }

    return { inject: [], apply }
  },
})
