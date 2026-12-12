'use strict';

// Shared by the standalone document and the DSH tab. Only the built-in fixture is rendered.
const agenda = [
  ['09:30', '相談', '朝の打ち合わせ', 'スタジオ', '今日の作業分担と優先順位を確認'],
  ['10:15', '制作', '新しいアイコンの制作', 'デザイン室', '通知とお気に入りの状態を描き分ける'],
  ['11:30', '確認', '検索画面のレビュー', '会議室 A', 'モバイル版の絞り込みと並べ替え'],
  ['13:00', '制作', 'プロトタイプの調整', 'デザイン室', 'アカウント作成から初期設定までの導線'],
  ['15:30', '相談', '来週の計画', '会議室 B', 'チーム全体の予定と検証項目のすり合わせ'],
];

function fixture(titles) {
  return agenda.map(([time, kind, title, room, more], i) => ({
    id: i + 1, time, kind, room, title: titles === 'long' ? title + '：' + more : title,
  }));
}

const presets = {
  list: { layout: 'list', density: 'normal', titles: 'single' },
  cards: { layout: 'cards', density: 'normal', titles: 'wrap' },
  compact: { layout: 'cards', density: 'compact', titles: 'single' },
};

function element(tag, name, text) {
  const node = document.createElement(tag);
  node.className = name;
  if (text !== undefined) node.textContent = text;
  return node;
}

function populate(frame, items) {
  const day = element('div', 'day');
  day.append(element('strong', '', '5月20日'), element('span', '', '水曜日'),
    element('small', '', items.length + ' 件の予定'));
  frame.append(day);
  for (const item of items) {
    const row = element('div', 'event');
    row.dataset.kind = item.kind;
    row.append(element('time', '', item.time), element('span', 'tag', item.kind),
      element('strong', 'title', item.title), element('span', 'room', item.room));
    frame.append(row);
  }
}

// Read actual layout, not an estimate based on the selected variant.
function measure(frame, items, width) {
  const bounds = frame.getBoundingClientRect();
  const rows = [...frame.querySelectorAll('.event')];
  if (bounds.width !== width || bounds.height !== 330 || rows.length !== items.length) throw new Error();
  const events = rows.map((row, index) => {
    const rect = row.getBoundingClientRect();
    const title = row.querySelector('.title');
    if (!rect.height || !title.clientWidth) throw new Error();
    return {
      id: items[index].id, top: rect.top - bounds.top, bottom: rect.bottom - bounds.top,
      visible: rect.top >= bounds.top && rect.bottom <= bounds.bottom &&
        rect.left >= bounds.left && rect.right <= bounds.right,
      titleWidth: title.clientWidth, textWidth: title.scrollWidth,
      truncated: title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight,
    };
  });
  return {
    width: bounds.width, height: bounds.height, contentWidth: frame.clientWidth, contentHeight: frame.scrollHeight,
    visible: events.filter(row => row.visible).length,
    truncated: events.filter(row => row.truncated).length,
    excessPx: frame.scrollHeight - frame.clientHeight,
    events,
  };
}

function candidate(pair, id, name, items, width, design, reason = null) {
  const panel = element('article', id);
  if (design) {
    panel.dataset.layout = design.layout;
    panel.dataset.density = design.density;
    panel.dataset.titles = design.titles;
  }
  const heading = element('h2', '');
  const source = element('span', 'source');
  heading.append(element('span', 'letter', id), document.createTextNode(name), source);
  const stage = element('div', 'stage');
  const frame = element('div', 'frame');
  frame.setAttribute('role', 'region');
  frame.setAttribute('aria-label', name + 'のプレビュー');
  frame.tabIndex = 0;
  stage.append(frame);
  const stats = element('dl', '');
  panel.append(heading, stage, stats);
  pair.append(panel);

  let metrics = null;
  if (!reason) {
    try {
      populate(frame, items);
      metrics = measure(frame, items, width);
    } catch {
      reason = 'layout-unavailable';
    }
  }
  if (metrics) {
    source.textContent = 'ブラウザー描画';
  } else {
    frame.classList.add('fallback');
    source.classList.add('unavailable');
    source.textContent = '代替表示';
    const hint = {
      'demo-missing': '描画結果が未取得の場合の例です。',
      'fixture-unavailable': '共通の予定データが未取得です。',
      'source-unavailable': '案の定義が未取得です。',
      'layout-unavailable': '表示条件を確認できませんでした。',
    }[reason];
    frame.replaceChildren(element('strong', '', '計測データなし'), element('span', '', hint));
  }
  for (const [label, key, unit] of [
    ['最初に見える', 'visible', ' / ' + items.length + ' 件'],
    ['予定名の省略', 'truncated', ' 件'], ['縦の超過', 'excessPx', ' px'],
  ]) {
    const value = element('dd', '', metrics ? metrics[key] : '未取得');
    if (metrics) value.append(element('small', '', unit));
    const cell = element('div', '');
    cell.append(element('dt', '', label), value);
    stats.append(cell);
  }
  return { id, name, source: metrics ? 'browser-dom' : 'fallback',
    reason, metrics };
}

function difference(a, b) {
  return a.metrics && b.metrics ? {
    visible: a.metrics.visible - b.metrics.visible, truncated: a.metrics.truncated - b.metrics.truncated,
    excessPx: a.metrics.excessPx - b.metrics.excessPx,
  } : null;
}

function describe(delta) {
  const compare = (value, unit) => value === 0 ? '同じ' :
    (value > 0 ? 'A' : 'B') + ' が ' + Math.abs(value) + ' ' + unit + '多い';
  return delta
    ? '初期表示：' + compare(delta.visible, '件') + '　 予定名の省略：' + compare(delta.truncated, '件') +
      '　 縦の超過：' + compare(delta.excessPx, 'px ')
    : '代替表示は比較から除外します。両案の数値が揃うまで差は未取得です。';
}
