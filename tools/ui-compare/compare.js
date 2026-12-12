const version = document.body.dataset.version;
const initial = '#' + version + '/440/light/normal/pair';
const form = document.querySelector('form');
const pair = document.getElementById('pair');

function redraw() {
  const parts = location.hash.slice(1).split('/');
  const [revision, width, theme, titles, mode] = parts;
  const valid = parts.length === 5 && revision === version && ['320', '440'].includes(width)
    && ['light', 'dark'].includes(theme) && ['normal', 'long'].includes(titles)
    && ['pair', 'missing'].includes(mode);
  document.getElementById('invalid').hidden = valid;
  document.getElementById('bench').hidden = !valid;
  document.getElementById('redraw').disabled = !valid;
  pair.replaceChildren();
  document.getElementById('evidence').textContent = '';
  document.getElementById('difference').textContent = '';
  if (!valid) return;
  form.elements.width.value = width;
  form.elements.theme.value = theme;
  form.elements.titles.value = titles;
  form.elements.missing.checked = mode === 'missing';
  pair.dataset.width = width;
  pair.dataset.theme = theme;
  const items = fixture(titles);
  const a = candidate(pair, 'A', '時間軸リスト', items, Number(width), presets.list);
  const b = candidate(pair, 'B', '予定カード', items, Number(width), presets.cards,
    mode === 'missing' ? 'demo-missing' : null);
  const delta = difference(a, b);
  document.getElementById('difference').textContent = describe(delta);
  document.getElementById('evidence').textContent = JSON.stringify({
    fixture: 'agenda-v1', replay: location.hash, width: Number(width), height: 330, theme, titles,
    initialScroll: 0, live: false, items, candidates: [a, b], deltaAMinusB: delta,
  }, null, 2);
}

form.addEventListener('change', () => {
  const { width, theme, titles, missing } = form.elements;
  location.hash = [version, width.value, theme.value, titles.value, missing.checked ? 'missing' : 'pair'].join('/');
});
document.getElementById('redraw').addEventListener('click', redraw);
document.getElementById('reset').addEventListener('click', () => { location.hash = initial; });
window.addEventListener('hashchange', redraw);
if (!location.hash) location.hash = initial;
else redraw();
