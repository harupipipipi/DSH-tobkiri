import './lib/offline.mjs';
import { createInterface } from 'node:readline';
import { lab } from './lib/host.mjs';
import { action, lifetime } from './lib/receipt.mjs';

const scenarios = [
  'complete', 'duplicate', 'cancel', 'failed', 'locked', 'offline', 'background',
  'denied', 'expired', 'disconnect', 'reconnect', 'revoked', 'lost', 'wrong-peer',
];
const stages = {
  prepared: '要求を準備', confirming: '承認待ち', accepted: '依頼を受理',
  handed_off: '模擬 OS へ引渡し（結果待ち）', completed: '模擬完了',
  failed: '模擬失敗', cancelled: '取消', unknown_after_handoff: '引渡し後の結果未確認',
  blocked: '引渡しなし',
};
const reasons = {
  expired: '期限切れ', denied: '許可拒否', not_registered: '未登録・登録解除',
  changed: '登録・状態の変更', locked: '端末ロック', offline: '圏外',
  background: 'バックグラウンド', disconnected: '接続の喪失・変更',
  no_approval: '承認なし', approval: '承認の取消', withdrawn: '依頼の取下げ',
};

async function run(scenario) {
  if (process.argv.length !== 3 || !scenarios.includes(scenario)) {
    console.error('使い方: node lab.mjs ' + scenarios.join(' | '));
    process.exitCode = 2;
    return;
  }
  console.log('iPhone 受領試験（合成・仮想時刻）。実機への送信・実行はありません。');
  console.log('模擬端末 A に fixture.parity（数字の偶奇判定）を登録する場合は REGISTER A');
  const lines = createInterface({ input: process.stdin, terminal: false });
  const read = lines[Symbol.asyncIterator]();
  const model = await lab({ answer: async request => {
    console.log(request.reason);
    console.log('この1回を模擬承認する場合は ALLOW A。それ以外は拒否。');
    const confirm = (await read.next()).value;
    model.advance(100);
    return confirm === 'ALLOW A' ? 'allowed-once' : 'rejected';
  } });
  try {
    const phone = model.phones.A;
    if ((await read.next()).value === 'REGISTER A') phone.register();
    const task = model.request({ device: 'A', action, input: { digit: 7 } });
    await task.approve();

    // These faults happen after approval but before the handoff.
    if (['locked', 'offline', 'denied', 'background'].includes(scenario)) phone.setStatus(scenario);
    if (scenario === 'expired') model.advance(lifetime);
    if (scenario === 'disconnect') phone.disconnect();
    if (scenario === 'reconnect') phone.connect();
    if (scenario === 'revoked') phone.revoke();
    model.advance(100);
    const reply = task.handoff();
    if (reply) {
      model.advance(300);
      if (scenario === 'lost') phone.disconnect();
      else if (scenario === 'wrong-peer') {
        task.notify(model.phones.B.peer, reply('completed'));
        console.log('別の端末からの応答は無効。');
        model.advance(lifetime);
      } else {
        const message = reply(scenario === 'cancel' ? 'cancelled' : scenario === 'failed' ? 'failed' : 'completed');
        task.notify(phone.peer, message);
        if (scenario === 'duplicate' && task.notify(phone.peer, message) === 'duplicate') console.log('重複通知を除外。');
      }
    }
    for (const { at, state, reason } of task.report().events) {
      console.log(at + 'ms ' + stages[state] + (reason ? '：' + reasons[reason] : ''));
    }
  } finally {
    lines.close();
    await model.close();
  }
}

run(process.argv[2]).catch(() => {
  console.error('合成試験を中断しました。結果未確認。');
  process.exitCode = 1;
});
