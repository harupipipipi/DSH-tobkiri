window.__ModuleLoader__.load({ id: "tobkiri-window-recorder", factory(require) { const module = { exports: {} };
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

// src/artifact.js
var filename = "recording.webm";
var writable = { mode: "readwrite" };
async function permitted(directory) {
  return directory?.kind === "directory" && !!directory.name && await directory.queryPermission(writable) === "granted";
}
async function unused(parent, method, name) {
  try {
    await parent[method](name);
  } catch (error) {
    if (error?.name === "NotFoundError") return;
    throw error;
  }
  throw Error("Occupied");
}
async function store(directory, name, data, check, replay2) {
  let stream, committing = false;
  try {
    check();
    if (!/^DSH-Capture-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(name) || !await permitted(directory)) throw Error("Unavailable");
    await unused(directory, "getDirectoryHandle", name);
    check();
    const folder = await directory.getDirectoryHandle(name, { create: true });
    await unused(folder, "getFileHandle", filename);
    check();
    const file = await folder.getFileHandle(filename, { create: true });
    check();
    stream = await file.createWritable({ mode: "exclusive" });
    if ((await file.getFile()).size !== 0) throw Error("Occupied");
    check();
    await stream.write(data);
    check();
    committing = true;
    await stream.close();
    check();
    const saved = await (await (await directory.getDirectoryHandle(name)).getFileHandle(filename)).getFile();
    if (saved.size !== data.size) throw Error("Changed");
    const a = new Uint8Array(await data.arrayBuffer());
    const b = new Uint8Array(await saved.arrayBuffer());
    if (a.some((byte, index) => byte !== b[index])) throw Error("Changed");
    check();
    await replay2(saved);
    check();
    return { phase: "saved", file: saved };
  } catch (error) {
    if (committing) return { phase: "unknown" };
    if (stream) try {
      await stream.abort();
    } catch {
      return { phase: "unknown" };
    }
    return { phase: error?.name === "QuotaExceededError" ? "full" : "failed" };
  }
}
async function replay(data, mic, signal) {
  signal.throwIfAborted();
  const node = document.createElement("video");
  const url = URL.createObjectURL(data);
  node.disableRemotePlayback = true;
  node.disablePictureInPicture = true;
  node.muted = true;
  node.playsInline = true;
  const guard = AbortSignal.any([signal, AbortSignal.timeout(6e3)]);
  let output;
  try {
    await new Promise((resolve, reject) => {
      guard.addEventListener("abort", reject, { once: true });
      node.onerror = reject;
      node.requestVideoFrameCallback((_, frame) => {
        if (!(frame.width > 0 && frame.height > 0)) {
          reject();
          return;
        }
        node.requestVideoFrameCallback((_2, next) => next.mediaTime > frame.mediaTime ? resolve() : reject());
      });
      node.src = url;
      node.play().catch(reject);
    });
    guard.throwIfAborted();
    output = node.captureStream();
    if (output.getVideoTracks().length !== 1 || output.getAudioTracks().length !== Number(mic)) throw Error("Tracks");
    if (mic) {
      const offline = new OfflineAudioContext(1, 1, 16e3);
      const samples = await offline.decodeAudioData(await data.arrayBuffer());
      guard.throwIfAborted();
      let present = false;
      for (let channel = 0; channel < samples.numberOfChannels; channel++) {
        if (samples.getChannelData(channel).some((value) => Math.abs(value) > 5e-4)) present = true;
      }
      if (!present) throw Error("No audio");
    }
  } finally {
    output?.getTracks().forEach((track) => track.stop());
    node.pause();
    node.onerror = null;
    node.removeAttribute("src");
    node.load();
    URL.revokeObjectURL(url);
  }
}

// src/capture.js
var bytes = 16 * 1024 * 1024;
var limit = 30;
var formats = ["video/webm;codecs=vp8", "video/webm;codecs=vp8,opus"];
var captureOptions = {
  video: { displaySurface: "window", frameRate: { ideal: 24, max: 30 }, width: { max: 1920 }, height: { max: 1080 } },
  audio: false,
  systemAudio: "exclude",
  windowAudio: "exclude",
  surfaceSwitching: "exclude",
  selfBrowserSurface: "exclude",
  monitorTypeSurfaces: "exclude"
};
function ensure(ok) {
  if (!ok) throw Error("Unavailable");
}
function stop(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}
function label(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(value);
}
function physical(device) {
  return device.kind === "audioinput" && !!device.deviceId && !["default", "communications"].includes(device.deviceId) && label(device.label);
}
function matches(stream, spec) {
  const [track, extra] = stream.getTracks();
  if (!track || extra || !label(track.label) || !track.id || track.readyState !== "live" || !track.enabled || track.muted || track.kind !== spec.kind || spec.track && track !== spec.track || spec.label && spec.label !== track.label) return false;
  const settings = track.getSettings();
  return spec.kind === "video" ? settings.displaySurface === "window" : spec.kind === "audio" && !!spec.deviceId && settings.deviceId === spec.deviceId;
}
var Take = class {
  constructor(authorized, render) {
    this.authorized = authorized;
    this.render = render;
    this.view = { phase: "new" };
    this.life = new AbortController();
    this.media = new AbortController();
    this.streams = /* @__PURE__ */ new Set();
    this.chunks = [];
    this.total = 0;
    this.deadline = Infinity;
    this.nextPermissionCheck = 0;
    this.watch = setInterval(() => {
      try {
        this.check();
        if (this.screen && this.directory && performance.now() >= this.nextPermissionCheck) {
          this.nextPermissionCheck = Infinity;
          permitted(this.directory).catch(() => false).then((ok) => {
            if (!ok && this.screen) this.interrupt();
            this.nextPermissionCheck = performance.now() + 1200;
          });
        }
        if (this.view.phase === "recording") {
          const elapsed = Math.floor((performance.now() - this.began) / 1e3);
          if (elapsed !== this.view.elapsed) this.set("recording", { elapsed });
        }
      } catch {
        this.interrupt();
      }
    }, 160);
  }
  set(phase, fields = {}) {
    if (this.life.signal.aborted) return;
    this.view = { ...this.view, phase, ...fields };
    this.render(this.view);
  }
  check() {
    this.life.signal.throwIfAborted();
    ensure(this.authorized() && performance.now() < this.deadline);
    for (const input of [this.screen, this.audio]) {
      if (input) ensure(matches(input.stream, input));
    }
    if (this.permission) ensure(this.permission.state === "granted");
  }
  release() {
    this.media.abort();
    const recorder = this.recorder;
    this.recorder = this.screen = this.audio = this.permission = null;
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
      if (recorder.state !== "inactive") try {
        recorder.stop();
      } catch {
      }
    }
    for (const stream of this.streams) stop(stream);
    this.streams.clear();
  }
  finish(phase) {
    if (this.life.signal.aborted) return;
    this.life.abort();
    clearInterval(this.watch);
    this.release();
    this.chunks = [];
    this.data = this.directory = this.choices = null;
    const { folder, name } = this.view;
    this.view = ["uncertain", "unknown", "saved", "failed", "full"].includes(phase) ? { phase, folder, name } : { phase };
    this.render(this.view);
  }
  interrupt() {
    const { phase } = this.view;
    if (["saved", "failed", "full", "unknown"].includes(phase)) this.finish(phase);
    else this.finish(phase === "saving" ? "uncertain" : "interrupted");
  }
  async action(from, busy, failed, run) {
    if (this.life.signal.aborted || this.view.phase !== from) return;
    try {
      this.check();
      this.set(busy);
      await run();
    } catch {
      this.finish(failed);
    }
  }
  folder() {
    return this.action("new", "picking", "noFolder", async () => {
      const directory = await window.showDirectoryPicker({ mode: "readwrite" });
      ensure(await permitted(directory) && label(directory.name));
      this.check();
      this.directory = directory;
      const name = "DSH-Capture-" + crypto.randomUUID();
      this.set("folder", { folder: directory.name, name });
    });
  }
  // Own returned streams before validating their shape, including unexpected
  // tracks. No silently stripped audio, reassignment or late grant.
  async own(request) {
    const stream = await request;
    if (this.media.signal.aborted) {
      stop(stream);
      throw Error("Cancelled");
    }
    this.streams.add(stream);
    this.check();
    return stream;
  }
  observe(stream, spec) {
    ensure(matches(stream, spec));
    const [track] = stream.getTracks();
    const fail = () => this.interrupt();
    for (const [target, events] of [[stream, ["addtrack", "removetrack", "inactive"]], [track, ["ended", "mute"]]]) {
      for (const event of events) target.addEventListener(event, fail, { signal: this.media.signal });
    }
    return { ...spec, stream, track, label: track.label };
  }
  display() {
    return this.action("folder", "choosing", "noWindow", async () => {
      const video = await this.own(navigator.mediaDevices.getDisplayMedia(captureOptions));
      this.screen = this.observe(video, { kind: "video" });
      this.deadline = performance.now() + 6e4;
      this.set("preview", { screen: video, title: this.screen.label });
    });
  }
  frame(stream) {
    if (this.screen?.stream === stream && !this.view.frame) this.set(this.view.phase, { frame: true });
  }
  microphones() {
    return this.action("preview", "asking", "noMic", async () => {
      ensure(!this.audio);
      const devices = navigator.mediaDevices;
      const probe = await this.own(devices.getUserMedia({ audio: true, video: false }));
      ensure(probe.getAudioTracks().length === 1 && !probe.getVideoTracks().length);
      const [temporary] = probe.getAudioTracks();
      const lost = () => this.interrupt();
      temporary.addEventListener("ended", lost, { signal: this.media.signal });
      const choices = (await devices.enumerateDevices()).filter(physical);
      ensure(temporary.readyState === "live");
      temporary.removeEventListener("ended", lost);
      stop(probe);
      this.streams.delete(probe);
      this.check();
      ensure(choices.length > 0 && new Set(choices.map((d) => d.deviceId)).size === choices.length && new Set(choices.map((d) => d.label)).size === choices.length);
      this.choices = choices;
      this.set("select", { choices: choices.map((d) => d.label) });
    });
  }
  microphone(index) {
    return this.action("select", "acquiring", "noMic", async () => {
      const device = this.choices[index];
      ensure(device && physical(device));
      const devices = navigator.mediaDevices;
      const stream = await this.own(devices.getUserMedia({ audio: { deviceId: { exact: device.deviceId } }, video: false }));
      this.audio = this.observe(stream, { kind: "audio", deviceId: device.deviceId, label: device.label });
      const permission = await navigator.permissions.query({ name: "microphone" });
      this.check();
      ensure(permission.state === "granted");
      this.permission = permission;
      const stop2 = () => this.interrupt();
      permission.addEventListener("change", stop2, { signal: this.media.signal });
      devices.addEventListener("devicechange", stop2, { signal: this.media.signal });
      this.choices = null;
      this.set("preview", { mic: device.label, choices: void 0 });
    });
  }
  start() {
    return this.action("preview", "starting", "cannotStart", async () => {
      ensure(this.view.frame && this.screen && !!this.audio === !!this.view.mic);
      ensure(MediaRecorder.isTypeSupported(formats[Number(!!this.audio)]));
      ensure(await permitted(this.directory));
      this.check();
      const source = new MediaStream([this.screen.track, ...this.audio ? [this.audio.track] : []]);
      const recorder = new MediaRecorder(source, {
        mimeType: formats[Number(!!this.audio)],
        videoBitsPerSecond: 25e5
      });
      this.recorder = recorder;
      recorder.onerror = () => this.interrupt();
      recorder.ondataavailable = (event) => {
        if (this.life.signal.aborted || !event.data.size) return;
        this.total += event.data.size;
        if (this.total > bytes) this.finish("limit");
        else this.chunks.push(event.data);
      };
      recorder.onstop = () => this.flush();
      recorder.start(500);
      this.began = performance.now();
      this.deadline = this.began + limit * 1e3;
      this.set("recording", { elapsed: 0 });
    });
  }
  stop() {
    return this.action("recording", "stopping", "interrupted", async () => {
      ensure(this.recorder?.state === "recording");
      this.deadline = performance.now() + 5e3;
      this.recorder.stop();
      const recorder = this.recorder;
      this.recorder = null;
      this.release();
      this.recorder = recorder;
      this.set("stopping", { screen: null });
    });
  }
  flush() {
    if (this.view.phase !== "stopping") return this.interrupt();
    return this.action("stopping", "verifying", "unplayable", async () => {
      this.release();
      this.deadline = performance.now() + 9e3;
      const data = new Blob(this.chunks, { type: "video/webm" });
      this.chunks = [];
      ensure(data.size && data.size <= bytes);
      await replay(data, !!this.view.mic, this.life.signal);
      this.check();
      this.deadline = Infinity;
      this.data = data;
      this.set("review", { data });
    });
  }
  save() {
    return this.action("review", "saving", "uncertain", async () => {
      this.deadline = performance.now() + 6e4;
      const result = await store(
        this.directory,
        this.view.name,
        this.data,
        () => this.check(),
        (file) => replay(file, !!this.view.mic, this.life.signal)
      );
      this.check();
      this.directory = this.data = null;
      this.deadline = Infinity;
      this.set(result.phase, { data: result.file ?? this.view.data });
    });
  }
};

// src/client.jsx
var style = `
.twrec{color-scheme:light;box-sizing:border-box;position:fixed;margin:auto;inset:0;padding:0;max-width:calc(100vw - 24px);width:510px;max-height:calc(100dvh - 32px);background:#fcfcfa;color:#14283c;border:none;box-shadow:0 24px 70px #07152542;border-radius:18px;font:14px/1.6 system-ui,sans-serif;overflow:auto}
.twrec::backdrop{background:#0b1c305c}
.twrec section{display:grid;gap:14px;margin:0;padding:20px 22px}
.twrec header,.twrec footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.twrec header strong{font-size:19px;letter-spacing:-.02em;flex:1}
.twrec header span{color:#216459;font-weight:600}
.twrec video{max-height:26vh;width:100%;aspect-ratio:16/9;object-fit:contain;background:#0f1c2a;border-radius:10px;display:block}
.twrec p{margin:0;line-height:1.6;color:#41566a;font-size:13px}
.twrec bdi{overflow-wrap:anywhere;white-space:normal;font-size:13px}
.twrec dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:5px 14px;margin:0;background:#edf1f2;border-radius:10px;padding:12px}
.twrec dt{color:#41566a;font-size:13px}
.twrec dd{margin:0;font-weight:600}
.twrec button{border-radius:9px;background:transparent;border:1px solid #c4cdd4;padding:7px 12px;font:inherit;font-weight:550;color:#17344c;cursor:pointer}
.twrec button:hover{filter:brightness(.92)}
.twrec button:focus-visible{outline:3px solid #7fbcfa;outline-offset:2px}
.twrec button:disabled{opacity:.5;cursor:not-allowed}
.twrec button[data-primary]{background:#146456;color:white;border-color:transparent}
.twrec [data-alert]{color:#ad2b29;font-weight:600}
.twrec button[data-stop]{background:#b52f36;color:white;border:none}
.twrec footer{padding:14px 22px;background:#fcfcfa;position:sticky;bottom:0;border-top:1px solid #dde3e5}
.twrec footer button:last-child{margin-left:auto}
`;
var messages = {
  new: "\u307E\u305A\u7AEF\u672B\u5185\u306E\u5C02\u7528\u30D5\u30A9\u30EB\u30C0\u30FC\u3092\u9078\u3073\u307E\u3059\u3002\u9332\u753B\u3092\u78BA\u8A8D\u3057\u3066\u300C\u4FDD\u5B58\u300D\u3092\u62BC\u3059\u307E\u3067\u66F8\u304D\u8FBC\u307F\u307E\u305B\u3093\u3002",
  picking: "\u30D6\u30E9\u30A6\u30B6\u30FC\u3067\u4FDD\u5B58\u5148\u3092\u9078\u3093\u3067\u304F\u3060\u3055\u3044\u3002",
  folder: "\u5171\u6709\u306E\u9078\u629E\u753B\u9762\u3067\u30A6\u30A3\u30F3\u30C9\u30A6\u30921\u3064\u9078\u3093\u3067\u304F\u3060\u3055\u3044\u3002\u30BF\u30D6\u3084\u753B\u9762\u5168\u4F53\u306F\u9332\u753B\u3067\u304D\u307E\u305B\u3093\u3002",
  choosing: "\u5171\u6709\u3059\u308B\u30A6\u30A3\u30F3\u30C9\u30A6\u3092\u9078\u3093\u3067\u304F\u3060\u3055\u3044\u3002",
  preview: "\u9078\u3093\u3060\u6620\u50CF\u3092\u8868\u793A\u4E2D\u3002\u5BFE\u8C61\u30FB\u97F3\u58F0\u30FB\u4FDD\u5B58\u5148\u3092\u78BA\u8A8D\u3057\u3001\u5171\u6709\u958B\u59CB\u304B\u308960\u79D2\u304C\u7D4C\u3064\u524D\u306B\u9332\u753B\u3092\u958B\u59CB\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
  asking: "\u30DE\u30A4\u30AF\u306E\u8A31\u53EF\u3092\u78BA\u8A8D\u3057\u3066\u3044\u307E\u3059\u3002\u5019\u88DC\u306E\u78BA\u8A8D\u7528\u5165\u529B\u306F\u9332\u97F3\u3057\u307E\u305B\u3093\u3002",
  select: "\u4F7F\u3046\u30DE\u30A4\u30AF\u3092\u9078\u3073\u307E\u3059\u3002\u3053\u306E\u5165\u529B\u304C\u5931\u308F\u308C\u305F\u5834\u5408\u306F\u9332\u753B\u3092\u53D6\u308A\u6D88\u3057\u307E\u3059\u3002",
  acquiring: "\u9078\u3093\u3060\u30DE\u30A4\u30AF\u3092\u78BA\u8A8D\u3057\u3066\u3044\u307E\u3059\u3002",
  starting: "\u958B\u59CB\u306E\u78BA\u8A8D\u4E2D\u2026",
  stopping: "\u53CE\u9332\u3092\u6B62\u3081\u3066\u3044\u307E\u3059\u2026",
  verifying: "\u9332\u753B\u30C7\u30FC\u30BF\u3092\u518D\u751F\u78BA\u8A8D\u3057\u3066\u3044\u307E\u3059\u2026",
  review: "\u518D\u751F\u78BA\u8A8D\u6E08\u307F\u3002\u307E\u3060\u4FDD\u5B58\u3057\u3066\u3044\u307E\u305B\u3093\u3002\u4FDD\u5B58\u5F8C\u306E\u81EA\u52D5\u9001\u4FE1\u306F\u3042\u308A\u307E\u305B\u3093\u3002",
  saving: "\u66F8\u304D\u8FBC\u307F\u3068\u518D\u8AAD\u8FBC\u3092\u78BA\u8A8D\u4E2D\u3067\u3059\u3002\u9589\u3058\u308B\u3068\u7D50\u679C\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002",
  saved: "\u4FDD\u5B58\u3057\u305F\u30D5\u30A1\u30A4\u30EB\u306E\u5185\u5BB9\u3068\u518D\u751F\u3092\u78BA\u8A8D\u3057\u307E\u3057\u305F\u3002",
  unsupported: "\u3053\u306E\u74B0\u5883\u3067\u306F\u9332\u753B\u3067\u304D\u307E\u305B\u3093\u3002\u5BFE\u5FDC\u3059\u308BPC\u7248Chrome\u3092\u4F7F\u7528\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
  noFolder: "\u4FDD\u5B58\u5148\u306E\u9078\u629E\u304C\u53D6\u308A\u6D88\u3055\u308C\u305F\u304B\u3001\u66F8\u304D\u8FBC\u307F\u306E\u8A31\u53EF\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002",
  noWindow: "\u9078\u629E\u306E\u53D6\u6D88\u3001\u307E\u305F\u306F\u97F3\u58F0\u306A\u3057\u306E\u5358\u4E00\u30A6\u30A3\u30F3\u30C9\u30A6\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002\u5171\u6709\u3092\u7D42\u4E86\u3057\u307E\u3057\u305F\u3002",
  noMic: "\u6307\u5B9A\u3057\u305F\u30DE\u30A4\u30AF\u306E\u8A31\u53EF\u307E\u305F\u306F\u5165\u529B\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002\u97F3\u58F0\u306A\u3057\u306B\u306F\u5207\u308A\u66FF\u3048\u307E\u305B\u3093\u3002",
  cannotStart: "\u9332\u753B\u3092\u958B\u59CB\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002\u5171\u6709\u3068\u5165\u529B\u3092\u7D42\u4E86\u3057\u307E\u3057\u305F\u3002",
  interrupted: "\u671F\u9650\u30FB\u63A5\u7D9A\u30FB\u5171\u6709\u307E\u305F\u306F\u5165\u529B\u306E\u5909\u5316\u3067\u4E2D\u65AD\u3057\u307E\u3057\u305F\u3002\u9332\u753B\u3092\u4FDD\u5B58\u3057\u3066\u3044\u307E\u305B\u3093\u3002",
  limit: "\u5BB9\u91CF\u4E0A\u9650\u3067\u4E2D\u65AD\u3057\u307E\u3057\u305F\u3002\u4E0D\u5B8C\u5168\u306A\u52D5\u753B\u306F\u4FDD\u5B58\u3057\u307E\u305B\u3093\u3002",
  unplayable: "\u6620\u50CF\u307E\u305F\u306F\u9078\u629E\u3057\u305F\u30DE\u30A4\u30AF\u306E\u97F3\u58F0\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093\u3002",
  full: "\u7A7A\u304D\u5BB9\u91CF\u4E0D\u8DB3\u3067\u3059\u3002\u4FDD\u5B58\u306F\u5B8C\u4E86\u3057\u3066\u3044\u307E\u305B\u3093\u3002\u7A7A\u306E\u30D5\u30A1\u30A4\u30EB\u304C\u6B8B\u308B\u5834\u5408\u304C\u3042\u308A\u307E\u3059\u3002",
  failed: "\u66F8\u304D\u8FBC\u307F\u304C\u3067\u304D\u307E\u305B\u3093\u3002\u4FDD\u5B58\u5148\u3084\u5BB9\u91CF\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u7A7A\u306E\u30D5\u30A1\u30A4\u30EB\u304C\u6B8B\u308B\u5834\u5408\u304C\u3042\u308A\u307E\u3059\u3002",
  unknown: "\u4FDD\u5B58\u7D50\u679C\u306F\u4E0D\u660E\u3067\u3059\u3002\u8868\u793A\u3057\u305F\u5834\u6240\u306E\u30D5\u30A1\u30A4\u30EB\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u518D\u66F8\u304D\u8FBC\u307F\u306F\u3057\u307E\u305B\u3093\u3002",
  uncertain: "\u4FDD\u5B58\u7D50\u679C\u306F\u4E0D\u660E\u3067\u3059\u3002\u9078\u3093\u3060\u30D5\u30A9\u30EB\u30C0\u30FC\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002"
};
var supported = () => navigator.mediaDevices?.getDisplayMedia && window.showDirectoryPicker && HTMLVideoElement.prototype.requestVideoFrameCallback && HTMLMediaElement.prototype.captureStream && window.MediaRecorder?.isTypeSupported(formats[0]);
var trusted = (action) => (event) => {
  if (event.isTrusted) action();
};
function Video({ take, screen, data }) {
  const ref = (0, import_react.useRef)();
  (0, import_react.useLayoutEffect)(() => {
    const video = ref.current;
    const url = data && URL.createObjectURL(data);
    if (screen) {
      video.srcObject = screen;
      video.play().catch(() => {
        if (video.srcObject === screen) take.interrupt();
      });
    } else if (url) video.src = url;
    return () => {
      video.pause();
      video.srcObject = null;
      video.removeAttribute("src");
      video.load();
      if (url) URL.revokeObjectURL(url);
    };
  }, [screen, data, take]);
  return /* @__PURE__ */ import_react.default.createElement(
    "video",
    {
      ref,
      playsInline: true,
      muted: true,
      controls: !!data,
      controlsList: "nodownload noremoteplayback",
      disableRemotePlayback: true,
      disablePictureInPicture: true,
      draggable: false,
      onLoadedData: () => {
        if (screen) take.frame(screen);
      }
    }
  );
}
function Dialog({ authorized, close }) {
  const ref = (0, import_react.useRef)();
  const action = (0, import_react.useRef)();
  const [view, render] = (0, import_react.useState)({ phase: supported() ? "new" : "unsupported" });
  (0, import_react.useLayoutEffect)(() => {
    const dialog = ref.current;
    dialog.showModal();
    if (!supported()) return () => dialog.close();
    let alive = true;
    const current = action.current = new Take(
      () => alive && dialog.open && document.visibilityState === "visible" && authorized(),
      (value) => {
        if (alive) render(value);
      }
    );
    const interrupt = () => current.interrupt();
    const visibility = () => {
      if (document.visibilityState !== "visible") interrupt();
    };
    window.addEventListener("pagehide", interrupt);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      alive = false;
      current.finish("cancel");
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", interrupt);
      dialog.close();
    };
  }, [authorized]);
  const take = action.current;
  const { phase, screen, title, folder, name, mic, data } = view;
  const recording = phase === "recording";
  const confirm = phase === "preview";
  const cancel = () => {
    action.current?.finish("cancel");
    close();
  };
  return /* @__PURE__ */ import_react.default.createElement("dialog", { className: "twrec", ref, "aria-label": "\u30A6\u30A3\u30F3\u30C9\u30A6\u9332\u753B", onCancel: (event) => {
    event.preventDefault();
    if (phase !== "saving") cancel();
  } }, /* @__PURE__ */ import_react.default.createElement("style", null, style), /* @__PURE__ */ import_react.default.createElement("section", null, /* @__PURE__ */ import_react.default.createElement("header", null, /* @__PURE__ */ import_react.default.createElement("strong", null, "\u30A6\u30A3\u30F3\u30C9\u30A6\u9332\u753B"), recording ? /* @__PURE__ */ import_react.default.createElement("span", { "data-alert": true }, "\u25CF \u9332\u753B\u4E2D\u3000", view.elapsed, " / ", limit, " \u79D2") : /* @__PURE__ */ import_react.default.createElement("span", null, "\u30ED\u30FC\u30AB\u30EB\u306E\u307F")), (screen || data) && /* @__PURE__ */ import_react.default.createElement(Video, { screen, data, take }), /* @__PURE__ */ import_react.default.createElement("div", { role: "status" }, confirm && !view.frame ? "\u6620\u50CF\u3092\u8AAD\u307F\u8FBC\u3093\u3067\u3044\u307E\u3059\u3002\u8868\u793A\u3055\u308C\u308B\u307E\u3067\u9332\u753B\u306F\u958B\u59CB\u3067\u304D\u307E\u305B\u3093\u3002" : messages[phase] ?? (recording ? "\u5B8C\u4E86\u3059\u308B\u306B\u306F\u4E0A\u9650\u524D\u306B\u505C\u6B62\u3057\u3066\u304F\u3060\u3055\u3044\u3002" : "")), folder && /* @__PURE__ */ import_react.default.createElement("dl", null, (title || phase === "folder" || phase === "choosing") && /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, /* @__PURE__ */ import_react.default.createElement("dt", null, "\u5BFE\u8C61"), /* @__PURE__ */ import_react.default.createElement("dd", null, /* @__PURE__ */ import_react.default.createElement("bdi", null, title ?? "\u672A\u9078\u629E")), /* @__PURE__ */ import_react.default.createElement("dt", null, "\u97F3\u58F0"), /* @__PURE__ */ import_react.default.createElement("dd", null, /* @__PURE__ */ import_react.default.createElement("bdi", null, mic ?? (["asking", "select", "acquiring"].includes(phase) ? "\u9078\u629E\u4E2D" : "\u306A\u3057")))), /* @__PURE__ */ import_react.default.createElement("dt", null, "\u4FDD\u5B58\u5148"), /* @__PURE__ */ import_react.default.createElement("dd", null, /* @__PURE__ */ import_react.default.createElement("bdi", null, folder, " / ", name, " / ", filename)), data && /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, /* @__PURE__ */ import_react.default.createElement("dt", null, phase === "saved" ? "\u4FDD\u5B58\u30D5\u30A1\u30A4\u30EB\u306E\u30B5\u30A4\u30BA" : "\u5143\u306E\u9332\u753B\u30B5\u30A4\u30BA"), /* @__PURE__ */ import_react.default.createElement("dd", null, data.size < 1024 ? `${data.size} B` : `${(data.size / 1024).toFixed(0)} KiB`))), phase === "select" && view.choices.map((name2, i) => /* @__PURE__ */ import_react.default.createElement("button", { type: "button", key: i, onClick: trusted(() => take.microphone(i)) }, /* @__PURE__ */ import_react.default.createElement("bdi", null, name2))), !data && !["saved", "failed", "full", "uncertain", "unknown"].includes(phase) && /* @__PURE__ */ import_react.default.createElement("p", null, "WebM \xB7 30\u79D2\u672A\u6E80 / \u6700\u592716 MiB \xB7 \u30B7\u30B9\u30C6\u30E0\u97F3\u58F0\u306A\u3057", /* @__PURE__ */ import_react.default.createElement("br", null), "\u30A6\u30A3\u30F3\u30C9\u30A6\u3092\u9078\u3076\u3068\u30D7\u30EC\u30D3\u30E5\u30FC\u7528\u306E\u5171\u6709\u304C\u59CB\u307E\u308A\u307E\u3059\u3002\u30BF\u30D6\u3092\u96A0\u3059\u3068\u4E2D\u65AD\u3057\u307E\u3059\u3002\u540C\u671F\u30D5\u30A9\u30EB\u30C0\u30FC\u3084\u5171\u6709\u30C9\u30E9\u30A4\u30D6\u306F\u9078\u3070\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002")), /* @__PURE__ */ import_react.default.createElement("footer", null, phase === "new" && /* @__PURE__ */ import_react.default.createElement("button", { type: "button", "data-primary": true, onClick: trusted(() => action.current.folder()) }, "\u4FDD\u5B58\u5148\u3092\u9078\u3076"), phase === "folder" && /* @__PURE__ */ import_react.default.createElement("button", { type: "button", "data-primary": true, onClick: trusted(() => take.display()) }, "\u30A6\u30A3\u30F3\u30C9\u30A6\u3092\u9078\u3076"), confirm && /* @__PURE__ */ import_react.default.createElement("button", { type: "button", "data-primary": true, disabled: !view.frame, onClick: trusted(() => take.start()) }, "\u78BA\u8A8D\u3057\u3066\u9332\u753B\u958B\u59CB"), confirm && !mic && /* @__PURE__ */ import_react.default.createElement("button", { type: "button", onClick: trusted(() => take.microphones()) }, "\u30DE\u30A4\u30AF\u3092\u8A31\u53EF\u30FB\u9078\u629E"), recording && /* @__PURE__ */ import_react.default.createElement("button", { type: "button", "data-stop": true, onClick: trusted(() => take.stop()) }, "\u505C\u6B62\u3057\u3066\u78BA\u8A8D"), phase === "review" && /* @__PURE__ */ import_react.default.createElement("button", { type: "button", "data-primary": true, onClick: trusted(() => take.save()) }, "\u4FDD\u5B58"), /* @__PURE__ */ import_react.default.createElement("button", { type: "button", disabled: phase === "saving", onClick: cancel }, recording || screen || ["stopping", "verifying", "review"].includes(phase) ? "\u53D6\u308A\u6D88\u3057\u3066\u7834\u68C4" : "\u9589\u3058\u308B")));
}
var inject = [];
function apply(ctx) {
  const baseline = globalThis.__DSH_REMOTE_ACCESS__;
  const owner = () => window.top === window && window.isSecureContext && ["127.0.0.1", "[::1]"].includes(location.hostname) && globalThis.__DSH_REMOTE_ACCESS__ === baseline && baseline?.type === "baseline" && baseline.owner === true;
  if (!owner()) return;
  ctx.inject(["slots", "connection", "remote"], (scope) => {
    const authorized = () => owner() && scope.connection.isLoopback === true && scope.remote.$host.isLoopback === true && scope.connection.interactions === "answer" && scope.connection.state.getSnapshot() === "connected" && scope.connection.generation.getSnapshot()?.id === 1;
    function Entry({ sessionId }) {
      const [open, show] = (0, import_react.useState)(false);
      return /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, /* @__PURE__ */ import_react.default.createElement("button", { type: "button", title: "\u30A6\u30A3\u30F3\u30C9\u30A6\u9332\u753B", "aria-label": "\u30A6\u30A3\u30F3\u30C9\u30A6\u9332\u753B", style: {
        background: "transparent",
        border: "none",
        padding: "4px 6px",
        color: "inherit",
        cursor: "pointer"
      }, onClick: trusted(() => {
        if (authorized()) show(true);
      }) }, /* @__PURE__ */ import_react.default.createElement("svg", { "aria-hidden": "true", width: "18", height: "18", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.7" }, /* @__PURE__ */ import_react.default.createElement("rect", { x: "2.5", y: "4", width: "19", height: "14.5", rx: "2" }), /* @__PURE__ */ import_react.default.createElement("circle", { cx: "12", cy: "11", r: "3", fill: "currentColor" }), /* @__PURE__ */ import_react.default.createElement("path", { d: "M8 21h8" }))), open && /* @__PURE__ */ import_react.default.createElement(Dialog, { key: sessionId, authorized, close: () => show(false) }));
    }
    const name = "conversation.input.left";
    scope.slots.inject(name, () => scope.slots.register({ name, id: "tobkiri-window-recorder", order: 102 }, Entry));
  });
}
return module.exports; } });
