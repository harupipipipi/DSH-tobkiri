import React, { useLayoutEffect, useReducer, useRef, useState } from 'react'
import { current, describe, navigate, reconcile } from './tabs.js'

const namespace = 'tobkiri-workspace-session-tabs'
const css = [
  '.tst-bar{display:flex;align-items:center;gap:5px;padding:5px 12px;flex:none;min-width:0;border-bottom:1px solid #8491ac30;font:inherit;font-size:13px;line-height:1.4}',
  '.tst-tabs{display:flex;min-width:0;gap:4px;overflow-x:auto;scrollbar-width:thin;overscroll-behavior-inline:contain}',
  '.tst-item{display:flex;align-items:center;min-width:0;flex:none;border:1px solid transparent;border-radius:8px}',
  '.tst-item[data-active=true]{background:#508aff17;border-color:#508aff55}',
  '.tst-bar button{border:0;background:transparent;font:inherit;color:inherit;cursor:pointer;border-radius:6px;white-space:nowrap;display:flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:3px 7px;flex:none}',
  '.tst-bar button:enabled:hover{background:#8491ac23}.tst-bar button:disabled{opacity:.35;cursor:default}',
  '.tst-bar button:focus-visible{outline:2px solid #508aff;outline-offset:-2px}',
  '.tst-bar [role=tab]{min-width:0;flex:1}.tst-item{max-width:min(285px,80vw)}',
  '.tst-title{max-width:15em;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}',
  '.tst-activity{background:#33887222;border-radius:6px;padding:1px 4px;font-size:11px}.tst-activity[data-wait=true]{background:#dd951b26}',
  '.tst-dot{width:7px;height:7px;border-radius:50%;background:#4484f7;flex:none}.tst-dot[data-error=true]{background:#e35f58}',
  '.tst-bar .tst-action{font-size:17px;min-width:30px}.tst-bar .tst-close{font-size:16px;min-width:24px;padding:2px 5px}',
  '@media(pointer:coarse){.tst-bar button{min-height:38px}.tst-bar .tst-close{min-width:34px}}',
].join('')

