// Installed ONLY in the disposable test profile. Construct real presentation
// objects using DSH's web module against an in-memory, disconnected event stub.
// There is no Host approval request, tool, or real decision destination.
window.__ModuleLoader__.load({
  id: 'dsh-review-fixture',
  factory(require) {
    const approval = require('@deepseek-ai/dsh-client-ui-approval/client')
    function apply(ctx) {
      let present
      let decisions = 0
      let withdrawn = 0
      const events = new Map()
      approval.apply({
        uiSession: ctx.uiSession,
        effect() {},
        inject() {},
        slots: { registerFactory() {}, inject() {} },
        sessions: { scopeOf: owner => owner.id },
        remote: { $on(name, fn) { if (name === 'approval/request') present = fn } },
      })

      const stop = id => events.get(id)?.abort()
      function show(id, tool, message) {
        stop(id)
        const controller = new AbortController()
        events.set(id, controller)
        present.call({ id: 'sample-' + id }, {
          toolName: tool, callId: 'synthetic-' + id, reason: 'Original synthetic reason',
          displayReason: { en: 'Sample', ja: message }, signal: controller.signal,
        }, () => { decisions++ }).then(() => { decisions++ }, () => { withdrawn++ })
      }
      window.testReview = {
        start() {
          show('a', 'Sample A', '架空の原稿を整理')
          show('b', 'Sample B', '架空の表を確認')
          show('other', 'Other workspace', '別の範囲')
        },
        replace() { show('a', 'Sample A', '差し替え後の原稿を整理') },
        expire() { stop('a') },
        read() { return { decisions, withdrawn } },
      }
    }
    return { inject: ['uiSession'], apply }
  },
})
