import React, { useLayoutEffect, useSyncExternalStore } from 'react'
import { closing, inspect } from './pair.js'
import { connected, current, open, owner, selected } from './view.js'

const button = {
  background: 'transparent', color: 'inherit', border: '1px solid #8294ab78',
  padding: '2px 7px', borderRadius: 7, font: 'inherit', fontSize: 12,
  cursor: 'pointer', whiteSpace: 'nowrap',
}
const marked = { ...button, background: '#13866e22', borderColor: '#13866e99' }
const ttl = 15000
const local = () => window.top === window && window.isSecureContext
  && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const active = () => local() && document.visibilityState === 'visible' && document.hasFocus()

export const inject = []
export function apply(ctx) {
  const page = { baseline: globalThis.__DSH_REMOTE_ACCESS__, active }
  if (!local() || !owner(page.baseline)) return
  ctx.inject(['slots', 'sessions', 'workspaces', 'connection', 'remote'], scope => {
    let state = { grant: null, pair: null }
    let timer
    const listeners = new Set()
    const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
    const useView = () => useSyncExternalStore(subscribe, () => state)
    function set(grant, pair = null) {
      clearTimeout(timer)
      state = { grant, pair }
      for (const listener of listeners) listener()
    }
    function clear() {
      if (state.pair) set(state.grant)
    }
    function valid(grant, pair) {
      if (grant !== state.grant || !pair || performance.now() >= pair.expires) return false
      const view = current(scope, page, grant)
      return !!view && view.window.revision === pair.revision
    }
    function watch() {
      if (!state.pair) return
      if (!valid(state.grant, state.pair)) { clear(); return }
      timer = setTimeout(watch, Math.min(250, state.pair.expires - performance.now()))
    }
    function choose(grant, messageId, nodes) {
      if (grant !== state.grant) return
      const view = current(scope, page, grant)
      if (!view) return clear()
      const pair = {
        ...inspect(view.window, nodes, messageId),
        messageId, revision: view.window.revision, expires: performance.now() + ttl,
      }
      if (!valid(grant, pair)) return clear()
      set(grant, pair)
      watch()
    }

    scope.effect(() => {
      document.addEventListener('visibilitychange', clear)
      window.addEventListener('blur', clear)
      window.addEventListener('pagehide', clear)
      return () => {
        document.removeEventListener('visibilitychange', clear)
        window.removeEventListener('blur', clear)
        window.removeEventListener('pagehide', clear)
        set(null)
      }
    })
    function Action({ sessionId, messageId, useChat }) {
      const nodes = useChat(c => c.nodes)
      const { grant, pair } = useView()
      useLayoutEffect(() => () => {
        if (state.grant?.sessionId === sessionId && state.pair?.messageId === messageId) clear()
      }, [sessionId, messageId, nodes])
      if (grant?.sessionId !== sessionId || !grant.allowed || !connected(scope, page)) return null
      const chosen = pair?.messageId === messageId
      return <button type="button" aria-label="この入力への回答を照合" title="表示中の会話の範囲で照合（15秒間）"
        style={chosen ? marked : button} aria-pressed={chosen}
        onClick={event => { if (event.isTrusted) choose(grant, messageId, nodes) }}>
        {chosen ? '選択中' : '回答照合'}
      </button>
    }
    function Tail({ sessionId, turn, seq }) {
      const { grant, pair } = useView()
      if (grant?.sessionId !== sessionId || !closing(turn, seq, pair) || !valid(grant, pair)) return null
      return <div style={{ ...marked, padding: '5px 9px', cursor: 'auto', width: 'fit-content' }}>
        選択した入力への回答 · 第{pair.turn}ターン
      </div>
    }

    // Use the main composer's own Session/Workspace access Hooks. A change
    // unmounts this grant before any action on the next selection can run.
    function Grant({ props, workspaceId }) {
      const { sessionId, useAccess, useWorkspaceAccess } = props
      const history = useAccess('session/page')
      const follow = useAccess('session/follow')
      const prompt = useAccess('session/prompt')
      const space = useWorkspaceAccess(workspaceId, 'workspace/follow')
      const allowed = [history, follow, prompt, space].every(value => value === true)
      const { grant, pair } = useView()
      const binding = allowed ? scope.sessions.binding(sessionId) : undefined
      useLayoutEffect(() => {
        if (!binding || !allowed) return
        const own = { sessionId, workspaceId, allowed, binding: new WeakRef(binding) }
        set(own)
        return () => { if (state.grant === own) set(null) }
      }, [sessionId, workspaceId, allowed, binding])
      if (!allowed || grant?.sessionId !== sessionId || !valid(grant, pair)) return null
      return <section aria-label="回答の照合" style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center',
        marginInline: 'clamp(8px, 4%, 32px)', padding: '8px 12px', border: '1px solid #8294ab55', borderRadius: 12, fontSize: 13, lineHeight: 1.5 }}>
        <div style={{ flex: '1 1 240px' }}>
          <div role="status">{pair.status === 'matched' ? '読み込み済みの第' + pair.turn + 'ターンで回答が一致しました。'
            : pair.status === 'not-completed' ? 'このターンは正常に完了していません。'
            : '表示中の記録だけでは入力と回答を一対一で確認できません。'}</div>
          <small>15秒間の表示のみ。送信・再生や処理の停止は行いません。</small>
        </div>
        <button type="button" style={button} onClick={clear}>照合を解除</button>
      </section>
    }
    function Dock(props) {
      const { useSessions, useWorkspaces, useSession, sessionId } = props
      const workspaceId = selected(useSessions(s => s), useWorkspaces(s => s), sessionId)
      const ready = useSession(s => open(s, sessionId))
      return ready && workspaceId ? <Grant props={props} workspaceId={workspaceId}/> : null
    }
    for (const [name, Component] of [
      ['conversation.chat.user-actions', Action],
      ['conversation.chat.turnTail', Tail],
      ['conversation.input.dock', Dock],
    ]) {
      scope.slots.inject(name, () => scope.slots.register({ name, id: 'tobkiri-reply-pair', order: 109 }, Component))
    }
  })
}
