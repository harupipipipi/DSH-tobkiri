/**
 * Tobkiri watchdog: a monitor agent that remembers what the user told the
 * coding agent off for, and says it again when the agent repeats the mistake.
 *
 * Two jobs, both on dsh's host and both through dsh's own services — no page
 * scraping, no second process:
 *
 * 1. **Learning.** Every message the user types is a candidate. One that looks
 *    like a correction (`looksLikeCorrection`) goes to the model together with
 *    what the agent had just done, and the model decides whether it states a
 *    rule the agent could break again. If it does, the rule is stored with the
 *    user's own words (`store.js`).
 *
 * 2. **Reviewing.** When a turn finishes normally (`turn/end` with
 *    `completed`), the turn — what was asked, every tool call, what the agent
 *    wrote — goes to the model with the lessons for that workspace. A lesson the
 *    model finds broken is sent back into the same session as an ordinary
 *    follow-up, in the user's original words, so the agent gets the same
 *    correction the user gave it last time.
 *
 * ## What keeps it from running away
 *
 * - Only sessions the user drives: subagent sessions are ignored outright.
 * - At most `maxAutoPrompts` (default 2) automatic follow-ups in a row; any
 *   message the user types resets the count.
 * - Nothing is sent if the user got there first: the agent must still be idle
 *   with nothing queued, and no user message may have arrived since the turn
 *   being reviewed ended.
 * - A turn that was aborted, failed or stopped on max tokens is not reviewed.
 * - Every model call has a deadline and is aborted when the plugin unloads.
 *
 * ## The entry waits for nothing
 *
 * `inject` is empty and `agents` / `llm` are waited for one scope down, the
 * same way and for the same reason as the desktop signal plugin
 * (`plugin/lib/client.js`): an entry still pending on a service can fail dsh's
 * boot, and a watchdog is not worth that.
 */

import { randomUUID } from 'node:crypto';

import {
  LEARN_SYSTEM,
  REVIEW_SYSTEM,
  correctionWords,
  emptyTurn,
  followupText,
  hasActivity,
  lastTurnFromEvents,
  learnRequest,
  looksLikeCorrection,
  parseJson,
  readLearnAnswer,
  readReviewAnswer,
  renderTurn,
  reviewRequest,
  textOf,
} from './core.js';
import { createStore, defaultPath } from './store.js';

export const name = 'tobkiri-watchdog';

/** Nothing; see above. */
export const inject = [];

/** What `purpose` the model requests carry, for logs and request routing. */
export const PURPOSE = 'tobkiri-watchdog';

/** Defaults for every option the patch row can set. */
export const DEFAULTS = Object.freeze({
  /** Master switch. */
  enabled: true,
  /** Learn new lessons from the user's corrections. */
  learn: true,
  /** Review finished turns and send corrections back. */
  review: true,
  /** `keywords`: only messages that look like a correction reach the model. `all`: every message does. */
  learnFilter: 'keywords',
  /** `verbatim`: the user's own words, unchanged. `annotated`: with a header and the evidence found. */
  format: 'verbatim',
  /** Automatic follow-ups in a row before the watchdog stops for that session. */
  maxAutoPrompts: 2,
  /** Model route for the watchdog's own calls; both or neither. Neither: the session's own model. */
  provider: undefined,
  model: undefined,
  /** Deadline for one model call. */
  timeoutMs: 120000,
  /** Output-token cap for one model call; reasoning models spend part of it thinking. */
  maxOutputTokens: 4096,
  /** How much of a turn the reviewer is shown. */
  maxTranscriptChars: 24000,
  /** Where lessons are kept; default `$DSH_HOME/tobkiri-watchdog/lessons.json`. */
  storePath: undefined,
});

/** Options with defaults filled in and nonsense rejected loudly. */
export function resolveOptions(config) {
  const options = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) };
  if ((options.provider === undefined) !== (options.model === undefined)) {
    throw new Error('tobkiri-watchdog: provider and model must be set together');
  }
  if (!['keywords', 'all'].includes(options.learnFilter)) {
    throw new Error(`tobkiri-watchdog: learnFilter must be "keywords" or "all", not ${JSON.stringify(options.learnFilter)}`);
  }
  if (!['verbatim', 'annotated'].includes(options.format)) {
    throw new Error(`tobkiri-watchdog: format must be "verbatim" or "annotated", not ${JSON.stringify(options.format)}`);
  }
  for (const key of ['maxAutoPrompts', 'timeoutMs', 'maxOutputTokens', 'maxTranscriptChars']) {
    if (!Number.isInteger(options[key]) || options[key] < 0) {
      throw new Error(`tobkiri-watchdog: ${key} must be a non-negative integer`);
    }
  }
  return Object.freeze(options);
}

/** Human-readable thrown values for logs. */
function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

