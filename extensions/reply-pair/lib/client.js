window.__ModuleLoader__.load({ id: "tobkiri-reply-pair", factory(require) { const module = { exports: {} };
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client.jsx
var client_exports = {};
__export(client_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(client_exports);
var import_react = __toESM(require("react"), 1);

// src/pair.js
var uuid = (value) => typeof value === "string" && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(value);
var unknown = Object.freeze({ status: "unknown" });
var only = (list) => list.length === 1 ? list[0] : void 0;
var text = (block) => block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0;
var append = (e) => e.surfaceOp === "append" && e.sourceEventSeqs === void 0;
var next = (e) => e.type === "agent/inbox/spliced" && e.data.target === "next-turn";
var fields = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
var limited = 256;
function owner(message) {
  return message?.role === "user" && uuid(message.id) && fields(message, ["id", "role", "source", "content"]) && message.source?.kind === "user" && uuid(message.source.rpcId) && fields(message.source, ["kind", "rpcId", "clientTimeZone"]) && (message.source.clientTimeZone === void 0 || typeof message.source.clientTimeZone === "string") && message.content.length === 1 && text(message.content[0]) && fields(message.content[0], ["type", "text"]);
}
function match(events, messageId) {
  if (!uuid(messageId) || events.length < 4 || events.length > limited) return unknown;
  const [admitted, begin, claim] = events;
  if (!Number.isSafeInteger(admitted.seq) || admitted.seq < 0 || events.some((e, i) => e.seq !== admitted.seq + i)) return unknown;
  if (!next(admitted) || admitted.data.start !== 0 || admitted.data.removedCount !== void 0 || admitted.data.outcome !== void 0 || begin.type !== "turn/start" || !next(claim) || claim.data.start !== 0 || claim.data.removedCount !== 1 || claim.data.outcome !== void 0 || claim.data.inserted.length !== 0) return unknown;
  const queued = only(admitted.data.inserted);
  const turn = begin.data.turn;
  if (!Number.isSafeInteger(turn) || turn < 1 || queued?.id !== messageId || !owner(queued)) return unknown;
  let step = 0, open2 = false, seen = false, emitted = false, answer;
  for (let i = 3; i < events.length; i++) {
    const event = events[i];
    const { type, data, seq } = event;
    if (type === "turn/start" || type === "session/end-seed" || type === "agent/inbox/spliced") return unknown;
    if (type === "turn/end") {
      if (i !== events.length - 1 || data.turn !== turn || !seen) return unknown;
      if (data.reason.kind !== "completed") return { status: "not-completed" };
      if (open2 || !answer) return unknown;
      const final = answer.data.message;
      const last = answer.data.stream.at(-1);
      if (final?.role !== "assistant" || final.source?.kind !== "model" || !uuid(final.id) || final.id === messageId || !final.content.some(text) || final.content.some((b) => b.type !== "text" && b.type !== "reasoning") || last?.type !== "chunk" || last.chunk.type !== "finish" || last.chunk.reason.kind !== "stop" || events.some((e) => e !== answer && e.type === "assistant/message" && e.data.message.id === final.id)) return unknown;
      return { status: "matched", turn, startSeq: begin.seq, endSeq: seq, answerSeq: answer.seq, answerId: final.id };
    }
    if (type === "step/start") {
      if (open2 || data.turn !== turn || data.step !== step + 1) return unknown;
      step++;
      open2 = true;
      emitted = false;
      answer = void 0;
    } else if (type === "step/end") {
      if (!open2 || data.turn !== turn || data.step !== step) return unknown;
      open2 = false;
    } else if (type === "user/message") {
      if (!open2 || emitted || !append(event)) return unknown;
      if (data.id === messageId) {
        if (seen || step !== 1 || !owner(data) || data.source.rpcId !== queued.source.rpcId || data.source.clientTimeZone !== queued.source.clientTimeZone || data.content[0].text !== queued.content[0].text) return unknown;
        seen = true;
      } else if (data.source?.kind !== "runtime-context" || data.source.rpcId !== void 0) return unknown;
    } else if (type === "assistant/message") {
      if (!open2 || !seen || emitted || !append(event) || data.interrupted !== void 0 || data.turn !== turn || data.step !== step) return unknown;
      emitted = true;
      answer = event;
    } else if (type === "assistant/attempt" || type === "tool/call" || type === "tool/result") {
      if (!open2 || data.turn !== turn || data.step !== step) return unknown;
      answer = void 0;
    }
  }
  return unknown;
}
function closing(turn, seq, pair) {
  if (pair?.status !== "matched" || turn.status !== "closed" || turn.turn !== pair.turn || turn.start?.seq !== pair.startSeq || turn.end?.seq !== pair.endSeq || turn.end?.data.reason.kind !== "completed" || seq !== pair.answerSeq) return false;
  const tail = turn.data.get("turn-tail");
  const final = tail?.closing?.finalNode;
  return tail?.branchUnavailable === false && tail.closing?.status === "settled" && final?.messageId === pair.answerId && final.seq === seq && !final.interrupted;
}
function inspect(window2, nodes, messageId) {
  try {
    if (!uuid(messageId)) return unknown;
    const inputs = nodes.values().filter((n) => n.kind === "user" && n.data.messageId === messageId);
    const row = only(inputs);
    if (row?.visibility !== "visible" || row.location?.kind !== "step" || row.location.step.step !== 1) return unknown;
    const turn = row.location.turn;
    const start = turn.start?.seq, end = turn.end?.seq;
    if (turn.status !== "closed" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end <= start || end - start + 2 > limited || !Number.isSafeInteger(row.data.seq) || row.data.seq <= start || row.data.seq >= end) return unknown;
    const entries = window2.entries;
    const offset = entries[0]?.event.seq;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= start || end - offset >= entries.length) return unknown;
    const events = [];
    for (let seq = start - 1; seq <= end; seq++) {
      const entry = entries[seq - offset];
      if (entry?.type !== "event" || entry.event.seq !== seq) return unknown;
      events.push(entry.event);
    }
    const input = events[row.data.seq - start + 1];
    if (input.type !== "user/message" || input.data.id !== messageId || row.data.source.kind !== "user" || row.data.source.principal !== void 0 || input.data.source.rpcId !== row.data.source.rpcId || row.data.content.length !== 1 || row.data.content[0].type !== "text" || input.data.content[0].text !== row.data.content[0].text) return unknown;
    const pair = match(events, messageId);
    return pair.status !== "matched" || closing(turn, pair.answerSeq, pair) ? pair : unknown;
  } catch {
    return unknown;
  }
}

// src/view.js
function selected(list, workspaces, id) {
  if (list.phase !== "ready" || workspaces.phase !== "ready" || workspaces.state !== "idle" || workspaces.error !== null || !list.ids.includes(id) || workspaces.archivedSessionIds.includes(id)) return;
  const [row, extra] = Object.values(list.byId).filter((item) => item.retainedBy.mainView > 0);
  if (extra || !row || list.byId[id] !== row || row.id !== id || row.retainedBy.mainView !== 1 || row.blank !== false || row.parentId !== void 0 || row.origin !== void 0 || row.formatStatus !== "current") return;
  const [area, other] = workspaces.items.filter((item) => item.sessionIds.includes(id));
  if (other || !area?.workspaceId || !area.path || area.path !== row.cwd) return;
  return area.workspaceId;
}
function open(snapshot, id) {
  return snapshot.sessionId === id && snapshot.openState === "open" && snapshot.openError === null && snapshot.subagent === null && snapshot.removed === false && snapshot.blank === false && snapshot.loadingOlder === false && snapshot.historyLoadStatus === "idle";
}
function owner2(frame) {
  return frame?.type === "baseline" && frame.owner === true && Object.keys(frame).length === 2;
}
function connected(scope, page) {
  return owner2(page.baseline) && page.baseline === globalThis.__DSH_REMOTE_ACCESS__ && scope.connection.isLoopback === true && scope.remote.$host.isLoopback === true && scope.connection.interactions === "answer" && scope.connection.state.getSnapshot() === "connected" && scope.connection.generation.getSnapshot()?.id === 1;
}
function current(scope, page, grant) {
  if (grant?.allowed !== true || !page.active() || !connected(scope, page)) return;
  const { sessionId, workspaceId } = grant;
  if (!workspaceId || selected(scope.sessions.list.getSnapshot(), scope.workspaces.list.getSnapshot(), sessionId) !== workspaceId) return;
  const binding = scope.sessions.binding(sessionId);
  if (!binding || binding !== grant.binding?.deref() || binding.sessionId !== sessionId || !open(binding.session.getSnapshot(), sessionId)) return;
  const window2 = binding.eventSource.getSnapshot();
  if (!Number.isSafeInteger(window2.revision) || window2.revision < 1) return;
  return { binding, window: window2 };
}

// src/client.jsx
var button = {
  background: "transparent",
  color: "inherit",
  border: "1px solid #8294ab78",
  padding: "2px 7px",
  borderRadius: 7,
  font: "inherit",
  fontSize: 12,
  cursor: "pointer",
  whiteSpace: "nowrap"
};
var marked = { ...button, background: "#13866e22", borderColor: "#13866e99" };
var ttl = 15e3;
var local = () => window.top === window && window.isSecureContext && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
var active = () => local() && document.visibilityState === "visible" && document.hasFocus();
var inject = [];
function apply(ctx) {
  const page = { baseline: globalThis.__DSH_REMOTE_ACCESS__, active };
  if (!local() || !owner2(page.baseline)) return;
  ctx.inject(["slots", "sessions", "workspaces", "connection", "remote"], (scope) => {
    let state = { grant: null, pair: null };
    let timer;
    const listeners = /* @__PURE__ */ new Set();
    const subscribe = (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    };
    const useView = () => (0, import_react.useSyncExternalStore)(subscribe, () => state);
    function set(grant, pair = null) {
      clearTimeout(timer);
      state = { grant, pair };
      for (const listener of listeners) listener();
    }
    function clear() {
      if (state.pair) set(state.grant);
    }
    function valid(grant, pair) {
      if (grant !== state.grant || !pair || performance.now() >= pair.expires) return false;
      const view = current(scope, page, grant);
      return !!view && view.window.revision === pair.revision;
    }
    function watch() {
      if (!state.pair) return;
      if (!valid(state.grant, state.pair)) {
        clear();
        return;
      }
      timer = setTimeout(watch, Math.min(250, state.pair.expires - performance.now()));
    }
    function choose(grant, messageId, nodes) {
      if (grant !== state.grant) return;
      const view = current(scope, page, grant);
      if (!view) return clear();
      const pair = {
        ...inspect(view.window, nodes, messageId),
        messageId,
        revision: view.window.revision,
        expires: performance.now() + ttl
      };
      if (!valid(grant, pair)) return clear();
      set(grant, pair);
      watch();
    }
    scope.effect(() => {
      document.addEventListener("visibilitychange", clear);
      window.addEventListener("blur", clear);
      window.addEventListener("pagehide", clear);
      return () => {
        document.removeEventListener("visibilitychange", clear);
        window.removeEventListener("blur", clear);
        window.removeEventListener("pagehide", clear);
        set(null);
      };
    });
    function Action({ sessionId, messageId, useChat }) {
      const nodes = useChat((c) => c.nodes);
      const { grant, pair } = useView();
      (0, import_react.useLayoutEffect)(() => () => {
        if (state.grant?.sessionId === sessionId && state.pair?.messageId === messageId) clear();
      }, [sessionId, messageId, nodes]);
      if (grant?.sessionId !== sessionId || !grant.allowed || !connected(scope, page)) return null;
      const chosen = pair?.messageId === messageId;
      return /* @__PURE__ */ import_react.default.createElement(
        "button",
        {
          type: "button",
          "aria-label": "\u3053\u306E\u5165\u529B\u3078\u306E\u56DE\u7B54\u3092\u7167\u5408",
          title: "\u8868\u793A\u4E2D\u306E\u4F1A\u8A71\u306E\u7BC4\u56F2\u3067\u7167\u5408\uFF0815\u79D2\u9593\uFF09",
          style: chosen ? marked : button,
          "aria-pressed": chosen,
          onClick: (event) => {
            if (event.isTrusted) choose(grant, messageId, nodes);
          }
        },
        chosen ? "\u9078\u629E\u4E2D" : "\u56DE\u7B54\u7167\u5408"
      );
    }
    function Tail({ sessionId, turn, seq }) {
      const { grant, pair } = useView();
      if (grant?.sessionId !== sessionId || !closing(turn, seq, pair) || !valid(grant, pair)) return null;
      return /* @__PURE__ */ import_react.default.createElement("div", { style: { ...marked, padding: "5px 9px", cursor: "auto", width: "fit-content" } }, "\u9078\u629E\u3057\u305F\u5165\u529B\u3078\u306E\u56DE\u7B54 \xB7 \u7B2C", pair.turn, "\u30BF\u30FC\u30F3");
    }
    function Grant({ props, workspaceId }) {
      const { sessionId, useAccess, useWorkspaceAccess } = props;
      const history = useAccess("session/page");
      const follow = useAccess("session/follow");
      const prompt = useAccess("session/prompt");
      const space = useWorkspaceAccess(workspaceId, "workspace/follow");
      const allowed = [history, follow, prompt, space].every((value) => value === true);
      const { grant, pair } = useView();
      const binding = allowed ? scope.sessions.binding(sessionId) : void 0;
      (0, import_react.useLayoutEffect)(() => {
        if (!binding || !allowed) return;
        const own = { sessionId, workspaceId, allowed, binding: new WeakRef(binding) };
        set(own);
        return () => {
          if (state.grant === own) set(null);
        };
      }, [sessionId, workspaceId, allowed, binding]);
      if (!allowed || grant?.sessionId !== sessionId || !valid(grant, pair)) return null;
      return /* @__PURE__ */ import_react.default.createElement("section", { "aria-label": "\u56DE\u7B54\u306E\u7167\u5408", style: {
        display: "flex",
        flexWrap: "wrap",
        gap: 7,
        alignItems: "center",
        marginInline: "clamp(8px, 4%, 32px)",
        padding: "8px 12px",
        border: "1px solid #8294ab55",
        borderRadius: 12,
        fontSize: 13,
        lineHeight: 1.5
      } }, /* @__PURE__ */ import_react.default.createElement("div", { style: { flex: "1 1 240px" } }, /* @__PURE__ */ import_react.default.createElement("div", { role: "status" }, pair.status === "matched" ? "\u8AAD\u307F\u8FBC\u307F\u6E08\u307F\u306E\u7B2C" + pair.turn + "\u30BF\u30FC\u30F3\u3067\u56DE\u7B54\u304C\u4E00\u81F4\u3057\u307E\u3057\u305F\u3002" : pair.status === "not-completed" ? "\u3053\u306E\u30BF\u30FC\u30F3\u306F\u6B63\u5E38\u306B\u5B8C\u4E86\u3057\u3066\u3044\u307E\u305B\u3093\u3002" : "\u8868\u793A\u4E2D\u306E\u8A18\u9332\u3060\u3051\u3067\u306F\u5165\u529B\u3068\u56DE\u7B54\u3092\u4E00\u5BFE\u4E00\u3067\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002"), /* @__PURE__ */ import_react.default.createElement("small", null, "15\u79D2\u9593\u306E\u8868\u793A\u306E\u307F\u3002\u9001\u4FE1\u30FB\u518D\u751F\u3084\u51E6\u7406\u306E\u505C\u6B62\u306F\u884C\u3044\u307E\u305B\u3093\u3002")), /* @__PURE__ */ import_react.default.createElement("button", { type: "button", style: button, onClick: clear }, "\u7167\u5408\u3092\u89E3\u9664"));
    }
    function Dock(props) {
      const { useSessions, useWorkspaces, useSession, sessionId } = props;
      const workspaceId = selected(useSessions((s) => s), useWorkspaces((s) => s), sessionId);
      const ready = useSession((s) => open(s, sessionId));
      return ready && workspaceId ? /* @__PURE__ */ import_react.default.createElement(Grant, { props, workspaceId }) : null;
    }
    for (const [name, Component] of [
      ["conversation.chat.user-actions", Action],
      ["conversation.chat.turnTail", Tail],
      ["conversation.input.dock", Dock]
    ]) {
      scope.slots.inject(name, () => scope.slots.register({ name, id: "tobkiri-reply-pair", order: 109 }, Component));
    }
  });
}
return module.exports; } });
