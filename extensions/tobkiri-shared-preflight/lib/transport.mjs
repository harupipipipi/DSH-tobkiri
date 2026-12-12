import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { Context } from '@deepseek-ai/cordis';
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials';
import { LlmAdapter, LlmError, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { DeepSeekAdapter, PUBLIC_BASE_URL, resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek';
import { consume, requireThat, route } from './owner.mjs';

const require = createRequire(import.meta.url);
const { provider, model, purpose, baseURL, text, maxTokens } = route;
const controls = Object.freeze({ provider, model, reasoningEffort: 'off', maxTokens });
function messages() {
  return [{ role: 'user', content: [{ type: 'text', text }] }];
}
function request(grant) {
  return { ...controls, messages: messages(), purpose, sessionId: grant.id, signal: grant.signal };
}

// No listing, endpoint lookup, images, Files operations, extra fields or
// automatic retries. The private LlmRuntime receives this one route only.
function adapterFor(grant, state) {
  requireThat(PUBLIC_BASE_URL === baseURL && ['dsh-llm', 'dsh-llm-deepseek', 'dsh-credentials'].every(name =>
    require('@deepseek-ai/' + name + '/package.json').version === '0.3.0-rc.1'));
  const connection = resolveAdapterOptions({
    baseURL, thinking: 'disabled', maxTokens,
    models: [{ id: model, inputModalities: ['text'] }],
    retryPolicy: { mode: 'normal', maxRetries: 0 },
  });
  const expectedBody = { model, stream: true, messages: messages(), max_tokens: maxTokens,
    thinking: { type: 'disabled' } };
  const temporaryId = randomUUID();
  let options, stage = 'approved';
  function verify() {
    requireThat(connection.baseURL === baseURL && options.signal === grant.signal &&
      isDeepStrictEqual(options, request(grant)));
    return grant.check();
  }
  function verifyWire(identity) {
    requireThat(identity.sessionId === grant.id && identity.purpose === purpose && !identity.signal.aborted);
    verify();
  }
  const transport = new DeepSeekAdapter({
    options: () => connection,
    resolveUserId: () => temporaryId,
    async resolveAuth(snapshot, endpoint) {
      requireThat(stage === 'entered' && snapshot === connection && endpoint === baseURL);
      stage = 'reading';
      const active = verify();
      // Direct, version-specific access. Never call resolveCredentialRef:
      // service absence there would select the launch environment.
      const hit = await active.resolve(grant.ref);
      verify();
      requireThat(hit?.source === grant.ref && typeof hit.value === 'string');
      const normalized = normalizeApiKey(hit.value);
      requireThat(normalized.ok);
      stage = 'ready';
      return { headers: { 'x-api-key': normalized.value }, revoked: grant.signal };
    },
    async prepareExtensions(identity) {
      requireThat(stage === 'ready' && identity.hostname === 'api.deepseek.com' &&
        isDeepStrictEqual(identity.body, expectedBody));
      verifyWire(identity);
      stage = 'serialized';
      return { fields: {}, async accept() {} };
    },
    // In 0.3.0-rc.1 this runs synchronously in the fetch argument list.
    // Even an internal second Messages attempt cannot reuse this admission.
    resolveHeaders(identity) {
      requireThat(stage === 'serialized');
      verifyWire(identity);
      stage = 'spent';
      state.attempted = true;
      return {};
    },
  });
  class ProbeAdapter extends LlmAdapter {
    providerRetryPolicy() { return connection.retryPolicy; }
    async resolveModel(p, m, signal) {
      requireThat(provider === p && model === m && signal === grant.signal);
      grant.check();
      return transport.resolveModel(p, m, signal);
    }
    async *stream(received) {
      try {
        requireThat(stage === 'approved');
        stage = 'entered';
        options = received;
        verify();
        yield* transport.stream(received);
      } catch {
        // Do not expose a provider response or credentials exception.
        throw new LlmError('Shared check unavailable', 'AUTH');
      }
    }
  }
  return new ProbeAdapter();
}

export async function* dispatch(grant, source, state) {
  consume(grant, source);
  const isolated = new Context();
  try {
    await isolated.plugin(LlmRuntime);
    grant.check();
    const llm = isolated.get('llm');
    llm.registerAdapter([provider], adapterFor(grant, state));
    const call = await llm.prepareCall(controls, grant.signal);
    grant.check();
    let reply = '', started = false;
    for await (const chunk of call.stream(request(grant))) {
      grant.check();
      requireThat(state.attempted);
      if (chunk.type === 'block-start') {
        requireThat(!started && chunk.blockType === 'text');
        started = true;
        yield Object.freeze({ status: 'receiving' });
      } else if (chunk.type === 'text-delta') {
        requireThat(started && chunk.text.length <= 2);
        reply += chunk.text;
        requireThat('OK'.startsWith(reply));
      } else if (chunk.type === 'finish') {
        requireThat(chunk.reason.kind === 'stop' && reply === 'OK');
        state.confirmed = true;
        return;
      } else {
        requireThat(chunk.type === 'usage' || chunk.type === 'block-end');
      }
    }
  } finally {
    await isolated.fiber.dispose();
  }
}
