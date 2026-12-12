window.__ModuleLoader__.load({ id: "tobkiri-team-attempt-ledger", factory(require) { const module = { exports: {} };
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
var plugin = "tobkiri-team-attempt-ledger";
var title = () => "Team \u8A66\u884C\u53F0\u5E33";
var css = `
.tal{height:100%;min-width:0;box-sizing:border-box;overflow:auto;padding:14px;font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.tal p{margin:.45rem 0}.tal small{display:block;opacity:.78}
.tal section,.tal article{border:1px solid #8191a750;border-radius:12px;padding:12px;margin:12px 0}
.tal article[data-phase=uncertain]{border-color:#da892c}
.tal label{display:block;margin:8px 0}
.tal :is(input,textarea,select){background:transparent;color:inherit;border:1px solid #8191a788;border-radius:7px;display:block;box-sizing:border-box;width:100%;font:inherit;padding:7px}
.tal button{border:1px solid #8191a766;border-radius:8px;background:transparent;color:inherit;cursor:pointer;padding:6px 10px;margin:5px 6px 0 0;font:inherit;font-size:13px}
.tal button:disabled{opacity:.5;cursor:default}.tal button.primary{background:#1d58a0;color:white}
.tal pre{white-space:pre-wrap;font:inherit;background:#8191a714;padding:9px;border-radius:8px}
.tal [role=status]:not(:empty){padding:8px;background:#f6ab271c;border-radius:7px;margin-top:10px}`;
async function post(body) {
  const response = await fetch("api/tobkiri-team-ledger/view", {
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    method: "POST",
    headers: { "content-type": "application/json", "x-tobkiri-team-ledger": "manual-1" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw Error((await response.json()).error);
  return response.json();
}
var phases = {
  waiting: "\u53D7\u9818\u5F85\u3061",
  active: "\u9032\u884C\u4E2D\uFF08\u624B\u52D5\uFF09",
  failed: "\u5931\u6557\u3092\u78BA\u8A8D",
  cancelled: "\u505C\u6B62\u30FB\u53D6\u6D88\u3092\u78BA\u8A8D",
  lost: "\u7D50\u679C\u4E0D\u660E",
  reported: "\u7D50\u679C\u53D7\u9818\u30FB\u6210\u5426\u672A\u691C\u8A3C"
};
var uncertain = { lost: "\u9023\u7D61\u9014\u7D76", restart: "\u518D\u8D77\u52D5\u30FB\u518D\u63A5\u7D9A", task: "\u62C5\u5F53\u30FB\u7248\u3092\u7167\u5408\u3067\u304D\u307E\u305B\u3093", expired: "\u78BA\u8A8D\u671F\u9650\u5207\u308C" };
var error = {
  changed: "\u7248\u3001\u5BFE\u8C61\u3001\u62C5\u5F53\u3001\u63A5\u7D9A\u306E\u3044\u305A\u308C\u304B\u304C\u5909\u308F\u308A\u307E\u3057\u305F\u3002",
  pending: "\u524D\u306E\u8A66\u884C\u304C\u672A\u78BA\u5B9A\u3001\u307E\u305F\u306F\u8A18\u9332\u304C\u7A7A\u3067\u3059\u3002",
  invalid: "\u540D\u524D\u30FB\u5F79\u5272\u306F\u540436\u5B57\u4EE5\u5185\u3001\u5F79\u5272\u306F\u91CD\u8907\u306A\u3057\u30678\u4EF6\u307E\u3067\u3067\u3059\u3002",
  duplicate: "\u3053\u306E\u5B9A\u7FA9\u540D\u307E\u305F\u306F\u62C5\u5F53\u30FB\u7248\u306F\u767B\u9332\u6E08\u307F\u3067\u3059\u3002",
  full: "\u53F0\u5E33\u306E\u4EF6\u6570\u4E0A\u9650\u306B\u9054\u3057\u307E\u3057\u305F\u3002",
  limit: "\u3053\u306E\u5B9A\u7FA9\u306E\u4E26\u884C\u67A0\u304C\u57CB\u307E\u3063\u3066\u3044\u307E\u3059\u3002\u307B\u304B\u306E\u4F1A\u8A71\u306E\u672A\u78BA\u8A8D\u5206\u3082\u67A0\u306B\u542B\u307F\u307E\u3059\u3002",
  uncertain: "\u4E0D\u660E\u306A\u8A66\u884C\u3067\u3059\u3002\u5B9F\u969B\u306E\u505C\u6B62\u3092\u78BA\u8A8D\u3059\u308B\u307E\u3067\u518D\u8A66\u884C\u3067\u304D\u307E\u305B\u3093\u3002"
};
var time = (ms) => new Date(ms).toLocaleString("ja-JP");
var closed = (a) => ["failed", "cancelled", "reported"].includes(a.phase);
function Trial({ item, current, step }) {
  const last = item.attempts.at(-1);
  const phase = item.reason ? "uncertain" : last.phase;
  const action = (event, text) => /* @__PURE__ */ import_react.default.createElement("button", { onClick: () => step(item, last, event) }, text);
  return /* @__PURE__ */ import_react.default.createElement("article", { "data-phase": phase }, /* @__PURE__ */ import_react.default.createElement("strong", null, item.task.id, " \xB7 \u7248", item.task.revision, " / ", item.role), /* @__PURE__ */ import_react.default.createElement("small", null, "\u8A18\u9332\u6642\u306E\u62C5\u5F53\uFF1A", item.task.ownerId), /* @__PURE__ */ import_react.default.createElement("small", null, "\u5272\u5F53 ID\uFF1A", item.id), !item.current && /* @__PURE__ */ import_react.default.createElement("small", null, "\u73FE\u5728\u306E\u62C5\u5F53\u3068\u7248\u306B\u306F\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002\u904E\u53BB\u306E\u8A18\u9332\u3067\u3059\u3002"), /* @__PURE__ */ import_react.default.createElement("p", null, "\u8A66\u884C ", item.attempts.length, " \xB7 ", item.reason ? "\u8981\u78BA\u8A8D\uFF1A" + uncertain[item.reason] : phases[phase]), /* @__PURE__ */ import_react.default.createElement("small", null, "\u8A66\u884C ID\uFF1A", last.id), !closed(last) && /* @__PURE__ */ import_react.default.createElement("small", null, "\u78BA\u8A8D\u671F\u9650\uFF1A", time(last.until), "\uFF08\u81EA\u52D5\u89E3\u653E\u306A\u3057\uFF09"), current && /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, phase === "waiting" && action("accept", "\u53D7\u9818\u3092\u8A18\u9332"), phase === "active" && action("reported", "\u7D50\u679C\u53D7\u9818\u3092\u8A18\u9332"), ["waiting", "active"].includes(phase) && /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, action("lost", "\u7D50\u679C\u4E0D\u660E\u3092\u8A18\u9332"), action("failed", "\u5931\u6557\u3092\u8A18\u9332")), !closed(last) && action("cancelled", "\u505C\u6B62\u3092\u78BA\u8A8D\u3057\u3066\u53D6\u6D88\u8A18\u9332"), ["failed", "cancelled"].includes(phase) && item.current && action("retry", "\u6B21\u306E\u8A66\u884C\u3092\u8A18\u9332")), /* @__PURE__ */ import_react.default.createElement("details", null, /* @__PURE__ */ import_react.default.createElement("summary", null, "\u8A66\u884C\u5C65\u6B74\uFF08", item.attempts.length, "\uFF09"), item.attempts.map((a, i) => /* @__PURE__ */ import_react.default.createElement("p", { key: a.id }, i + 1, ". ", a === last && item.reason ? "\u8981\u78BA\u8A8D" : phases[a.phase], /* @__PURE__ */ import_react.default.createElement("small", null, a.id), a.lostAt && /* @__PURE__ */ import_react.default.createElement("small", null, "\u7D50\u679C\u4E0D\u660E\uFF1A", time(a.lostAt)), /* @__PURE__ */ import_react.default.createElement("small", null, "\u8A18\u9332\uFF1A", time(a.created), a.accepted ? " / \u53D7\u9818\uFF1A" + time(a.accepted) : "", " / \u66F4\u65B0\uFF1A", time(a.changed))))));
}
function Panel({ sessionId, signal }) {
  const [data, set] = (0, import_react.useState)();
  const [busy, lock] = (0, import_react.useState)(false);
  const [notice, tell] = (0, import_react.useState)("");
  const [stale, invalidate] = (0, import_react.useState)(false);
  const [definition, change] = (0, import_react.useState)({ name: "", roles: "", limit: 1 });
  const [choose, pick] = (0, import_react.useState)("");
  const [task, selectTask] = (0, import_react.useState)("");
  const [role, selectRole] = (0, import_react.useState)("");
  const gate = (0, import_react.useRef)({});
  (0, import_react.useLayoutEffect)(() => () => {
    gate.current = {};
  }, []);
  async function request(op, fields = {}) {
    const owner = gate.current;
    const live = () => owner === gate.current && !signal.aborted;
    if (!live() || owner.busy || stale && op !== "list") return;
    owner.busy = true;
    lock(true);
    tell("");
    try {
      const version = op === "list" ? {} : { version: data.version, stamp: data.stamp };
      const next = await post({ op, sessionId, ...version, ...fields });
      if (!live()) return;
      set(next);
      invalidate(false);
      selectTask("");
      selectRole("");
      pick("");
      if (op === "define") change({ name: "", roles: "", limit: 1 });
      if (op !== "list") tell("\u624B\u52D5\u8A18\u9332\u3092\u4FDD\u5B58\u3057\u307E\u3057\u305F\u3002Agent \u306E\u72B6\u614B\u306F\u5909\u66F4\u3057\u3066\u3044\u307E\u305B\u3093\u3002");
    } catch (e) {
      if (live()) {
        invalidate(true);
        tell((error[e.message] || "\u3053\u306E\u4F1A\u8A71\u306E\u53F0\u5E33\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002") + " \u518D\u5B9F\u884C\u305B\u305A\u3001\u6700\u65B0\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      }
    } finally {
      if (live()) {
        owner.busy = false;
        lock(false);
      }
    }
  }
  const current = data?.runs.at(-1);
  const def = (id) => data.teams.find((t) => t.id === id);
  const available = data?.tasks.filter((task2) => !data.runs.some((r) => r.assignments.some((a) => a.task.id === task2.id && (a.task.revision === task2.revision || !closed(a.attempts.at(-1))))));
  const selected = available?.find((t) => t.id === task);
  const free = !current || current.assignments.every((a) => closed(a.attempts.at(-1)));
  const choices = data?.teams.filter((t) => !current || current.assignments.length || current.team !== t.id);
  const step = (a, trial, event) => request("step", { run: current.id, assignment: a.id, attempt: trial.id, event });
  return /* @__PURE__ */ import_react.default.createElement("div", { className: "tal", role: "region", "aria-label": title() }, /* @__PURE__ */ import_react.default.createElement("style", null, css + ".tal fieldset{min-width:0;border:0;padding:0;margin:0}.tal summary{cursor:pointer;margin:10px 0}.tal h3{font-size:16px;margin:.45em 0}"), /* @__PURE__ */ import_react.default.createElement("h3", null, "Team \u8A66\u884C\u53F0\u5E33"), /* @__PURE__ */ import_react.default.createElement("p", null, "\u624B\u52D5\u8A18\u9332\u306E\u307F\u3002\u5B9F\u969B\u306E\u5272\u5F53\u30FB\u5B9F\u884C\u30FB\u505C\u6B62\u3084\u6A29\u9650\u306E\u5909\u66F4\u306F\u3057\u307E\u305B\u3093\u3002"), /* @__PURE__ */ import_react.default.createElement("small", null, "\u3053\u306E\u4F1A\u8A71\uFF1A", sessionId), /* @__PURE__ */ import_react.default.createElement("button", { className: "primary", disabled: busy, onClick: () => request("list") }, data ? "\u6700\u65B0\u3092\u78BA\u8A8D" : "\u62C5\u5F53\u3068\u53F0\u5E33\u3092\u8868\u793A"), /* @__PURE__ */ import_react.default.createElement("div", { role: "status" }, notice), data && /* @__PURE__ */ import_react.default.createElement("fieldset", { disabled: busy || stale }, /* @__PURE__ */ import_react.default.createElement("small", null, time(data.at), " \u6642\u70B9 \xB7 \u53F0\u5E33 ", data.version), !data.enabled && /* @__PURE__ */ import_react.default.createElement("p", null, "\u3053\u306E\u4F1A\u8A71\u306E\u516C\u5F0F Team \u306F\u7121\u52B9\u3067\u3059\u3002\u65B0\u898F\u8A18\u9332\u306B\u306F\u3001\u6A19\u6E96\u753B\u9762\u3067\u306E\u6709\u52B9\u5316\u3068\u62C5\u5F53\u306E\u6307\u5B9A\u304C\u5FC5\u8981\u3067\u3059\u3002"), data.enabled && /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, /* @__PURE__ */ import_react.default.createElement("details", { open: !data.teams.length || void 0 }, /* @__PURE__ */ import_react.default.createElement("summary", null, "\u3053\u306E Workspace \u306B\u56FA\u5B9A\u306E\u5F79\u5272\u5B9A\u7FA9\u3092\u4FDD\u5B58"), /* @__PURE__ */ import_react.default.createElement("label", null, "\u5B9A\u7FA9\u540D", /* @__PURE__ */ import_react.default.createElement("input", { maxLength: 36, value: definition.name, onChange: (e) => change({ ...definition, name: e.target.value }) })), /* @__PURE__ */ import_react.default.createElement("label", null, "\u5F79\u5272\uFF08\u534A\u89D2\u30AB\u30F3\u30DE\u533A\u5207\u308A\uFF09", /* @__PURE__ */ import_react.default.createElement("input", { value: definition.roles, maxLength: 295, onChange: (e) => change({ ...definition, roles: e.target.value }) })), /* @__PURE__ */ import_react.default.createElement("label", null, "\u4E26\u884C\u67A0\uFF08\u672A\u78BA\u8A8D\u5206\u3092\u542B\u3080\uFF09", /* @__PURE__ */ import_react.default.createElement("select", { value: definition.limit, onChange: (e) => change({ ...definition, limit: Number(e.target.value) }) }, [1, 2, 3, 4, 5, 6, 7, 8].map((n) => /* @__PURE__ */ import_react.default.createElement("option", { key: n }, n)))), /* @__PURE__ */ import_react.default.createElement("button", { disabled: !definition.name || !definition.roles, onClick: () => request("define", {
    definition: { ...definition, roles: definition.roles.split(",") }
  }) }, "\u5B9A\u7FA9\u3092\u4FDD\u5B58")), Boolean(choices.length && free) && /* @__PURE__ */ import_react.default.createElement("section", null, /* @__PURE__ */ import_react.default.createElement("label", null, "\u518D\u5229\u7528\u3059\u308B\u5B9A\u7FA9", /* @__PURE__ */ import_react.default.createElement("select", { value: choose, onChange: (e) => pick(e.target.value) }, /* @__PURE__ */ import_react.default.createElement("option", { value: "" }, "\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044"), choices.map((t) => /* @__PURE__ */ import_react.default.createElement("option", { value: t.id, key: t.id }, t.name, " \xB7 ", t.roles.join(" / "), " \xB7 ", t.occupied, "/", t.limit)))), /* @__PURE__ */ import_react.default.createElement("button", { disabled: !choose, onClick: () => request("use", { team: choose }) }, "\u3053\u306E\u5B9A\u7FA9\u3067\u8A18\u9332\u3092\u958B\u59CB")), /* @__PURE__ */ import_react.default.createElement("details", null, /* @__PURE__ */ import_react.default.createElement("summary", null, "\u516C\u5F0F Team \u306E\u73FE\u62C5\u5F53\uFF08", data.tasks.length, " \u4EF6\uFF09"), data.tasks.map((t) => /* @__PURE__ */ import_react.default.createElement("p", { key: t.id }, t.id, " \xB7 \u7248", t.revision, " / ", t.ownerId)))), data.runs.slice().reverse().map((r) => {
    const t = def(r.team);
    return /* @__PURE__ */ import_react.default.createElement("section", { key: r.id }, /* @__PURE__ */ import_react.default.createElement("h3", null, t.name, " \xB7 \u7B2C", r.generation, "\u56DE"), /* @__PURE__ */ import_react.default.createElement("small", null, "\u5B9A\u7FA9 v", t.revision, " / ", t.occupied, " / ", t.limit, " \u67A0\u4F7F\u7528\u4E2D\uFF08\u540C\u3058\u5B9A\u7FA9\u306E\u5168\u4F1A\u8A71\uFF09"), /* @__PURE__ */ import_react.default.createElement("details", null, /* @__PURE__ */ import_react.default.createElement("summary", null, "\u5B9A\u7FA9\u3068\u8A18\u9332 ID"), /* @__PURE__ */ import_react.default.createElement("small", null, "\u5B9A\u7FA9\uFF1A", t.id, " \xB7 ", t.roles.join(" / ")), /* @__PURE__ */ import_react.default.createElement("small", null, "SHA-256\uFF1A", t.hash), /* @__PURE__ */ import_react.default.createElement("small", null, "\u8A18\u9332\uFF1A", r.id, " / ", time(r.created))), r === current && data.enabled && (available.length ? /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, /* @__PURE__ */ import_react.default.createElement("label", null, "\u516C\u5F0F\u30BF\u30B9\u30AF", /* @__PURE__ */ import_react.default.createElement("select", { value: task, onChange: (e) => selectTask(e.target.value) }, /* @__PURE__ */ import_react.default.createElement("option", { value: "" }, "\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044"), available.map((a) => /* @__PURE__ */ import_react.default.createElement("option", { key: a.id, value: a.id }, a.id, " \xB7 \u7248", a.revision, " / ", a.ownerId)))), /* @__PURE__ */ import_react.default.createElement("label", null, "\u62C5\u5F53\u306E\u5F79\u5272", /* @__PURE__ */ import_react.default.createElement("select", { value: role, onChange: (e) => selectRole(e.target.value) }, /* @__PURE__ */ import_react.default.createElement("option", { value: "" }, "\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044"), t.roles.map((v) => /* @__PURE__ */ import_react.default.createElement("option", { key: v }, v)))), /* @__PURE__ */ import_react.default.createElement(
      "button",
      {
        disabled: !selected || !role || t.occupied >= t.limit,
        onClick: () => request("record", { run: r.id, role, task: selected })
      },
      "\u5272\u5F53\u3068\u8A66\u884C\u3092\u8A18\u9332"
    )) : /* @__PURE__ */ import_react.default.createElement("p", null, "\u8A18\u9332\u3067\u304D\u308B\u65B0\u3057\u3044\u62C5\u5F53\u30BF\u30B9\u30AF\u306F\u3042\u308A\u307E\u305B\u3093\u3002")), r.assignments.slice().reverse().map((a) => /* @__PURE__ */ import_react.default.createElement(Trial, { key: a.id, item: a, current: r === current, step })));
  })));
}
var inject = [];
function apply(ctx) {
  ctx.inject(["slots", "sidebarRightTabs"], (scope) => {
    function Body({ sessionId, useTabInfo, useAccess }) {
      const { tab } = useTabInfo();
      const allowed = useAccess("session/prompt");
      if (!tab.visible || tab.signal.aborted) return null;
      if (!allowed || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname))
        return /* @__PURE__ */ import_react.default.createElement("p", null, "\u30ED\u30FC\u30AB\u30EB\u74B0\u5883\u3067\u4F1A\u8A71\u306E\u5165\u529B\u6A29\u9650\u304C\u5FC5\u8981\u3067\u3059\u3002");
      return /* @__PURE__ */ import_react.default.createElement(Panel, { key: sessionId, sessionId, signal: tab.signal });
    }
    const slot = "sidebar.right.pane.tab";
    scope.effect(() => scope.slots.inject(slot, () => scope.slots.register({ name: slot, key: plugin }, Body)));
    scope.effect(() => scope.sidebarRightTabs.register({
      id: plugin,
      kind: plugin,
      title,
      keepMounted: true,
      guide: [{ id: "open", order: 754, title, description: () => "\u73FE\u5728\u306E Team \u306E\u62C5\u5F53\u3068\u8A66\u884C\u3092\u8A18\u9332\u3057\u307E\u3059\u3002" }]
    }));
  });
}
return module.exports; } });
