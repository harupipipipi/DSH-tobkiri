export const sample = {
  format: 'tobkiri.flow/1',
  id: 'headline',
  title: '見出しの長さ',
  implements: 'measure-title',
  nodes: [
    { id: 'lead', kind: 'text', value: '  Chapter  ' },
    { id: 'suffix', kind: 'text', value: 'Summer' },
    { id: 'clean', kind: 'trim', role: 'normalize', allow: ['before', 'after', 'replace', 'remove'] },
    { id: 'combine', kind: 'join', separator: 'space' },
    { id: 'measure', kind: 'length' },
    { id: 'adjust', kind: 'increment', role: 'padding', allow: ['replace', 'remove'] },
    { id: 'display', kind: 'showNumber' },
  ],
  edges: [
    { from: 'lead', to: 'clean' }, { from: 'clean', to: 'combine' }, { from: 'suffix', to: 'combine' },
    { from: 'combine', to: 'measure' }, { from: 'measure', to: 'adjust' }, { from: 'adjust', to: 'display' },
  ],
  changes: { for: 'measure-title', actions: [] },
}
