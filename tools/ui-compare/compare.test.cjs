const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');

const build = () => execFileSync(process.execPath, [join(__dirname, 'build.mjs')], { encoding: 'utf8' });

test('rebuilding produces the same isolated HTML and pins its CSS and JavaScript', () => {
  const html = build();
  assert.equal(build(), html);
  assert.match(html, /default-src 'none'; base-uri 'none'; form-action 'none'/);
  for (const tag of ['style', 'script']) {
    const content = html.split('<' + tag + '>')[1].split('</' + tag + '>')[0];
    const hash = createHash('sha256').update(content).digest('base64');
    assert.ok(html.includes(tag + "-src 'sha256-" + hash + "'"));
  }
  assert.doesNotMatch(html, /<iframe|<object|<input type="file"|\b(?:src|href)=|\.innerHTML\b|\bfetch\(/i);
});

// Opt in explicitly: this repository's normal tests do not install a browser.
test('offline DOM measurements, replay and fallback', {
  skip: process.env.UI_COMPARE_BROWSER !== '1' && 'set UI_COMPARE_BROWSER=1 to run with Playwright',
}, async t => {
  const { chromium } = require('playwright');
  const dir = mkdtempSync(join(tmpdir(), 'ui-compare-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'index.html');
  writeFileSync(file, build());
  const url = pathToFileURL(file).href;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 }, offline: true, locale: 'ja-JP' });
  page.setDefaultTimeout(5000);
  const unexpected = [];
  page.on('request', req => { if (req.url().split('#')[0] !== url) unexpected.push('network'); });
  page.on('pageerror', err => unexpected.push(err.name));
  page.on('console', msg => { if (msg.type() === 'error') unexpected.push('console'); });

  const evidence = async () => {
    await page.waitForFunction(() => {
      const text = document.getElementById('evidence').textContent;
      return text && JSON.parse(text).replay === location.hash;
    });
    return JSON.parse(await page.locator('#evidence').textContent());
  };
  const capture = async name => {
    if (process.env.UI_COMPARE_CAPTURE !== '1') return;
    const output = join(__dirname, '../../target/ui-compare');
    mkdirSync(output, { recursive: true });
    await page.screenshot({ path: join(output, name + '.png'), fullPage: true });
  };
  await page.goto(url);
  const first = await evidence();
  assert.equal(first.live, false);
  assert.deepEqual(first.candidates.map(c => c.source), ['browser-dom', 'browser-dom']);
  assert.ok(first.deltaAMinusB.visible > 0);
  await capture('desktop');

  // Change the actual controls and check the common fixture independently
  // of the page's own evidence for all eight conditions.
  for (const width of [440, 320]) for (const theme of ['light', 'dark']) for (const titles of ['normal', 'long']) {
    for (const value of [width, theme, titles]) {
      await page.locator('label:has(input[value="' + value + '"])').click();
    }
    const proof = await evidence();
    assert.deepEqual([proof.width, proof.theme, proof.titles], [width, theme, titles]);
    const frames = await page.locator('.frame').evaluateAll(nodes => nodes.map(frame => ({
      width: frame.offsetWidth, height: frame.offsetHeight, inner: frame.clientWidth, scroll: frame.scrollTop,
      excess: frame.scrollHeight - frame.clientHeight,
      labels: [...frame.querySelectorAll('.title')].map(title => title.textContent),
      times: [...frame.querySelectorAll('time')].map(time => time.textContent),
      visible: [...frame.querySelectorAll('.event')].filter(row =>
        row.getBoundingClientRect().bottom <= frame.getBoundingClientRect().bottom).length,
    })));
    assert.equal(frames.length, 2);
    assert.equal(frames[0].inner, frames[1].inner);
    frames.forEach((frame, index) => {
      assert.deepEqual([frame.width, frame.height, frame.scroll], [width, 330, 0]);
      assert.deepEqual(frame.labels, proof.items.map(row => row.title));
      assert.deepEqual(frame.times, proof.items.map(row => row.time));
      assert.equal(proof.candidates[index].metrics.excessPx, frame.excess);
      assert.equal(proof.candidates[index].metrics.visible, frame.visible);
    });
  }

  const narrow = await evidence();
  assert.ok(narrow.deltaAMinusB.truncated > 0);
  await capture('narrow-dark');
  await page.locator('.B .frame').evaluate(frame => { frame.scrollTop = frame.scrollHeight; });
  await page.locator('#redraw').click();
  assert.equal(await page.locator('.B .frame').evaluate(frame => frame.scrollTop), 0);
  assert.deepEqual(await evidence(), narrow);
  await page.reload();
  assert.deepEqual(await evidence(), narrow);

  await page.locator('.missing').click();
  const missing = await evidence();
  assert.equal(missing.candidates[1].source, 'fallback');
  assert.equal(missing.candidates[1].metrics, null);
  assert.equal(missing.deltaAMinusB, null);
  assert.deepEqual(await page.locator('.B dd').allTextContents(), Array(3).fill('未取得'));
  await capture('fallback');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await capture('mobile');

  await page.goto(url + '#old-version/320/dark/long/pair');
  await page.locator('#invalid').waitFor();
  assert.equal(await page.locator('.frame').count(), 0);
  await page.locator('#reset').click();
  assert.deepEqual(await evidence(), first);
  await page.goto(url + first.replay + '/unknown');
  await page.locator('#invalid').waitFor();
  assert.equal(await page.locator('#evidence').textContent(), '');
  // A real unavailable layout also must not be presented as a measured zero.
  await page.goto(url + first.replay);
  await evidence();
  await page.evaluate(() => { document.styleSheets[0].disabled = true; });
  await page.locator('#redraw').click();
  const unavailable = await evidence();
  assert.ok(unavailable.candidates.every(c => c.reason === 'layout-unavailable' && c.metrics === null));
  assert.equal(unavailable.deltaAMinusB, null);
  assert.deepEqual(unexpected, []);
});
