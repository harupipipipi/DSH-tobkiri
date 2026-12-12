import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('DSH production command → loop → user-role request → JSONL restart', {
  skip: process.env.DSH_INSTRUCTION_HOST !== '1' && 'requires installed DSH runtime packages',
}, async t => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { createUserMessage, LlmAdapter } = await import('@deepseek-ai/dsh-llm');
  const plugin = await import('../lib/index.js');
  const root = await mkdtemp(join(tmpdir(), 'dsh-note-synthetic-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const route = { provider: 'synthetic', model: 'fixture' };
  const requests = [];
  class Local extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model }; }
    async *stream(request) {
      requests.push(request);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'ok' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  async function start() {
    const ctx = new Context();
    for (const name of ['llm', 'session-store', 'session-persistence-jsonl', 'session-data-persisted',
      'session-projection', 'system-prompt', 'tools', 'tool-registry-native', 'agent', 'agent-loop', 'commands']) {
      const mod = await import('@deepseek-ai/dsh-' + name);
      await ctx.plugin(mod.default ?? mod, name === 'session-persistence-jsonl' ? { root, compression: 'zstd' } : {});
    }
    ctx.llm.registerAdapter(['synthetic'], new Local());
    await ctx.plugin(plugin);
    return ctx;
  }
  let ctx = await start();
  const command = async (agent, line) => (await ctx.commands.execute(agent,
    '/conversation-note ' + line, [], new AbortController().signal)).result;
  const send = async (agent, prompt, principal) => {
    const before = requests.length;
    agent.followup(createUserMessage({
      source: { kind: 'user', rpcId: 'synthetic-' + before, ...(principal ? { principal } : {}) },
      content: [{ type: 'text', text: prompt }],
    }));
    await agent.whenIdle();
    assert.equal(requests.length, before + 1);
    return requests.at(-1).messages;
  };
  const notes = messages => messages.filter(m => m.source.kind === 'tobkiri-conversation-instructions');
  try {
    const a = await ctx.agentLoop.create('test-a', route);
    const b = await ctx.agentLoop.create('test-b', route);
    assert.equal((await command(a, 'set 0 alpha')).kind, 'success');
    assert.match((await command(a, 'show')).text, /v1\nalpha/);
    assert.equal(requests.length, 0);
    const first = await send(a, 'first prompt');
    assert.equal(notes(first).length, 1);
    const [note] = notes(first);
    assert.deepEqual([note.role, note.content[0].text, note.source.revision], ['user', 'alpha', 1]);
    assert.equal(first[first.indexOf(note) + 1].content[0].text, 'first prompt');
    assert.equal(notes(await send(b, 'elsewhere')).length, 0);
    assert.equal(notes(await send(a, 'participant', { kind: 'guest' })).length, 0);
    const results = await Promise.all([command(a, 'set 1 bravo'), command(a, 'set 1 stale')]);
    assert.deepEqual(results.map(r => r.kind), ['success', 'error']);
    assert.equal((await command(a, 'clear 1')).kind, 'error');
    const second = await send(a, 'second prompt');
    assert.equal(JSON.stringify(second).includes('alpha'), false);
    assert.deepEqual(notes(second).map(m => m.content[0].text), ['bravo']);
    await ctx.sessions.flush(a.session);
    await ctx.fiber.dispose();
    ctx = await start();
    const { agent } = await ctx.agents.resume({ resumeSessionId: 'test-a', agentOptions: route });
    assert.match((await command(agent, 'show')).text, /v2\nbravo/);
    const again = await send(agent, 'resumed');
    assert.deepEqual(notes(again).map(m => [m.source.revision, m.content[0].text]), [[2, 'bravo']]);
    assert.equal((await command(agent, 'clear 2')).kind, 'success');
    const cleared = await send(agent, 'after clear');
    assert.equal(notes(cleared).length, 0);
    assert.doesNotMatch(JSON.stringify(cleared), /alpha|bravo|stale/);
    assert.ok(cleared.some(m => m.content[0]?.text === 'first prompt'));
    // A setting changed after turn/start must not enter that request, even
    // while another pre-step consumer is asynchronously preparing it.
    assert.equal((await command(agent, 'set 3 before')).kind, 'success');
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const stop = ctx.on('agent/pre-step', async (_, next) => {
      started.resolve();
      await release.promise;
      return next();
    });
    const inFlight = send(agent, 'held request');
    await started.promise;
    const edit = await command(agent, 'set 4 after');
    release.resolve();
    assert.equal(edit.kind, 'success');
    assert.deepEqual(notes(await inFlight).map(m => m.content[0].text), ['before']);
    stop();
    assert.deepEqual(notes(await send(agent, 'new request')).map(m => m.content[0].text), ['after']);
  } finally {
    await ctx.fiber.dispose();
  }
});