function Strip({ list, statuses, view, useWorkspaceAccess, host }) {
  const { active, workspaceId } = view
  const canCreate = useWorkspaceAccess(workspaceId, 'session/create')
  const tabs = reconcile(host.book, view)
  const [, render] = useReducer(value => value + 1, 0)
  const [notice, tell] = useState('')
  const selector = useRef()
  const recent = tabs.closed.at(-1)
  const can = action => action === 'new' ? canCreate : action === 'close' ? tabs.ids.length > 1 : !!recent

  function act(action, id, keyboard = false) {
    const latest = host.read()
    if (latest?.workspaceId !== workspaceId || latest.active !== active) return
    tell('')
    if (action === 'new') {
      if (canCreate) void host.workspace.openWorkspace(workspaceId).catch(() => {
        tell('新しい会話を開けませんでした。')
      })
      return
    }
    try {
      const changed = navigate(host.book, view, latest, action, id, target => {
        if (keyboard) host.focus = target
        host.workspace.openSession(target)
      })
      if (changed) render()
    } catch {
      host.focus = undefined
      tell('会話を開けませんでした。タブはそのままです。')
    }
  }

  useLayoutEffect(() => {
    host.book.set(workspaceId, tabs)
    host.command = action => can(action) ? { status: 'handled', run: () => act(action) } : { status: 'pass' }
    return () => { host.command = undefined }
  })
  useLayoutEffect(() => {
    const track = selector.current
    const current = track.querySelector('[aria-selected=true]').parentElement
    const reveal = () => {
      // Only move this strip, never the conversation's scroll position.
      const item = current.getBoundingClientRect()
      const box = track.getBoundingClientRect()
      if (item.left < box.left) track.scrollLeft += item.left - box.left
      else if (item.right > box.right) track.scrollLeft += item.right - box.right
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(track)
    return () => observer.disconnect()
  }, [active, tabs.ids.length])
  useLayoutEffect(() => {
    if (host.focus !== active) return
    const tab = selector.current.querySelector('[aria-selected=true]')
    // Switching sessions can remount the frame and DSH focuses the draft on
    // mount. Return to the tab only after a key pressed *inside* this strip.
    const frame = requestAnimationFrame(() => {
      if (host.focus === active && tab?.isConnected) tab.focus({ preventScroll: true })
      host.focus = undefined
    })
    return () => cancelAnimationFrame(frame)
  }, [active, tabs.ids.length])

  // Local keys work even on Web/Linux, where the shared registry admits only
  // a few reserved combinations. They never see editor, IME or terminal input.
  function onKeyDown(event) {
    if (event.target.getAttribute('role') !== 'tab' || event.nativeEvent.isComposing
      || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const here = tabs.ids.indexOf(active)
    const next = { ArrowLeft: (here + tabs.ids.length - 1) % tabs.ids.length,
      ArrowRight: (here + 1) % tabs.ids.length, Home: 0, End: tabs.ids.length - 1 }[event.key]
    const action = { Delete: 'close', n: 'new', r: 'reopen' }[event.key]
    if (next !== undefined) act('select', tabs.ids[next], true)
    else if (action && can(action)) act(action, undefined, true)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const reopen = recent ? '閉じたタブを開き直す：' + describe(list, statuses, recent.id).title : '閉じたタブはありません'
  return <div className="tst-bar" onClick={event => event.stopPropagation()}>
    <style>{css}</style>
    <div ref={selector} className="tst-tabs" role="tablist" aria-label="ワークスペースの会話" onKeyDown={onKeyDown}>
      {tabs.ids.map(id => {
        const data = describe(list, statuses, id)
        const selected = active === id
        const children = data.childCount ? '子の実行中 ' + data.childCount : ''
        const label = [data.title, data.activity, children, data.unread].filter(Boolean).join('・')
        return <div key={id} role="presentation" className="tst-item" data-active={selected}>
          <button type="button" role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1}
            aria-label={label} title={label} onClick={() => act('select', id)}>
            {data.unread && <span className="tst-dot" data-error={data.unread === '未読のエラー'}/>}
            <span className="tst-title" dir="auto">{data.title}</span>
            {data.activity && <span className="tst-activity" data-wait={data.waiting}>{data.activity}</span>}
            {children && <span className="tst-activity">{children}</span>}
          </button>
          <button type="button" className="tst-close" disabled={tabs.ids.length < 2}
            aria-label={data.title + ' のタブを閉じる'} title="タブだけ閉じる（タブにフォーカス中は Delete）"
            onClick={() => act('close', id)}>×</button>
        </div>
      })}
    </div>
    {canCreate && <button type="button" className="tst-action" title="新しい会話（タブにフォーカス中は N、空の会話があれば再表示）"
      aria-label="新しい会話タブ" onClick={() => act('new')}>＋</button>}
    <button type="button" className="tst-action" disabled={!recent} title={reopen + '（タブにフォーカス中は R）'}
      aria-label={reopen} onClick={() => act('reopen')}>↶</button>
    {notice && <span role="alert">{notice}</span>}
  </div>
}

function mount(ctx) {
  const host = {
    book: new Map(), workspace: ctx.uiWorkspace,
    read: () => current(ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot()),
  }
  // This root HOC also wraps embedded conversations. Leave their children
  // entirely alone. The main composer always occupies the same React slot.
  function Frame({ children, useSessions, useWorkspaces, useWorkspaceAccess, useSessionStatus }) {
    const [main, setMain] = useState(false)
    const marker = useRef()
    useLayoutEffect(() => {
      setMain(marker.current.closest('[data-conversation-variant]')?.dataset.conversationVariant === 'main')
    }, [])
    const list = useSessions(state => state)
    const spaces = useWorkspaces(state => state)
    const statuses = useSessionStatus(state => state)
    const view = main && current(list, spaces)
    return <>
      <span hidden ref={marker}/>
      {view && <Strip key={view.workspaceId} {...{ host, list, view, statuses, useWorkspaceAccess }}/>}
      {children}
    </>
  }
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame', id: namespace, order: -20,
  }, Frame))

  for (const [action, label, code] of [
    ['new', '新しい会話タブ', 'KeyN'],
    ['close', '会話タブだけ閉じる', 'KeyD'],
    ['reopen', '閉じた会話タブを開き直す', 'KeyR'],
  ]) {
    const binding = { code, modifiers: ['primary', 'alt', 'shift'] }
    const command = {
      id: 'tobkiri.tabs.' + action, label: () => label, aliases: ['tabs ' + action],
      defaults: { 'desktop:macos': binding, 'desktop:windows': binding, 'desktop:linux': binding,
        'web:macos': binding, 'web:windows': binding },
      regions: ['page', 'editable'], modals: [],
      resolve(context) {
        if (context.modal !== null || context.region === 'terminal' || context.source === 'iframe'
          || ctx.layout.panelInfo.getSnapshot().activePanelId !== null) return { status: 'pass' }
        return host.command?.(action) ?? { status: 'pass' }
      },
    }
    ctx.effect(() => {
      try { return ctx.shortcuts.register(command) }
      catch (error) {
        // Another extension may already own one of these defaults. Keep the
        // command available for manual assignment without taking its keys.
        if (!/^(Conflicting shortcut defaults|Reserved shortcut default|Unsupported Web shortcut):/.test(error.message)) throw error
        return ctx.shortcuts.register({ ...command, defaults: {} })
      }
    })
  }
}

export const inject = []
export function apply(ctx) {
  ctx.inject(['slots', 'sessions', 'workspaces', 'uiWorkspace', 'uiSession', 'uiSession.sessionStatus', 'layout', 'shortcuts'], mount)
}
