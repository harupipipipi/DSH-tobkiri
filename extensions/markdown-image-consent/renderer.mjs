// Called inside the pinned DSH client module, using its React instance and
// existing Markdown URL checks. This code runs before React creates an img.
export function consentRenderer(React, policy, markdownURL, originalImage, originalAnchor) {
  const { createElement: h, useLayoutEffect, useRef, useState } = React
  const card = {
    display: 'inline-flex', flexDirection: 'column', gap: 6, boxSizing: 'border-box',
    margin: '4px 0', padding: '10px 12px', maxWidth: '100%', width: 'min(100%, 32rem)',
    border: '1px solid var(--dsw-alias-border-l3, #8886)', borderRadius: 'var(--dsw-radius-md, 10px)',
    background: 'var(--dsw-alias-settings-card-fill, #8881)', verticalAlign: 'middle',
    fontSize: '0.9em', lineHeight: 1.5, whiteSpace: 'normal', overflowWrap: 'anywhere',
  }
  const row = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }
  const action = {
    font: 'inherit', color: 'inherit', padding: '5px 10px', borderRadius: 8,
    background: 'transparent', border: '1px solid var(--dsw-alias-border-l3, #8888)', cursor: 'pointer',
  }
  const primary = { ...action, color: 'white', background: '#2354b6', borderColor: '#2354b6' }
  const states = {
    held: '未読込', pending: '読込中', loaded: 'この画像を表示中',
    failed: '読込失敗 · 通信、形式またはサイズを確認してください',
    blocked: '読込不可 · 許可されていない宛先です',
  }

  function Choice({ source, alt }) {
    const { origin, href } = policy.destination(source, location.origin)
    const [mode, setMode] = useState(href ? 'held' : 'blocked')
    const [detail, setDetail] = useState(false)
    const [copyStatus, setCopyStatus] = useState('')
    const current = useRef(null)

    function dispose() {
      const job = current.current
      current.current = null
      if (job) {
        clearTimeout(job.timer)
        job.controller.abort()
        if (job.url) URL.revokeObjectURL(job.url)
      }
    }
    function reset() {
      dispose()
      setMode(href ? 'held' : 'blocked')
      setDetail(false)
      setCopyStatus('')
    }
    useLayoutEffect(() => () => dispose(), [])
    useLayoutEffect(() => {
      if (mode !== 'pending' && mode !== 'loaded') return
      const hide = () => { if (document.hidden) reset() }
      window.addEventListener('pagehide', reset)
      document.addEventListener('visibilitychange', hide)
      return () => {
        window.removeEventListener('pagehide', reset)
        document.removeEventListener('visibilitychange', hide)
      }
    }, [mode])

    function fail(job) {
      if (current.current !== job) return
      dispose()
      setMode('failed')
    }
    async function load(event) {
      if (!event.isTrusted || !event.currentTarget.isConnected || document.hidden ||
          !href || current.current || !['held', 'failed'].includes(mode)) return
      const job = { controller: new AbortController() }
      current.current = job
      job.timer = setTimeout(() => fail(job), 10000)
      setMode('pending')
      try {
        const blob = await policy.request(href, job.controller.signal, location.origin, window.fetch.bind(window))
        if (current.current !== job) return
        job.url = URL.createObjectURL(blob)
        clearTimeout(job.timer)
        setMode('loaded')
      } catch { fail(job) }
    }
    async function copy(event) {
      if (!event.isTrusted || !href) return
      try {
        await navigator.clipboard.writeText(href)
        setCopyStatus('コピーしました')
      } catch { setCopyStatus('URLを選択してコピーしてください') }
    }

    const job = current.current
    const active = mode === 'pending' || mode === 'loaded'
    return h('span', { role: 'group', 'aria-label': '外部画像', style: card, 'data-tobkiri-image': mode },
      h('span', { style: row },
        h('strong', null, '外部画像'),
        h('bdi', { dir: 'ltr', style: { fontFamily: 'monospace' } }, origin || '不明な宛先')),
      alt && h('bdi', { dir: 'auto' }, alt),
      h('span', { role: 'status' }, states[mode]),
      mode === 'loaded' && job?.url && h('img', {
        src: job.url, alt, onError: () => fail(job), referrerPolicy: 'no-referrer',
        style: { maxWidth: '100%', maxHeight: 360, objectFit: 'contain' },
      }),
      href && !active && h('small', null, '読込先にIPアドレス等が伝わります。許可はこの画像を表示している間だけです。'),
      href && h('span', { style: row },
        h('button', { type: 'button', style: active ? action : primary, onClick: active ? reset : load },
          active ? (mode === 'pending' ? '中止' : '非表示に戻す') : (mode === 'failed' ? '再試行' : 'この画像を読み込む')),
        h('button', { type: 'button', style: action, 'aria-expanded': detail, onClick: () => setDetail(!detail) },
          detail ? 'URLを隠す' : 'URLを確認')),
      detail && h('bdi', { dir: 'ltr', style: { fontFamily: 'monospace', userSelect: 'text' } }, href),
      detail && h('span', { style: row },
        h('button', { type: 'button', style: action, onClick: copy }, 'URLをコピー'),
        h('span', { role: 'status' }, copyStatus)))
  }

  function renderImage(url, alt, key, context) {
    const source = markdownURL(url)
    // Local images continue through DSH's file resolver, without widening it.
    if (source === undefined) return originalImage(url, alt, key, context)
    return h(Choice, { source, alt, key: key + ':' + source })
  }

  function renderAnchor(url, children, key, glyph, streaming) {
    // [![alt](image)](link): make the original link and the load control
    // siblings. A nested button would activate the parent link (including #63).
    const images = []
    function separate(child) {
      if (Array.isArray(child)) return child.map(separate)
      if (!React.isValidElement(child)) return child
      if (child.type === Choice) {
        images.push(React.cloneElement(child, { key: images.length + ':' + child.key }))
        return child.props.alt || '画像リンク'
      }
      if (child.props.children === undefined) return child
      const before = images.length
      const inner = separate(child.props.children)
      return images.length === before ? child : React.cloneElement(child, null, inner)
    }
    const text = separate(children)
    if (!images.length) return originalAnchor(url, children, key, glyph, streaming)
    return h(React.Fragment, { key }, originalAnchor(url, text, key, true, streaming), images)
  }

  return { renderAnchor, renderImage }
}