/** A frozen user-role message, the shape `createUserMessage` in dsh-llm builds. */
function message(text, source) {
  const value = { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source };
  Object.freeze(value.content[0]);
  Object.freeze(value.content);
  Object.freeze(source);
  return Object.freeze(value);
}

/**
 * The watchdog itself, with its services handed in. `apply` builds one per
 * scope; the tests build one over fakes.
 *
 * @param {object} deps
 * @param {{ get(id: string): any, withoutInitiator?<T>(op: () => T): T }} deps.agents
 * @param {{ stream(options: object): AsyncIterable<any> }} deps.llm
 * @param {ReturnType<typeof createStore>} deps.store
 * @param {ReturnType<typeof resolveOptions>} deps.options
 * @param {{ info?(msg: string): void, warn?(msg: string): void }} [deps.logger]
 */
export function createWatchdog({ agents, llm, store, options, logger }) {
  /** Per-session record, by session id. */
  const states = new Map();
  /** Model calls in flight, aborted on dispose. */
  const controllers = new Set();
  /** Background work in flight, for tests and for an orderly unload. */
  const tasks = new Set();
  let disposed = false;

  const log = (level, text) => {
    try {
      logger?.[level]?.(`tobkiri-watchdog: ${text}`);
    } catch {
      // A logger that throws is not a reason to stop watching.
    }
  };

  function stateOf(session) {
    let state = states.get(session.id);
    if (!state) {
      state = {
        /** The turn being recorded. */
        turn: emptyTurn(),
        /** The last finished turn with agent activity in it. */
        last: null,
        /** Automatic follow-ups sent since the user last typed. */
        auto: 0,
        /** Ids of the follow-ups this sent, so they are not learned from. */
        ours: new Set(),
        /** Bumped on every message the user types; a review that sees it move stands down. */
        generation: 0,
      };
      states.set(session.id, state);
    }
    return state;
  }

  /** Run something in the background, logging rather than throwing. */
  function background(label, work) {
    const task = Promise.resolve()
      .then(work)
      .catch((error) => {
        if (!disposed) log('warn', `${label} failed: ${describe(error)}`);
      })
      .finally(() => tasks.delete(task));
    tasks.add(task);
    return task;
  }

  /** The model to ask: configured, or whatever the session last ran on. */
  function routeOf(session) {
    if (options.provider && options.model) return { provider: options.provider, model: options.model };
    let header;
    try {
      header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined;
    } catch {
      header = undefined;
    }
    const config = header && header.config;
    if (config && config.provider && config.model) return { provider: config.provider, model: config.model };
    return null;
  }

  /** One model call; resolves with its visible text. */
  async function ask(session, system, input) {
    const route = routeOf(session);
    if (!route) throw new Error('no model to ask: the session has not made a request yet and none is configured');
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(new Error('timed out')), options.timeoutMs);
    try {
      let text = '';
      const stream = llm.stream({
        ...route,
        system,
        messages: [message(input, { kind: PURPOSE })],
        temperature: 0,
        maxTokens: options.maxOutputTokens,
        sessionId: session.id,
        purpose: PURPOSE,
        signal: controller.signal,
      });
      for await (const chunk of stream) {
        if (!chunk) continue;
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
        if (chunk.type === 'finish' && chunk.reason
          && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
          throw new Error((chunk.reason.failure && chunk.reason.failure.message) || chunk.reason.kind);
        }
      }
      return text;
    } finally {
      clearTimeout(timer);
      controllers.delete(controller);
    }
  }

  /** Decide whether `text` is a correction of `before`, and store it if so. */
  async function learn(session, before, text) {
    const cwd = session.header && session.header.cwd;
    const known = store.relevant(cwd);
    const answer = parseJson(await ask(
      session,
      LEARN_SYSTEM,
      learnRequest(renderTurn(before, { maxChars: options.maxTranscriptChars }), text, known),
    ));
    const lesson = readLearnAnswer(answer, new Set(known.map((item) => item.id)));
    if (!lesson) return;
    if ('duplicateOf' in lesson) {
      store.seenAgain(lesson.duplicateOf);
      log('info', `correction matches lesson ${lesson.duplicateOf}; counted again`);
      return;
    }
    const { quote, ...rest } = lesson;
    const stored = store.add({ ...rest, prompt: correctionWords(text, quote), cwd, sessionId: session.id });
    log('info', `learned lesson ${stored.id}: ${stored.rule}`);
  }

  /** Review a finished turn, and send broken lessons back. */
  async function review(session, turn, state) {
    if (state.auto >= options.maxAutoPrompts) {
      log('info', `session ${session.id}: ${state.auto} automatic follow-ups in a row; waiting for the user`);
      return;
    }
    const lessons = store.relevant(session.header && session.header.cwd);
    if (lessons.length === 0) return;

    const generation = state.generation;
    const answer = parseJson(await ask(
      session,
      REVIEW_SYSTEM,
      reviewRequest(lessons, renderTurn(turn, { maxChars: options.maxTranscriptChars })),
    ));
    const hits = readReviewAnswer(answer, lessons);
    if (hits.length === 0 || disposed) return;

    // The user may have moved on while the reviewer thought.
    if (state.generation !== generation) return;
    const agent = agents.get(session.id);
    if (!agent || agent.session !== session) return;
    if (agent.status !== 'idle') return;
    const queued = agent.inbox && Array.isArray(agent.inbox.nextTurn) ? agent.inbox.nextTurn.length : 0;
    if (queued > 0) return;

    const followup = message(followupText(hits, options.format), { kind: 'user' });
    state.ours.add(followup.id);
    try {
      const send = () => agent.followup(followup);
      if (typeof agents.withoutInitiator === 'function') agents.withoutInitiator(send);
      else send();
    } catch (error) {
      state.ours.delete(followup.id);
      throw error;
    }
    state.auto += 1;
    store.hit(hits.map((hit) => hit.lesson.id));
    log('info', `session ${session.id}: repeated ${hits.map((hit) => hit.lesson.id).join(', ')}; correction sent again`);
  }

  /** Where the turn a correction is about can be found. */
  function contextFor(session, state) {
    if (hasActivity(state.turn)) return state.turn;
    if (state.last) return state.last;
    // Nothing live: dsh restarted since. The log still has it.
    try {
      if (typeof session.snapshotEvents === 'function') return lastTurnFromEvents(session.snapshotEvents());
    } catch {
      // No log to read; no context, no lesson.
    }
    return null;
  }

  /** Copy a turn record so later events do not change what a model call is reading. */
  function freezeTurn(turn) {
    return { user: [...turn.user], assistant: [...turn.assistant], tools: [...turn.tools], byWatchdog: turn.byWatchdog };
  }

  /** The `session/event` listener. */
  function onEvent(session, event) {
    if (disposed || !options.enabled || !session || !event) return;
    if (session.header && session.header.origin === 'subagent') return;
    const state = stateOf(session);

    switch (event.type) {
      case 'turn/start':
        state.turn = emptyTurn();
        return;

      case 'user/message': {
        const data = event.data;
        if (!data || !data.source || data.source.kind !== 'user') return;
        const text = textOf(data.content);
        if (state.ours.has(data.id)) {
          state.ours.delete(data.id);
          state.turn.byWatchdog = true;
          if (text) state.turn.user.push(text);
          return;
        }
        state.generation += 1;
        state.auto = 0;
        if (!text) return;
        const before = options.learn && looksLikeCorrection(text, options.learnFilter)
          ? contextFor(session, state)
          : null;
        state.turn.user.push(text);
        if (before && hasActivity(before)) {
          const snapshot = freezeTurn(before);
          background('learning', () => learn(session, snapshot, text));
        }
        return;
      }

      case 'assistant/message': {
        const text = textOf(event.data && event.data.message && event.data.message.content);
        if (text) state.turn.assistant.push(text);
        return;
      }

      case 'tool/call':
        if (event.data) {
          state.turn.tools.push({ name: String(event.data.name ?? ''), arguments: String(event.data.arguments ?? '') });
        }
        return;

      case 'turn/end': {
        const turn = state.turn;
        state.turn = emptyTurn();
        if (!hasActivity(turn)) return;
        state.last = turn;
        const reason = event.data && event.data.reason;
        if (!options.review || !reason || reason.kind !== 'completed') return;
        background('review', () => review(session, freezeTurn(turn), state));
        return;
      }

      default:
        return;
    }
  }

  return {
    onEvent,
    /** Resolves when the background work started so far has settled. */
    settled: () => Promise.all([...tasks]),
    /** Forget a session that is gone. */
    forget: (id) => states.delete(id),
    dispose() {
      disposed = true;
      for (const controller of controllers) controller.abort(new Error('watchdog unloaded'));
      controllers.clear();
      states.clear();
    },
  };
}

/**
 * The cordis entry.
 *
 * @param {any} ctx
 * @param {Partial<typeof DEFAULTS>} [config] - from the patch row's `config`.
 */
export function apply(ctx, config) {
  const options = resolveOptions(config);
  const store = createStore(options.storePath || defaultPath());

  ctx.inject(['agents', 'llm'], (scope) => {
    const watchdog = createWatchdog({
      agents: scope.agents,
      llm: scope.llm,
      store,
      options,
      logger: scope.logger || ctx.logger,
    });
    scope.on('session/event', (session, event) => watchdog.onEvent(session, event));
    scope.on('agent/disposed', (payload) => {
      const agent = payload && payload.agent;
      if (agent && agent.id) watchdog.forget(agent.id);
    });
    scope.effect(() => () => watchdog.dispose(), 'tobkiri-watchdog: abort reviews in flight');
  });
}
