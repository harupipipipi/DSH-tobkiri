const kind = 'tobkiri-ui-compare';
const labels = { list: '時間軸リスト', cards: '予定カード', compact: '小型カード' };

function choice(value, options) {
  if (!options.includes(value)) throw new Error('Unknown choice');
  return value;
}

function designName(value) {
  const layout = value.layout === 'list' ? '一覧' : 'カード';
  const spacing = value.density === 'normal' ? '標準' : '小型';
  const titles = value.titles === 'single' ? '1行' : '折返し';
  return 'JSON：' + [layout, spacing, titles].join('・');
}

// Do not accept names, style strings, URLs, scripts or executable template fields.
function design(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== 3) throw new Error('Invalid design');
  return {
    layout: choice(input.layout, ['list', 'cards']),
    density: choice(input.density, ['normal', 'compact']),
    titles: choice(input.titles, ['single', 'wrap']),
  };
}

function recipe({ titles, width, theme }, sources) {
  return {
    revision, fixture: 'agenda-v1', titles: choice(titles, ['normal', 'long']),
    width: choice(width, [320, 440]), height: 330, theme: choice(theme, ['light', 'dark']),
    sources: sources.map(s => typeof s === 'string' ? choice(s, Object.keys(presets)) : design(s)),
  };
}

// A result is never input. Require the exact canonical and versioned recipe,
// including both source identities and nothing from the measured evidence.
function decode(text) {
  if (text.length > 1024) throw new Error('Oversized recipe');
  const value = JSON.parse(text);
  if (!Array.isArray(value?.sources) || value.sources.length !== 2) throw new Error('Invalid pair');
  const checked = recipe(value, value.sources);
  if (JSON.stringify(checked) !== text) throw new Error('Different revision or conditions');
  return checked;
}

function button(label, click) {
  const node = element('button', '', label);
  node.type = 'button';
  node.onclick = click;
  return node;
}

function field(parent, name, entries, initial) {
  const label = element('label', 'field', name);
  const select = element('select', '');
  select.setAttribute('aria-label', name);
  for (const [key, title] of entries) select.append(new Option(title, key));
  select.value = initial;
  label.append(select);
  parent.append(label);
  return select;
}

function sourceField(parent, id, initial, redraw) {
  const group = element('div', 'source-field');
  const select = field(group, '案 ' + id, [['', '未選択'], ...Object.entries(labels)], initial);
  const custom = new Option('JSON 定義', 'json');
  const picker = element('input', '');
  picker.type = 'file';
  picker.accept = '.json,application/json';
  picker.hidden = true;
  const error = element('p', 'warning');
  error.setAttribute('role', 'alert');
  const open = button('JSON を選択', () => picker.click());
  open.setAttribute('aria-label', '案 ' + id + ' の JSON を選択');
  group.append(open, picker, error);
  parent.append(group);

  let serial = 0, local;
  function use(value) {
    ++serial;
    error.textContent = '';
    custom.remove();
    local = null;
    if (value && typeof value === 'object') {
      local = value;
      custom.text = designName(value);
      select.append(custom);
      select.value = 'json';
    } else {
      select.value = value || '';
    }
  }
  select.onchange = () => { ++serial; error.textContent = ''; redraw(); };
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = '';
    use(null);
    const token = serial;
    redraw();
    try {
      if (!/\.json$/i.test(file.name) || file.size > 1024) throw new Error('Invalid file');
      const value = design(JSON.parse(await file.text()));
      if (token !== serial) return;
      use(value);
    } catch {
      if (token !== serial) return;
      error.textContent = '案 ' + id + ' を読み込めません。1 KiB 以内の定義を選んでください。';
    }
    redraw();
  };
  return {
    use,
    read: () => select.value === 'json' ? local : select.value || null,
    dispose: () => { ++serial; },
  };
}

