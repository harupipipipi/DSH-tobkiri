// Launch only the standalone offline fixture, with blank Home and no inherited settings.
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const script = fileURLToPath(new URL('../lab.mjs', import.meta.url));
function run(scenario, input = 'REGISTER A\nALLOW A\n', status = 0) {
  const cwd = mkdtempSync(join(tmpdir(), 'tobkiri-ios-lab-'));
  try {
    const proc = spawnSync(process.execPath, [script, scenario], {
      cwd, env: { HOME: cwd, DSH_HOME: cwd }, input, encoding: 'utf8', timeout: 8000,
    });
    assert.equal(proc.status, status);
    assert.deepEqual(readdirSync(cwd), []);
    if (status === 0) {
      assert.equal(proc.stderr, '');
      assert.match(proc.stdout, /実機への送信・実行はありません/);
    }
    assert.doesNotMatch(proc.stdout + proc.stderr, /[0-9a-f]{8}-[0-9a-f]{4}-|fixture-invalid/);
    return proc.stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('the CLI accepts only named fixtures and explicit registration and approval', () => {
  run('fixture-invalid', '', 2);
  for (const input of ['', 'REGISTER B\nALLOW A\n', 'REGISTER A\nALLOW B\n', 'REGISTER A\nfixture-invalid\n']) {
    const output = run('complete', input);
    assert.match(output, /引渡しなし/);
    assert.doesNotMatch(output, /模擬 OS|模擬完了/);
  }
});

test('CLI distinguishes pre-handoff refusal from post-handoff outcomes; duplicate success prints once', () => {
  const outcomes = {
    complete: '模擬完了', duplicate: '模擬完了', cancel: '取消', failed: '模擬失敗',
    locked: '引渡しなし：端末ロック', offline: '引渡しなし：圏外', denied: '引渡しなし：許可拒否',
    background: '引渡しなし：バックグラウンド', expired: '引渡しなし：期限切れ',
    disconnect: '引渡しなし：接続の喪失・変更', reconnect: '引渡しなし：接続の喪失・変更',
    revoked: '引渡しなし：未登録・登録解除', lost: '引渡し後の結果未確認：接続の喪失・変更',
    'wrong-peer': '引渡し後の結果未確認：期限切れ',
  };
  for (const [scenario, final] of Object.entries(outcomes)) {
    const output = run(scenario);
    assert.equal(output.trim().split('\n').at(-1).split('ms ')[1], final);
    assert.equal(output.includes('模擬 OS'), !final.startsWith('引渡しなし'));
    assert.equal(output.match(/模擬完了/g)?.length ?? 0, final === '模擬完了' ? 1 : 0);
    assert.equal(output.includes('重複通知を除外'), scenario === 'duplicate');
  }
});
