// DSH Web entry. Keep a separate dock: the official microphone owns the
// single activity slot, including its existing automatic-insertion behavior.
window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-voice-review',
  factory(require) {
    const { createElement: h, useState, useRef, useLayoutEffect } = require('react')
    const slot = 'conversation.input.dock'
    const providerId = 'sensevoice-local'
    const closed = { phase: 'closed' }
    const localOnly = 'この端末のDSHで、準備済みのSenseVoiceを明示的に選んでください。自動・クラウドは使えません。'
    let owner

    function local(remote) {
      return window.isSecureContext === true && window.top === window &&
        ['127.0.0.1', '[::1]', 'localhost'].includes(window.location.hostname) &&
        remote.$host?.isLoopback === true
    }

    async function policy(remote) {
      if (!local(remote)) return
      const response = await remote.speech.catalog()
      const catalog = response?.ok && response.value
      const choice = catalog?.selection
      if (choice?.mode !== 'explicit' || choice.providerId !== providerId) return
      const provider = catalog.providers.find(p => p.id === providerId)
      if (provider?.location !== 'host-local' || typeof choice.language !== 'string' ||
          !['ready', 'standby'].includes(provider.preparation?.phase) ||
          !provider.languages.includes(choice.language)) return
      const seconds = Math.floor(Math.min(60, catalog.maxDurationSeconds, (catalog.maxAudioBytes - 44) / 32000))
      if (Number.isSafeInteger(seconds) && seconds > 0) return { language: choice.language, seconds }
    }

    // The speech Remote accepts only mono PCM16 WAV, 16 kHz. Decode locally;
    // do not retain the stream, create an object URL or play the recording.
    async function encode(blob, seconds) {
      if (!blob.size) throw Error()
      const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await blob.arrayBuffer())
      if (audio.sampleRate !== 16000 || !audio.length || audio.length > seconds * 16000) throw Error()
      const mono = audio.getChannelData(0)
      const bytes = new Uint8Array(44 + mono.length * 2)
      const view = new DataView(bytes.buffer)
      const word = (offset, value) => view.setUint16(offset, value, true)
      const size = (offset, value) => view.setUint32(offset, value, true)
      const tag = (offset, text) => bytes.set(new TextEncoder().encode(text), offset)
      tag(0, 'RIFF'); size(4, bytes.length - 8); tag(8, 'WAVEfmt '); size(16, 16)
      word(20, 1); word(22, 1); size(24, 16000); size(28, 32000); word(32, 2); word(34, 16)
      tag(36, 'data'); size(40, bytes.length - 44)
      for (let i = 0; i < mono.length; i++) {
        view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(mono[i] * 32768))), true)
      }
      let value = ''
      for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192))
      return btoa(value)
    }

    function release(run) {
      if (!run) return
      if (run === owner) owner = undefined
      clearTimeout(run.timer)
      clearInterval(run.clock)
      run.abort.abort()
      run.stream?.getTracks().forEach(track => track.stop())
      if (run.recorder) {
        run.recorder.onstop = run.recorder.ondataavailable = run.recorder.onerror = null
        // Tracks are already off. A failed recorder must not block cleanup.
        try { if (run.recorder.state === 'recording') run.recorder.stop() } catch {}
      }
      run.chunks.length = 0
    }

    // Clipboard offsets expand references; a TokenSpan counts one unit per
    // chip. Unmapped atomic quotes may make the end too large: insertText
    // then fails closed. Never flatten the document via setDraft.
    function editSpan(mode, target, input) {
      if (mode === 'append') {
        const end = input.occurrences.reduce((n, ref) => n - ref.length + 1, input.draft.length)
        return { start: end, end, draftRev: target.draftRev }
      }
      if (mode === 'replace') return target.end > target.start ? target : undefined
      return { ...target, end: target.start }
    }

    const border = '1px solid color-mix(in srgb, currentColor 24%, transparent)'
    const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }
    const field = { font: 'inherit', border, borderRadius: 8, padding: '7px 10px',
      color: 'inherit', background: 'transparent', minHeight: 36 }
    function button(label, onClick, disabled = false) {
      return h('button', { type: 'button', disabled, onClick, onMouseDown: e => e.preventDefault(),
        style: { ...field, opacity: disabled ? 0.55 : 1, cursor: disabled ? 'default' : 'pointer' } }, label)
    }

    function Review({ input, inputActions, voice }) {
      const [ui, render] = useState(closed)
      const live = useRef(false), current = useRef(), state = useRef(closed)
      const change = next => { state.current = next; render(next) }
      const active = run => live.current && current.current === run && !run.abort.signal.aborted
      const discard = () => {
        const run = current.current
        current.current = undefined
        release(run)
        change(closed)
      }
      const fail = (run, message) => {
        if (!active(run)) return
        discard()
        change({ phase: 'setup', message })
      }
      const alarm = (run, seconds) => {
        clearTimeout(run.timer)
        run.timer = setTimeout(() => fail(run, '時間切れです。短く区切って録音し直してください。'), seconds * 1000)
      }

      useLayoutEffect(() => {
        live.current = true
        // The same Session id can be retained again with a new editor.
        if (state.current !== closed) change(closed)
        const hidden = () => { if (document.hidden && current.current) discard() }
        const blur = () => { if (state.current.phase === 'recording') discard() }
        const escape = event => {
          if (event.key === 'Escape' && state.current.phase !== 'closed') { event.preventDefault(); discard() }
        }
        document.addEventListener('visibilitychange', hidden)
        document.addEventListener('keydown', escape)
        window.addEventListener('blur', blur)
        window.addEventListener('pagehide', discard)
        return () => {
          live.current = false
          document.removeEventListener('visibilitychange', hidden)
          document.removeEventListener('keydown', escape)
          window.removeEventListener('blur', blur)
          window.removeEventListener('pagehide', discard)
          const run = current.current
          current.current = undefined
          release(run)
        }
      }, [inputActions])

      async function recognize(run) {
        if (!active(run)) return
        if (state.current.phase !== 'transcribing') return fail(run, 'マイクが切断されました。')
        try {
          const audioBase64 = await encode(new Blob(run.chunks, { type: run.recorder.mimeType }), run.limit.seconds)
          run.chunks.length = 0
          if (!active(run)) return
          const next = await voice.policy()
          if (!active(run)) return
          if (!next || next.language !== run.limit.language || next.seconds < run.limit.seconds || !voice.local()) {
            return fail(run, localOnly)
          }
          const response = await voice.transcribe({ providerId, language: next.language, audioBase64 }, run.abort.signal)
          if (!active(run)) return
          const text = response?.ok && response.value?.text
          if (typeof text !== 'string' || !text.trim()) return fail(run, '認識できませんでした。言語とマイクを確認してください。')
          current.current = undefined
          release(run)
          change({ phase: 'review', text, target: run.target })
        } catch { fail(run, '端末内で認識できませんでした。接続と録音時間を確認してください。') }
      }

      async function start() {
        if (!live.current || state.current !== ui || !ui.confirmed || !supported || document.hidden) return
        if (owner) return change({ phase: 'setup', message: '先に別の録音を終了してください。' })
        const run = { abort: new AbortController(), chunks: [], bytes: 0, target: inputActions.captureInsertion() }
        current.current = owner = run
        change({ phase: 'checking' })
        alarm(run, 30)
        try {
          run.limit = await voice.policy()
          if (!active(run)) return
          if (!run.limit || !voice.local()) return fail(run, localOnly)
          change({ phase: 'permission' })
          const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false })
          if (!active(run)) { stream.getTracks().forEach(track => track.stop()); return }
          run.stream = stream
          const track = stream.getAudioTracks()[0]
          if (document.hidden || !track || track.readyState !== 'live') return fail(run, 'マイクが使えません。')
          const interrupted = () => fail(run, '録音が中断されました。マイクを確認してください。')
          track.addEventListener('ended', interrupted, { signal: run.abort.signal })
          const recorder = run.recorder = new MediaRecorder(stream)
          recorder.onerror = interrupted
          recorder.ondataavailable = event => {
            if (!active(run)) return
            run.bytes += event.data.size
            if (run.bytes > 8 * 1024 * 1024) return fail(run, '録音が大きすぎます。短く区切ってください。')
            if (event.data.size) run.chunks.push(event.data)
          }
          recorder.onstop = () => { void recognize(run) }
          recorder.start(1000)
          const started = Date.now()
          const tick = () => {
            if (active(run)) change({ phase: 'recording', device: track.label, limit: run.limit,
              elapsed: Math.floor((Date.now() - started) / 1000) })
          }
          tick()
          run.clock = setInterval(tick, 1000)
          alarm(run, run.limit.seconds)
        } catch (error) {
          fail(run, error?.name === 'NotAllowedError' ? 'マイクが許可されていません。端末の権限を確認してください。'
            : '開始できませんでした。DSHの接続とマイクを確認してください。')
        }
      }

      function stop() {
        const run = current.current
        if (!run || !active(run) || state.current.phase !== 'recording') return
        clearInterval(run.clock)
        alarm(run, 90)
        change({ phase: 'transcribing' })
        try {
          run.recorder.stop()
          run.stream.getTracks().forEach(track => track.stop())
        } catch { fail(run, '録音を停止できませんでした。') }
      }

      const stale = ui.conflict || ui.target?.draftRev !== input.draftRev
      const invalid = !ui.text?.trim() || ui.text.includes('\ufffc')
      function apply(mode) {
        if (!live.current || state.current !== ui || ui.phase !== 'review' || invalid || stale) return
        const now = inputActions.captureInsertion(), target = ui.target
        if (now.start !== target.start || now.end !== target.end || now.draftRev !== target.draftRev) {
          return change({ ...ui, conflict: true })
        }
        const span = editSpan(mode, target, input)
        if (!span) return
        if (inputActions.insertText(ui.text, span)) change(closed)
        else change({ ...ui, conflict: true })
      }

      if (ui.phase === 'closed') {
        return h('div', { style: { ...row, marginInline: 16 } }, button('確認つき音声入力', () => change({ phase: 'setup' })))
      }
      const supported = voice.local() && !!navigator.mediaDevices?.getUserMedia &&
        typeof MediaRecorder === 'function' && typeof OfflineAudioContext === 'function'
      const stopEvents = e => e.stopPropagation()
      const child = ui.phase === 'setup' ? h('div', null,
        h('div', null, '既定のマイクを使います。停止後、この端末のDSHでSenseVoiceが認識します。音声は保存しません。確認後の文章だけを下書きに反映します。'),
        h('div', null, '言語はDSHの音声設定に従います。最大60秒。制限時間を過ぎると破棄します。'),
        !supported ? h('div', { role: 'alert' }, 'ローカルDSHと対応ブラウザーが必要です。録音は無効です。')
          : h('label', { style: row }, h('input', { type: 'checkbox', checked: !!ui.confirmed,
            onChange: e => change({ ...ui, confirmed: e.target.checked }) }), 'この端末のDSHに直接接続中です（転送・中継なし）'),
        button('録音開始', start, !supported || !ui.confirmed))
        : ui.phase === 'review' ? h('div', null,
          h('label', null, '認識結果を編集（未反映）',
            h('textarea', { value: ui.text, rows: 3, autoComplete: 'off', spellCheck: false,
              style: { ...field, display: 'block', width: '100%', boxSizing: 'border-box', resize: 'vertical' },
              onChange: e => change({ ...ui, text: e.target.value }), onPaste: stopEvents,
              onKeyDown: e => { if (e.key !== 'Escape') stopEvents(e) },
              onDrop: e => { e.stopPropagation(); e.preventDefault() } })),
          h('div', { role: 'status' }, stale
            ? '下書きや位置を確認してください。必要なら末尾にカーソルを移し、位置を取り直して挿入してください。'
            : '対象：' + (ui.target.start === ui.target.end ? '位置 ' + ui.target.start
              : '選択範囲 ' + ui.target.start + ' から ' + ui.target.end + ' まで')),
          h('div', { style: row },
            button('位置を取り直す', () => change({ ...ui, target: inputActions.captureInsertion(), conflict: false })),
            button(ui.target.start === ui.target.end ? 'カーソル位置に挿入' : '選択範囲の前に挿入',
              () => apply('insert'), invalid || stale),
            button('末尾に追加', () => apply('append'), invalid || stale),
            button('選択範囲を置換', () => apply('replace'), invalid || stale || ui.target.start === ui.target.end)))
          : h('div', { style: row },
            h('span', { role: 'status' }, ui.phase === 'recording'
              ? '● 録音中 ' + ui.elapsed + ' / ' + ui.limit.seconds + '秒 · ' + (ui.device || '既定のマイク') + ' · ' + ui.limit.language
              : ui.phase === 'permission' ? 'マイクの許可を待っています'
                : ui.phase === 'checking' ? '端末内の認識設定を確認中' : 'SenseVoiceで認識中'),
            ui.phase === 'recording' && button('停止して認識', stop))
      return h('section', { lang: 'ja', 'aria-label': '確認つき音声入力',
        style: { display: 'grid', flex: 'none', gap: 8, padding: 10, marginInline: 16, border, borderRadius: 12, lineHeight: 1.5,
          fontSize: 14, maxHeight: '40dvh', overflowY: 'auto', overflowWrap: 'anywhere' } },
      child, ui.message && h('div', { role: 'alert' }, ui.message), h('div', { style: row }, button('取り消して破棄', discard)))
    }

    function apply(ctx) {
      ctx.inject(['remote', 'remote.speech', 'slots'], scope => {
        const voice = {
          local: () => local(scope.remote),
          policy: () => policy(scope.remote),
          transcribe: (request, signal) => scope.remote.speech.transcribe(request, signal),
        }
        function Dock({ sessionId, session, input, inputActions, useSessions, usePanelInfo }) {
          const main = useSessions(s => (s.byId[sessionId]?.retainedBy.mainView ?? 0) > 0)
          const visible = usePanelInfo(p => p.activePanelId === null)
          if (!main || !visible || session.sessionId !== sessionId || session.removed ||
              session.subagent || input.phase !== 'plain') return null
          return h(Review, { key: sessionId, input, inputActions, voice })
        }
        scope.effect(() => scope.slots.inject(slot, () => scope.slots.register({
          name: slot, id: 'tobkiri-voice-review', order: 270,
        }, Dock)), 'voice-review: composer')
      })
    }
    return { inject: [], apply }
  },
})
