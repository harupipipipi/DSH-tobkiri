import assert from 'node:assert/strict';
import test from 'node:test';
import { apply, classify } from '../lib/index.js';
import { withHistory } from './host.mjs';

test('stable local IDs, Japanese/English, NFKC, phrase order and fallback', () => {
  for (const [id, titles] of Object.entries({
    code: ['コードのレビュー', 'ＢＵＧ　ＦＩＸ', 'TypeScript API', 'Python research'],
    document: ['議事録を作成', 'Write a report', 'README 翻訳'],
    research: ['比較調査', 'Research Python', '検索機能'],
    design: ['ロゴを描く', 'Design a layout'], math: ['積分の証明', 'geometry'],
    chat: [undefined, null, '', 'hello', 'discovery', '近況', '<svg onload=alert(0)>'],
  })) {
    for (const title of titles) {
      assert.equal(classify(title), id);
      assert.equal(classify(title), id);
    }
  }
});

test('ignores message bodies, tolerates a missing title, rejects non-ID checkpoints', async () => {
  let projection;
  await apply({ sessionProjections: { register(value) { projection = value; } }, inject() {} });
  const untouched = { type: 'user/message', get data() { throw new Error('must not read'); } };
  assert.equal(projection.apply('code', untouched), 'code');
  assert.equal(projection.apply('code', { type: 'session/title' }), 'chat');
  for (const value of ['legacy', '<svg>', '__proto__', { icon_svg: '<svg>' }]) {
    assert.equal(projection.stateSchema.safeParse(value).success, false);
    assert.equal(projection.wire.viewSchema.safeParse(value).success, false);
  }
});

test('real DSH JSONL + summary projection cache survives host restart and separates IDs', async () => {
  await withHistory(async h => {
    const a = await h.create('alpha'), b = await h.create('beta');
    assert.deepEqual({ ...h.summary('alpha') }, { tobkiriTopicIcon: 'chat' });
    h.rename('alpha', '調査');
    h.rename('beta', '調査');
    assert.equal(h.summary('alpha').tobkiriTopicIcon, 'research');
    h.rename('alpha', 'コードを実装');
    assert.equal(h.summary('alpha').tobkiriTopicIcon, 'code');
    assert.equal(h.summary('beta').tobkiriTopicIcon, 'research');
    await h.restart();
    for (const [header, id] of [[a, 'code'], [b, 'research']]) {
      assert.deepEqual({ ...h.cached(header) }, { tobkiriTopicIcon: id });
      assert.equal((await h.reopen(header)).tobkiriTopicIcon, id);
      assert.equal(h.cached({ ...header, createdAt: header.createdAt + 1 }), undefined);
    }
  });
});
