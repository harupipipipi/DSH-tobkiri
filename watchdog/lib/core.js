/**
 * Pure pieces of the watchdog: no dsh services, no files, no clock. Everything
 * here is string or plain-object in, string or plain-object out, so the tests
 * can hold it without a running dsh.
 *
 * - `looksLikeCorrection` — the cheap first look at a user message, so not
 *   every "ok, thanks" costs a model call.
 * - `renderTurn` — one finished turn as text a reviewer model can read.
 * - `learnRequest` / `reviewRequest` — the two model prompts.
 * - `parseJson` — the model's answer, tolerating fences and chatter around it.
 * - `followupText` — what is sent back into the session when a lesson is broken.
 */

/**
 * Words people use when they tell an agent off or correct it, in the languages
 * dsh ships locales for. A hit only means "worth asking the model"; the model
 * makes the call. Lowercased before matching.
 */
export const CORRECTION_MARKERS = [
  // 日本語
  '違う', 'ちがう', '違います', '違うよ', 'じゃない', 'ではない', 'なんで', 'なぜ', '何で',
  'だめ', 'ダメ', '駄目', 'やめて', '止めて', 'やめろ', '勝手に', '言った', '言ってる', '言ったよね',
  '指示', '何度', '二度と', 'しないで', 'するな', 'しないこと', '間違', 'ミス', 'ちゃんと',
  '守って', '無視', '余計', 'いらない', '不要', '困る', 'おかしい', '直して', '戻して',
  'してはいけない', 'してはだめ', '禁止', 'また同じ', 'またか', '前にも', '前も',
  // English
  'wrong', "don't", 'do not', 'dont ', 'stop ', 'never', 'did it again', 'once again', 'told you',
  'i said', 'same mistake', 'mistake', 'why did you', 'why would you', 'should not', "shouldn't", 'not what i',
  'revert', 'undo', 'please always', 'always ', 'must not', "mustn't", 'no need to', 'unnecessary',
  // 中文
  '不对', '错了', '错误', '为什么', '说过', '别再', '不要', '不准', '又是', '再次',
];

/**
 * Whether a user message is worth a model call to decide if it is a correction.
 *
 * @param {string} text - the user's message.
 * @param {'keywords' | 'all'} mode - `all` sends every message to the model.
 */
export function looksLikeCorrection(text, mode = 'keywords') {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (mode === 'all') return true;
  const lower = trimmed.toLowerCase();
  return CORRECTION_MARKERS.some((marker) => lower.includes(marker));
}

/** Cut a string to `max` characters, marking the cut. */
export function clip(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  if (max <= 1) return value.slice(0, max);
  return value.slice(0, max - 1) + '…';
}

/**
 * Keep the head and the tail of something too long, since a turn's request is
 * at the top and its outcome at the bottom.
 */
export function clipMiddle(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const marker = '\n…(中略)…\n';
  const room = Math.max(0, max - marker.length);
  const head = Math.ceil(room * 0.4);
  const tail = room - head;
  return value.slice(0, head) + marker + value.slice(value.length - tail);
}

