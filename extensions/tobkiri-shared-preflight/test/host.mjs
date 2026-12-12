// One disposable process, no inherited credentials, socket, subprocess,
// model discovery, actual provider or pre-existing session data.
import cp from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Socket, Server } from 'node:net';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

let violation = false;
const check = ok => { if (!ok) { violation = true; throw Error(); } };
const deny = () => check(false);
for (const op of ['spawn', 'exec', 'fork', 'execFile', 'spawnSync', 'execSync', 'execFileSync']) cp[op] = deny;
Socket.prototype.connect = Server.prototype.listen = globalThis.fetch = deny;
for (const io of [fs, fsp]) for (const op of ['open', 'openSync', 'readFile', 'readFileSync', 'createReadStream']) {
  const original = io[op];
  if (original) io[op] = function (file, ...args) {
    const name = file instanceof URL ? fileURLToPath(file) : file;
    if (typeof name === 'string' && ['.env', '.credentials.yaml', '.anonymous-user-id'].includes(basename(name))) deny();
    return original.call(this, file, ...args);
  };
}
syncBuiltinESMExports();

const scenario = process.argv[2];
const slot = '11111111-2222-4333-8444-555555555555';
const variant = name => scenario === name;
const counters = { reads: 0, requests: 0 };
const validStatus = new Set(['verified', 'declined', 'unconfirmed', 'blocked', 'receiving']);
function reply() {
  const frames = [
    { type: 'message_start', message: { usage: {} } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...['O', 'K'].map(text => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ];
  return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''));
}

