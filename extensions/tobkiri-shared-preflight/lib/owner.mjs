import { randomBytes } from 'node:crypto';
import { fstatSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { isatty } from 'node:tty';
import { CredentialProvider, credentialRef } from '@deepseek-ai/dsh-credentials';

export const route = Object.freeze({
  provider: 'tobkiri-shared-preflight',
  model: 'deepseek-flash',
  purpose: 'tobkiri-shared-preflight-v1',
  baseURL: 'https://api.deepseek.com/anthropic',
  text: 'Reply with exactly OK.',
  maxTokens: 8,
});

const approvals = new WeakMap();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const safeId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value);

export function requireThat(ok) {
  if (!ok) throw Error('preflight refused');
}

// One trusted local Host supplies the lease, not a client request. current()
// must be a synchronous identity check, never a read of the credential.
export function bind(ctx, source, lease, stop) {
  requireThat(Object.isFrozen(lease) && ['profile', 'session', 'slot', 'revision', 'expiresAt', 'revoked',
    'provider', 'model', 'purpose', 'endpoint'].every(field =>
    Object.hasOwn(Object.getOwnPropertyDescriptor(lease, field) ?? {}, 'value')));
  const { profile, session, slot, revision, expiresAt, revoked } = lease;
  const name = profile.name, directory = profile.dir, id = session.id;
  requireThat(source instanceof CredentialProvider && source.ctx !== ctx &&
    lease.provider === route.provider && lease.model === route.model && lease.purpose === route.purpose &&
    lease.endpoint === route.baseURL + '/v1/messages' &&
    typeof source.current === 'function' && typeof slot === 'string' && uuid.test(slot) &&
    Number.isSafeInteger(revision) && revision > 0 && Number.isSafeInteger(expiresAt) &&
    revoked instanceof AbortSignal && safeId(name) && safeId(id) &&
    typeof directory === 'string' && directory.length > 0);
  const ref = credentialRef('TOBKIRI_SHARED_' + slot.replaceAll('-', '').toUpperCase() + '_V' + revision);
  const now = Date.now();
  const deadline = Math.min(now + 30000, expiresAt);
  requireThat(deadline > now);
  const cutoff = performance.now() + deadline - now;
  const signal = AbortSignal.any([stop, revoked, AbortSignal.timeout(deadline - now)]);
  function check() {
    const active = source.ctx.get('credentials');
    requireThat(ctx.get('profileContext') === profile && profile.name === name && profile.dir === directory &&
      ctx.get('sessions')?.get(id) === session && session.id === id &&
      !session.header.isSeeded && session.header.origin === undefined && !session.header.parentSession &&
      active instanceof CredentialProvider && active.current(slot) === lease &&
      !signal.aborted && Date.now() < deadline && performance.now() < cutoff);
    return active;
  }
  check();
  const grant = Object.freeze({ check, ref, signal, name, id, slot, revision, deadline });
  approvals.set(grant, { source, phase: 'new' });
  return grant;
}

// The trusted deployment owns a dedicated POSIX foreground terminal. Never
// accept piped input, a web callback, an environment flag or a tool approval.
export async function confirmOnce(grant) {
  const entry = approvals.get(grant);
  requireThat(entry?.phase === 'new');
  entry.phase = 'asking';
  const input = process.stdin, output = process.stderr;
  requireThat(input.isTTY && output.isTTY && isatty(0) && isatty(2) &&
    fstatSync(0).rdev === fstatSync(2).rdev && !input.isRaw);
  const challenge = 'ALLOW ' + randomBytes(6).toString('hex');
  const prompt = [
    '',
    '共有モデルとAPI鍵を、接続確認のため1回だけ使いますか？',
    'Profile: ' + grant.name + ' / 会話: ' + grant.id,
    '共有枠: ' + grant.slot + ' / 資格情報の版: ' + grant.revision,
    '用途: ' + route.purpose + ' / 経路: ' + route.provider,
    '宛先: ' + route.baseURL + '/v1/messages / モデル: ' + route.model,
    '送る文: ' + route.text + '（出力上限 ' + route.maxTokens + ' tokens）',
    '認証用API鍵・会話ID・一時識別子・DSH識別ヘッダーも送信します。履歴や添付は送りません。',
    '料金が発生し得ます。請求先・所有者は未確認です。再試行には再承認が必要です。',
    '期限 (UTC): ' + new Date(grant.deadline).toISOString(),
    '許可は ' + challenge + ' と入力。空行や別の入力は拒否: ',
  ].join('\n');
  const rl = createInterface({ input, output, terminal: false });
  const closed = new AbortController();
  rl.once('close', () => closed.abort());
  try {
    grant.check();
    const line = await rl.question(prompt, { signal: AbortSignal.any([grant.signal, closed.signal]) });
    grant.check();
    if (line !== challenge) return false;
    entry.phase = 'approved';
    return true;
  } finally {
    rl.close();
    input.pause();
  }
}

export function consume(grant, source) {
  const entry = approvals.get(grant);
  approvals.delete(grant);
  requireThat(entry?.phase === 'approved' && entry.source === source);
  grant.check();
}