function install(root) {
  const main = element('main', '');
  const controls = element('div', 'controls');
  const sources = element('div', 'sources');
  const input = field(controls, '予定データ', [
    ['normal', '標準'], ['long', '長い予定名'], ['', '未選択'],
  ], 'normal');
  const width = field(controls, '画面幅', [['320', '320 px'], ['440', '440 px']], '320');
  const theme = field(controls, 'テーマ', [['light', 'ライト'], ['dark', 'ダーク']], 'light');
  for (const select of [input, width, theme]) select.onchange = redraw;
  const slots = [sourceField(sources, 'A', 'list', redraw), sourceField(sources, 'B', 'cards', redraw)];
  const pair = element('div', '');
  pair.id = 'pair';
  const summary = element('p', 'summary');
  summary.setAttribute('role', 'status');
  const evidence = element('pre', '');
  evidence.tabIndex = 0;
  const proof = element('details', '');
  proof.append(element('summary', '', '今回の計測根拠'),
    element('p', '', '初期表示は行全体が枠内に収まる件数。省略は内容が予定名の枠を超えた件数。縦の超過は内容の高さと枠の差（CSS px）。差の符号は A − B です。'),
    evidence);
  const code = element('textarea', '');
  code.readOnly = true;
  code.setAttribute('aria-label', '固定した再現コード');
  code.onfocus = () => code.select();
  const paste = element('textarea', '');
  paste.setAttribute('aria-label', '保存した再現コード');
  paste.placeholder = '保存した再現コードを貼り付け';
  paste.spellcheck = false;
  paste.maxLength = 1024;
  const alert = element('p', 'warning');
  alert.setAttribute('role', 'alert');
  const replay = element('details', '');
  replay.append(element('summary', '', '固定した条件と再表示'),
    element('p', '', 'このコードをコピーして保管してください。同じ版に貼り付けると、結果を読み込まずに再計測します。'),
    code, paste, button('コードから再表示', () => {
      try {
        const state = decode(paste.value.trim());
        input.value = state.titles;
        width.value = String(state.width);
        theme.value = state.theme;
        slots.forEach((slot, i) => slot.use(state.sources[i]));
      } catch {
        slots.forEach(slot => slot.use(null));
        redraw();
        alert.textContent = '版または条件が一致しません。元の版と再現コードを確認してください。';
        return;
      }
      redraw();
    }), alert);
  const help = element('details', '');
  help.append(element('summary', '', '手元の案を比較するには'),
    element('p', '', '案ごとに次の3項目だけを書いた JSON を選びます。1 KiB 以内。ファイルは送信されません。'),
    element('pre', '', '{"layout":"list","density":"compact","titles":"wrap"}'),
    element('p', '', 'layout: list / cards、density: normal / compact、titles: single / wrap'));
  main.append(element('h1', '', '予定表の UI 比較'),
    element('p', '', '固定データ ‧ agenda-v1 ‧ ' + revision.slice(0, 10)),
    element('p', '', '架空の予定 5 件を同じ幅で描きます。高さは 330 px。採用・公開はしません。'),
    controls, sources, help, button('再描画して計測', redraw), summary, pair, proof, replay);
  root.replaceChildren(element('style', '', css), main);
  redraw();

  function redraw() {
    alert.textContent = '';
    pair.replaceChildren();
    pair.dataset.width = width.value;
    pair.dataset.theme = theme.value;
    const items = input.value ? fixture(input.value) : [];
    const settings = { titles: input.value, width: Number(width.value), theme: theme.value };
    const choices = slots.map(slot => slot.read());
    const results = choices.map((source, index) => {
      const layout = typeof source === 'string' ? presets[source] : source;
      const name = !layout ? '未選択' : typeof source === 'string' ? labels[source] : designName(layout);
      const reason = !items.length ? 'fixture-unavailable' : !layout ? 'source-unavailable' : null;
      const result = candidate(pair, index ? 'B' : 'A', name, items, settings.width, layout, reason);
      return { ...result, definition: layout };
    });
    const [a, b] = results;
    const same = a.definition && JSON.stringify(a.definition) === JSON.stringify(b.definition);
    const mismatch = a.metrics && b.metrics && a.metrics.contentWidth !== b.metrics.contentWidth;
    const delta = same || mismatch ? null : difference(a, b);
    summary.textContent = !items.length ? '予定データが未取得です。共通の入力を選んでください。'
      : same ? '同じ案です。異なる案を選んでください。'
      : mismatch ? '表示領域の幅が異なるため差は未取得です。' : describe(delta);
    const pinned = items.length && choices.every(Boolean) && !same ? recipe(settings, choices) : null;
    code.value = pinned ? JSON.stringify(pinned) : '';
    code.placeholder = '両案と予定データを選ぶと再現コードが表示されます。';
    evidence.textContent = JSON.stringify({
      conditions: pinned, items: items.length ? items : null, initialScroll: 0, live: false,
      candidates: results, deltaAMinusB: delta,
    }, null, 2);
  }
  return () => { slots.forEach(slot => slot.dispose()); root.replaceChildren(); };
}

window.__ModuleLoader__.load({
  id: 'dsh-tobkiri-ui-compare',
  factory(require) {
    const React = require('react');
    function Tab({ useTabInfo }) {
      const { tab } = useTabInfo();
      const host = React.useRef(null);
      React.useLayoutEffect(() => {
        const node = host.current;
        return install(node.shadowRoot || node.attachShadow({ mode: 'open' }));
      }, [tab.id]);
      return React.createElement('div', { ref: host, 'data-ui-compare': '' });
    }
    return {
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: kind, kind, keepMounted: true, title: () => 'UI 比較',
          guide: [{ id: 'agenda', order: 74, title: () => 'UI 案を比較',
            description: () => '同じ予定データで 2 案を計測' }],
        }), 'Register agenda comparison');
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: kind,
        }, Tab)), 'Render agenda comparison');
      },
    };
  },
});
