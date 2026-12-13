import { active, check, expectation, MAX_ARTIFACT, Refusal, signedRelease, trust, windowCheck } from './policy.mjs';
import { sources } from './source.mjs';
import { inspect } from './archive.mjs';

export const usage = 'node verify.mjs --id @publisher/extension --from 1.0.0 --to 1.1.0 --policy owner.policy.json ' +
  '--pin SHA256 --manifest offer.release.json --signature offer.sig --bundle extension.tgz';
const descriptions = {
  usage, cancelled: '点検を取り消しました。', source: '明示したローカル通常ファイルだけが対象です。',
  changed: '確認中に入力または参照先が変化しました。', size: '入力サイズが許容範囲または宣言値と一致しません。',
  platform: 'この OS では読み取り条件を満たせません。', area: '対象外の領域、識別子または形式です。',
  pin: '独立して確認したポリシーの SHA-256 と一致しません。', version: '通常版の確定した昇順更新を指定してください。',
  format: '仕様どおりの一意な JSON バイト列ではありません。', identity: '発行者・拡張 ID・対象版が一致しません。',
  key: '指定された Ed25519 公開鍵と一致しないか、鍵の形式が不正です。',
  revoked: 'このポリシーで鍵が失効しています。', withdrawn: 'このポリシーで当該版が取り下げられています。',
  'policy-time': 'ポリシーの有効期間外または期間が不正です。', 'release-time': '更新の有効期間外または期間が不正です。',
  compatibility: '対象の DSH 版または manifest 版と一致しません。',
  declaration: 'サイズまたはダイジェストの宣言が不正です。', signature: '更新 manifest の署名を確認できません。',
  checksum: '更新物の SHA-256 またはバイト数が一致しません。',
  archive: '限定 USTAR 形式の条件、サイズ上限または整合性を満たしません。',
  package: '限定版の package.json またはパッチファイル要件を満たしません。',
  unavailable: '点検を完了できませんでした。',
};

function options(argv) {
  const expected = ['id', 'from', 'to', 'policy', 'pin', 'manifest', 'signature', 'bundle'];
  check(argv.length === 2 * expected.length, 'usage');
  const args = Object.create(null);
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i], name = flag.slice(2), value = argv[i + 1];
    check(flag.startsWith('--') && expected.includes(name) && !Object.hasOwn(args, name) &&
      value && !value.startsWith('-'), 'usage');
    args[name] = value;
  }
  return args;
}

const noActivation = {
  installed: false, enabled: false, approvalGranted: false, autoUpdate: false,
};

// Report the very same instant used for the final window check. These
// timestamps describe an interval, not the identity or freshness of a key.
export function checkedWindow(policy, offer, checkedAt) {
  windowCheck(policy, offer, checkedAt);
  return { checkedAt, policyNotBefore: policy.notBefore, policyNotAfter: policy.notAfter,
    releaseIssuedAt: offer.issuedAt, releaseExpiresAt: offer.expiresAt };
}

// A successful check describes only the inspected bytes. It is NOT an
// install ticket. The CLI takes no clock override, tool or profile argument.
export async function preflight(argv, signal) {
  try {
    active(signal);
    const args = options(argv);
    const target = expectation(args);
    const io = sources(signal);
    const now = () => Math.floor(Date.now() / 1000);
    const root = trust(await io.read(args.policy, '.policy.json', 4096), target);
    windowCheck(root.policy, null, now());
    const manifest = await io.read(args.manifest, '.release.json', 2048);
    const signature = await io.read(args.signature, '.sig', 64, 64);
    const offer = signedRelease(manifest, signature, root, target);
    windowCheck(root.policy, offer, now());
    const artifact = await io.read(args.bundle, '.tgz', MAX_ARTIFACT, offer.bytes);
    await inspect(artifact, offer, signal);
    await io.statAgain();
    const timing = checkedWindow(root.policy, offer, now());
    active(signal);
    return { status: 'verified-local-only', area: offer.area, publisher: target.publisher,
      extension: target.id, from: target.from, to: offer.version, declaredDsh: offer.dsh,
      keyId: root.keyId, policySha256: target.pin, ...timing,
      bytes: offer.bytes, sha256: offer.sha256, ...noActivation,
      message: 'checkedAt（端末時計の UNIX 秒）時点で、指定ポリシーに対する署名と手元の圧縮物全体のサイズ・SHA-256 が一致しました。' +
        'from は指定値です。鍵の持ち主、失効・取下げ情報の鮮度、導入状態や動作は未確認です。' +
        '公式認定や安全性の保証ではありません。導入・有効化・承認・自動更新は行っていません。' };
  } catch (error) {
    const reason = signal?.aborted ? 'cancelled' :
      error instanceof Refusal && Object.hasOwn(descriptions, error.code) ? error.code : 'unavailable';
    return { status: reason === 'cancelled' ? 'cancelled' : 'rejected', reason,
      message: descriptions[reason], ...noActivation };
  }
}
