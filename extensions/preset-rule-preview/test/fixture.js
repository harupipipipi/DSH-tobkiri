// Synthetic, closed Peer. A real DSH service or a provider is never connected.
export function fixture() {
  const ok = value => ({ ok: true, value })
  const ns = 'tobkiri-preset-rule-preview'
  const f = {
    revision: 0, journal: '', writable: true, coding: true, writes: [], calls: [],
    presets: [{ id: 'standard', isDefault: true }, { id: 'chat', isDefault: false }, { id: 'minimal' }],
    declaration: '- name: demo\n  disabled: !!js dummy()',
    rows: [{ enabled: true, moduleName: '@deepseek-ai/dsh-tool-web' },
      { enabled: false, moduleName: '@deepseek-ai/dsh-tool-disabled' },
      { enabled: 'conditional', moduleName: '@deepseek-ai/dsh-tool-conditional' },
      { enabled: true, moduleName: '/private/module' }],
  }
  const view = () => ({ ns, revision: f.revision, value: { journal: f.journal } })
  const calls = {
    settings: {
      describe: () => ok({ writable: f.writable, namespaces: [view(),
        { ns: 'agent-default-model', value: { provider: 'fixture', model: 'demo-model' } },
        { ns: 'ui-settings', value: { enabled: f.coding } },
      ] }),
      update(name, patch, revision) {
        if (name !== ns || Object.keys(patch).join() !== 'journal' || !f.writable ||
            revision !== f.revision || f.reject) return { ok: false }
        f.writes.push({ name, patch, revision })
        f.journal = patch.journal
        f.revision++
        return ok(view())
      },
    },
    agentPresets: {
      list: () => ok({ presets: f.presets }),
      read: id => f.unreadable ? { ok: false } : ok({ agentPreset: id, content: f.declaration }),
    },
    pluginInventory: {
      list: () => ok({ agentPresets: f.presets?.filter(Boolean).map(p => ({ id: p.id, rows: f.rows })) }),
    },
  }
  function guard(object, prefix) {
    return new Proxy(object, {
      get(target, key) {
        if (!Object.hasOwn(target, key)) {
          f.calls.push(['forbidden', prefix + String(key)])
          throw new Error('unexpected endpoint')
        }
        const item = target[key]
        if (typeof item !== 'function') return guard(item, key + '/')
        return async (...args) => { f.calls.push([prefix + key, ...args]); return item(...args) }
      },
    })
  }
  f.remote = guard(calls, '')
  return f
}