/** The visible text of a message's content blocks, reasoning left out. */
export function textOf(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/** A fresh, empty record of one turn. */
export function emptyTurn() {
  return { user: [], assistant: [], tools: [], byWatchdog: false };
}

/** Whether a turn record has anything the agent did in it. */
export function hasActivity(turn) {
  return Boolean(turn && (turn.assistant.length > 0 || turn.tools.length > 0));
}

/**
 * One turn as plain text, in the order a person would read it: what was
 * asked, what the agent ran, and what it said.
 *
 * @param {{ user: string[], assistant: string[], tools: { name: string, arguments: string }[] }} turn
 * @param {{ maxChars?: number, maxToolChars?: number }} [limits]
 */
export function renderTurn(turn, limits = {}) {
  const maxChars = limits.maxChars ?? 24000;
  const maxToolChars = limits.maxToolChars ?? 600;
  const parts = [];

  parts.push('### User request(s) in this turn');
  parts.push(turn.user.length ? turn.user.map((text) => clip(text, 4000)).join('\n---\n') : '(none)');

  parts.push('### Tool calls the agent made, in order');
  if (turn.tools.length) {
    turn.tools.forEach((call, index) => {
      parts.push(`${index + 1}. ${call.name} ${clip(call.arguments, maxToolChars)}`);
    });
  } else {
    parts.push('(none)');
  }

  parts.push('### What the agent wrote');
  parts.push(turn.assistant.length ? turn.assistant.join('\n---\n') : '(nothing)');

  return clipMiddle(parts.join('\n'), maxChars);
}

/** The system prompt for deciding whether a user message is a correction. */
export const LEARN_SYSTEM = [
  'You watch a coding agent on behalf of its user. You are shown what the agent just did and the',
  "user's next message. Decide whether that message corrects, scolds or warns the agent about its",
  'own behaviour in a way that states a reusable rule — something the agent could get wrong again',
  'in a later task (for example: "don\'t push without asking", "you ignored the lint errors again",',
  '"use pnpm, not npm", "why did you delete the tests?").',
  '',
  'NOT a correction: a new task, a follow-up request, a change of mind about requirements, a',
  'question, thanks, or feedback that only applies to this one moment and states no rule.',
  '',
  'If it matches a lesson that is already recorded (listed below), return that lesson\'s id in',
  '"duplicateOf" instead of writing a new rule.',
  '',
  'Answer with ONE JSON object and nothing else:',
  '{"correction": boolean,',
  ' "duplicateOf": string | null,',
  ' "quote": string,  // the part of the user\'s message that is the correction, copied character for character; leave out any new request or unrelated instruction in the same message',
  ' "rule": string,   // the rule the agent must follow, one sentence, in the user\'s language',
  ' "check": string,  // what to look for in a finished turn to tell the rule was broken, concrete, in the user\'s language',
  ' "scope": "workspace" | "global"  // "global" only if the rule is clearly not about this project',
  '}',
  'When "correction" is false the other fields may be empty.',
].join('\n');

/**
 * The model input for `LEARN_SYSTEM`.
 *
 * @param {string} turnText - `renderTurn` of what came before the message.
 * @param {string} message - the user's message.
 * @param {{ id: string, rule: string }[]} lessons - lessons already recorded.
 */
export function learnRequest(turnText, message, lessons) {
  const known = lessons.length
    ? lessons.map((lesson) => `- [${lesson.id}] ${lesson.rule}`).join('\n')
    : '(none)';
  return [
    '## Lessons already recorded',
    known,
    '',
    '## What the agent did before the message',
    turnText || '(nothing recorded)',
    '',
    "## The user's message",
    message,
  ].join('\n');
}

/** The system prompt for reviewing a finished turn against the lessons. */
export const REVIEW_SYSTEM = [
  'You review a coding agent\'s finished turn for one thing only: did it repeat a mistake its user',
  'has already corrected? You are given the lessons (each one a rule the user stated after an',
  'earlier mistake, with what to check) and a transcript of the turn that just finished.',
  '',
  'Report a lesson only when the transcript shows clear evidence that the agent broke that rule in',
  'THIS turn. Do not report a lesson because it is merely relevant, because the agent might break',
  'it later, or because the transcript does not show it was followed. When in doubt, do not report.',
  '',
  'Answer with ONE JSON object and nothing else:',
  '{"violations": [{"id": string, "evidence": string}]}',
  '"evidence" quotes or names the exact action or sentence that broke the rule, briefly, in the',
  "lesson's language. An empty list means no lesson was broken.",
].join('\n');

/**
 * The model input for `REVIEW_SYSTEM`.
 *
 * @param {{ id: string, rule: string, check?: string }[]} lessons
 * @param {string} turnText - `renderTurn` of the finished turn.
 */
export function reviewRequest(lessons, turnText) {
  const list = lessons
    .map((lesson) => {
      const check = lesson.check ? `\n  check: ${lesson.check}` : '';
      return `- id: ${lesson.id}\n  rule: ${lesson.rule}${check}`;
    })
    .join('\n');
  return ['## Lessons', list, '', '## The finished turn', turnText].join('\n');
}

/**
 * The first JSON object in a model's answer.
 *
 * Models wrap JSON in code fences, put a sentence before it, or both. This
 * takes the first balanced `{…}` that parses, and null when there is none.
 */
export function parseJson(text) {
  if (typeof text !== 'string') return null;
  const source = text.replace(/```(?:json)?/gi, '');
  for (let start = source.indexOf('{'); start !== -1; start = source.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < source.length; index++) {
      const char = source[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth++;
      else if (char === '}') {
        depth--;
        if (depth === 0) {
          try {
            const value = JSON.parse(source.slice(start, index + 1));
            if (value && typeof value === 'object' && !Array.isArray(value)) return value;
          } catch {
            // Not this one; try the next opening brace.
          }
          break;
        }
      }
    }
  }
  return null;
}

/**
 * What a learn answer says, normalized. Null when it is not a usable lesson.
 *
 * @param {unknown} answer - `parseJson` of the model's answer.
 * @param {Set<string>} knownIds - ids of the lessons that were shown.
 * @returns {{ duplicateOf: string } | { rule: string, check: string, scope: 'workspace' | 'global', quote?: string } | null}
 */
export function readLearnAnswer(answer, knownIds) {
  if (!answer || answer.correction !== true) return null;
  if (typeof answer.duplicateOf === 'string' && knownIds.has(answer.duplicateOf)) {
    return { duplicateOf: answer.duplicateOf };
  }
  const rule = typeof answer.rule === 'string' ? answer.rule.trim() : '';
  if (!rule) return null;
  const check = typeof answer.check === 'string' ? answer.check.trim() : '';
  const scope = answer.scope === 'global' ? 'global' : 'workspace';
  const quote = typeof answer.quote === 'string' ? answer.quote.trim() : '';
  return { rule: clip(rule, 500), check: clip(check, 1000), scope, ...(quote ? { quote } : {}) };
}

/**
 * What to keep as the words sent back: the correction itself, verbatim.
 *
 * A message that scolds and then asks for something new — "why did you delete
 * the tests? put them back, and update the README" — must not be replayed
 * whole later, or the README task runs again. The learner names the
 * correction's span; it is used only when it really is a piece of what the user
 * typed, so the words sent back are always the user's own.
 *
 * @param {string} message - the user's whole message.
 * @param {string | undefined} quote - the learner's `quote`.
 */
export function correctionWords(message, quote) {
  const text = String(message ?? '').trim();
  const span = typeof quote === 'string' ? quote.trim() : '';
  if (span && text.includes(span)) return span;
  return text;
}

/**
 * The broken lessons a review answer names, in lesson order, each once.
 *
 * @param {unknown} answer - `parseJson` of the model's answer.
 * @param {{ id: string }[]} lessons - the lessons that were shown.
 * @returns {{ lesson: object, evidence: string }[]}
 */
export function readReviewAnswer(answer, lessons) {
  if (!answer || !Array.isArray(answer.violations)) return [];
  const evidence = new Map();
  for (const item of answer.violations) {
    if (!item || typeof item.id !== 'string') continue;
    if (!evidence.has(item.id)) {
      evidence.set(item.id, typeof item.evidence === 'string' ? clip(item.evidence.trim(), 500) : '');
    }
  }
  return lessons
    .filter((lesson) => evidence.has(lesson.id))
    .map((lesson) => ({ lesson, evidence: evidence.get(lesson.id) }));
}

/**
 * The message sent back into the session for the broken lessons.
 *
 * `verbatim` is the user's own correction, word for word — the same prompt
 * they typed the first time. More than one broken lesson are sent as one
 * message, separated by a blank line, so the agent gets one turn to fix them
 * all rather than a queue of turns.
 *
 * `annotated` adds a header saying this was sent automatically, and under each
 * original correction the evidence the reviewer found.
 *
 * @param {{ lesson: { prompt: string, rule: string }, evidence: string }[]} hits
 * @param {'verbatim' | 'annotated'} format
 */
export function followupText(hits, format = 'verbatim') {
  if (format !== 'annotated') {
    return hits.map((hit) => hit.lesson.prompt.trim()).join('\n\n');
  }
  const lines = ['【監視エージェント】以前ユーザーから指摘されたのと同じミスが見つかりました。もう一度指摘します。'];
  for (const hit of hits) {
    lines.push('');
    lines.push(hit.lesson.prompt.trim());
    if (hit.evidence) lines.push(`（今回の該当箇所: ${hit.evidence}）`);
  }
  return lines.join('\n');
}

/**
 * The last turn with agent activity in a session's event log, rebuilt the way
 * the live listener would have recorded it.
 *
 * For a correction that arrives right after dsh restarted: the live record of
 * the turn it is about went with the old process, and the log still has it.
 *
 * @param {readonly { type: string, data: any }[]} events
 */
export function lastTurnFromEvents(events) {
  if (!Array.isArray(events)) return null;
  let turn = null;
  let last = null;
  for (const event of events) {
    if (!event) continue;
    switch (event.type) {
      case 'turn/start':
        turn = emptyTurn();
        break;
      case 'user/message':
        if (turn && event.data?.source?.kind === 'user') {
          const text = textOf(event.data.content);
          if (text) turn.user.push(text);
        }
        break;
      case 'assistant/message':
        if (turn) {
          const text = textOf(event.data?.message?.content);
          if (text) turn.assistant.push(text);
        }
        break;
      case 'tool/call':
        if (turn) turn.tools.push({ name: String(event.data?.name ?? ''), arguments: String(event.data?.arguments ?? '') });
        break;
      case 'turn/end':
        if (turn && hasActivity(turn)) last = turn;
        turn = null;
        break;
      default:
        break;
    }
  }
  return last;
}