async function main() {
  check(process.env.HOME === process.cwd() && process.env.DSH_HOME === process.cwd());
  check(/^dsh-share-[a-z0-9_]{8}$/.test(basename(process.cwd())));
  const { Context } = await import('@deepseek-ai/cordis');
  const { LlmRuntime, LlmAdapter } = await import('@deepseek-ai/dsh-llm');
  const { DeepSeekAdapter } = await import('@deepseek-ai/dsh-llm-deepseek');
  const { checkSessionLog } = await import('@deepseek-ai/dsh-session');
  const { SessionDataService, ArraySessionData } = await import('@deepseek-ai/dsh-session-data');
  const { SessionStore } = await import('@deepseek-ai/dsh-session-store');
  const { CredentialProvider } = await import('@deepseek-ai/dsh-credentials');
  const { probe, probeStream } = await import('../lib/probe.mjs');

  const ctx = new Context(), owner = new Context();
  const profile = Object.freeze({ name: variant('unsafe-label') ? 'owner\nunsafe' : 'fixture', dir: process.cwd() });
  ctx.provide('profileContext', profile);
  for (const plugin of [LlmRuntime, SessionDataService, SessionStore]) await ctx.plugin(plugin);
  const open = () => {
    const log = checkSessionLog('session-A', undefined, undefined, undefined, 'snapshot');
    const session = ctx.sessions.prepare(new ArraySessionData(log, ctx.sessionData), { mode: 'create' });
    const close = ctx.sessions.enter(session);
    ctx.sessions.announce(session);
    return { session, close };
  };
  let live = open();
  const revoke = new AbortController(), cancel = new AbortController();
  const lease = Object.freeze({
    provider: 'tobkiri-shared-preflight', model: 'deepseek-flash',
    purpose: variant('wrong-purpose') ? 'other' : 'tobkiri-shared-preflight-v1',
    endpoint: variant('wrong-endpoint') ? 'https://invalid.example/' : 'https://api.deepseek.com/anthropic/v1/messages',
    slot, profile: variant('profile') ? { ...profile } : profile, session: live.session,
    revision: 3, expiresAt: Date.now() + (variant('expired') ? -1 : 120000), revoked: revoke.signal,
  });
  let current = lease, checksAfterRead = 0, dispatched;
  const rotate = () => { current = Object.freeze({ ...lease, revision: 4 }); };
  class SyntheticSource extends CredentialProvider {
    current(request) {
      check(request === slot);
      if (counters.reads && ++checksAfterRead === 3) {
        // Post-resolve, serialized-body, final synchronous header check.
        if (variant('last-revision')) rotate();
        if (variant('last-expiry')) Date.now = () => lease.expiresAt + 1;
        if (variant('last-cancel')) cancel.abort();
      }
      return current;
    }
    async resolve(ref) {
      counters.reads++;
      check(ref === 'TOBKIRI_SHARED_11111111222243338444555555555555_V3' && current === lease && !revoke.signal.aborted);
      if (variant('rotate-during-read')) rotate();
      if (variant('purpose-during-read')) dispatched.purpose = 'compaction';
      if (variant('revoke-during-read')) revoke.abort();
      if (variant('failure')) throw Error('NOT_FOR_DISPLAY_' + randomUUID());
      if (variant('missing')) return undefined;
      return { source: variant('wrong-tag') ? 'unexpected' : ref, value: 'NOT_FOR_DISPLAY_' + randomUUID() };
    }
    async describe() { deny(); }
    async listRecords() { deny(); }
  }
  await owner.plugin(SyntheticSource);
  const source = owner.get('credentials');
  if (variant('revoked')) revoke.abort();
  if (variant('source-removed')) await owner.fiber.dispose();
  if (variant('withdrawn')) setTimeout(() => revoke.abort(), 300);
  if (variant('detached')) { live.close(); live = open(); }

  // These two faults alter the actual last caller, not the predicate under test.
  const stream = DeepSeekAdapter.prototype.stream;
  DeepSeekAdapter.prototype.stream = function (options) {
    dispatched = options;
    if (variant('before-resolve')) revoke.abort();
    if (variant('before-expiry')) Date.now = () => lease.expiresAt + 1;
    if (variant('before-purpose')) dispatched.purpose = 'other';
    if (variant('before-rotate')) rotate();
    if (variant('before-detach')) { live.close(); live = open(); }
    return stream.call(this, options);
  };
  const prepare = LlmRuntime.prototype.prepareCall;
  LlmRuntime.prototype.prepareCall = async function (...args) {
    const prepared = await prepare.apply(this, args);
    check(prepared.retryPolicy.maxRetries === 0);
    return { ...prepared, stream(options) {
      if (variant('purpose')) options.purpose = 'compaction';
      if (variant('session')) options.sessionId = 'session-B';
      if (variant('recipient')) options.provider = 'another-provider';
      if (variant('model')) options.model = 'another-model';
      if (variant('body')) options.messages[0].content[0].text += '!';
      return prepared.stream(options);
    } };
  };
  globalThis.fetch = async (url, input) => {
    counters.requests++;
    check(url === 'https://api.deepseek.com/anthropic/v1/messages' && input.method === 'POST' &&
      input.redirect === 'error' && !input.signal.aborted && current === lease);
    const body = JSON.parse(input.body);
    check(body.model === 'deepseek-flash' && body.stream && body.max_tokens === 8 &&
      body.messages.length === 1 && body.messages[0].content[0].text === 'Reply with exactly OK.' &&
      !body.system && !body.tools && input.headers['x-deepseek-harness-session-id'] === 'session-A' &&
      Object.hasOwn(input.headers, 'x-api-key') && input.headers['user-agent'].startsWith('deepseek-harness/'));
    if (variant('lost') || (variant('retry') && counters.requests === 1)) throw Error('NOT_FOR_DISPLAY_' + randomUUID());
    if (variant('revoked-in-flight')) { revoke.abort(); check(input.signal.aborted); }
    return reply();
  };
  let local = 0;
  class Local extends LlmAdapter {
    async *stream() { local++; yield { type: 'finish', reason: { kind: 'stop' } }; }
  }
  ctx.llm.registerAdapter(['local'], new Local());
  const statuses = [];
  const record = event => {
    check(Object.keys(event).length === 1 && validStatus.has(event.status));
    statuses.push(event.status);
  };
  try {
    if (variant('forged') || variant('double-consume')) {
      const { bind, confirmOnce, consume } = await import('../lib/owner.mjs');
      const real = bind(ctx, source, lease, cancel.signal);
      if (variant('double-consume')) {
        check(await confirmOnce(real));
        consume(real, source);
      }
      let refused = false;
      try { consume(variant('forged') ? { ...real } : real, source); } catch { refused = true; }
      check(refused);
      record({ status: 'blocked' });
    } else if (variant('stream')) {
      for await (const event of probeStream(ctx, source, lease, cancel.signal)) record(event);
    } else {
      const run = () => probe(ctx, source, lease, cancel.signal);
      if (variant('parallel')) {
        const first = run();
        record(await run());
        record(await first);
      } else {
        record(await run());
        if (variant('retry') || variant('replay')) record(await run());
      }
    }
    for await (const chunk of ctx.llm.stream({ provider: 'local', model: 'stub', messages: [] })) {
      check(chunk.reason.kind === 'stop');
    }
    check(local === 1 && ctx.llm.listProviders().length === 1);
    if (scenario.startsWith('last-')) check(checksAfterRead >= 3);
  } finally {
    live.close();
    await ctx.fiber.dispose();
    if (!variant('source-removed')) await owner.fiber.dispose();
  }
  check(!violation);
  process.stdout.write(JSON.stringify({ ...counters, statuses }));
}

main().catch(() => { process.exitCode = 1; });
