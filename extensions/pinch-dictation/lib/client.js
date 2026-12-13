/*! DSH Voice Input audio.ts, MIT
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
window.__ModuleLoader__.load({ id: "tobkiri-pinch-dictation", factory(require) { const module = { exports: {} };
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

// pinned-recorder:audio.ts
var RecordingError = class extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
    this.name = "RecordingError";
  }
};
function encodeWave(samples) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at, value) => {
    for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16e3, true);
  view.setUint32(28, 32e3, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (const [i, sample] of samples.entries()) {
    const value = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}
var Recording = class {
  constructor(onDispose, deviceId = "") {
    this.onDispose = onDispose;
    this.deviceId = deviceId;
  }
  stream;
  recorder;
  context;
  analyser;
  samples = new Float32Array(256);
  chunks = [];
  lifetime = new AbortController();
  disposal;
  /**
   * Acquire the selected microphone without recording or playing audio.
   * @param onError - receives device interruptions before resource release completes.
   * @returns after the level analyser starts; cancelled grants release their tracks immediately.
   */
  async preview(onError) {
    const devices = navigator.mediaDevices;
    if (!devices) throw new RecordingError("unavailable");
    let stream;
    try {
      stream = await devices.getUserMedia({ audio: {
        echoCancellation: true,
        noiseSuppression: true,
        ...this.deviceId === "" ? {} : { deviceId: { exact: this.deviceId } }
      }, video: false });
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === "NotAllowedError") throw new RecordingError("permission");
        if (error.name === "NotFoundError" || error.name === "OverconstrainedError") throw new RecordingError("deviceMissing");
      }
      throw error;
    }
    if (this.lifetime.signal.aborted) {
      stream.getTracks().forEach((track) => {
        track.stop();
      });
      throw new RecordingError("cancelled");
    }
    this.stream = stream;
    try {
      this.context = new AudioContext();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = this.samples.length;
      this.context.createMediaStreamSource(stream).connect(this.analyser);
      for (const track of stream.getTracks()) track.addEventListener("ended", () => {
        this.interrupted(onError);
      }, { signal: this.lifetime.signal });
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }
  /**
   * Acquire the selected microphone and record audio for transcription.
   * @param onError - receives failures during capture, before asynchronous resource release finishes.
   * @returns after capture starts; a cancelled permission grant immediately releases its tracks.
   */
  async start(onError) {
    if (typeof MediaRecorder === "undefined") throw new RecordingError("unavailable");
    await this.preview(onError);
    if (this.lifetime.signal.aborted) throw new RecordingError("cancelled");
    try {
      this.recorder = new MediaRecorder(this.stream);
      this.recorder.ondataavailable = (event) => {
        if (!this.lifetime.signal.aborted && event.data.size > 0) this.chunks.push(event.data);
      };
      this.recorder.onerror = () => {
        this.interrupted(onError);
      };
      this.recorder.start();
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }
  interrupted(onError) {
    if (this.lifetime.signal.aborted) return;
    void this.dispose().catch(() => void 0);
    try {
      onError?.(new RecordingError("interrupted"));
    } catch (error) {
      console.error("Speech recording error handler failed", error);
    }
  }
  /**
   * Read the live microphone signal.
   * @returns the measured RMS level, or zero outside capture.
   */
  amplitude() {
    if (!this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    return Math.sqrt(sum / this.samples.length);
  }
  /**
   * Identify the input actually acquired by this operation.
   * @returns the audio track's name and device group, or undefined outside capture.
   */
  deviceInfo() {
    const track = this.stream?.getAudioTracks()[0];
    return track ? { label: track.label, groupId: track.getSettings().groupId ?? "" } : void 0;
  }
  /**
   * Finish capture and resample the recording.
   * @param maxDurationSeconds - truncate timer overshoot to the Host limit.
   * @returns one recording after the final MediaRecorder chunk arrives.
   */
  async stop(maxDurationSeconds) {
    const recorder = this.recorder;
    const context = this.context;
    if (!recorder || !context || recorder.state !== "recording") {
      await this.dispose();
      throw new RecordingError("empty");
    }
    try {
      await new Promise((resolve, reject) => {
        recorder.onstop = () => {
          resolve();
        };
        recorder.onerror = () => {
          reject(new RecordingError("empty"));
        };
        recorder.stop();
      });
      this.stream?.getTracks().forEach((track) => {
        track.stop();
      });
      this.lifetime.signal.throwIfAborted();
      const blob = new Blob(this.chunks, { type: recorder.mimeType });
      if (blob.size === 0) throw new RecordingError("empty");
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      this.lifetime.signal.throwIfAborted();
      const offline = new OfflineAudioContext(1, Math.max(1, Math.floor(Math.min(decoded.duration, maxDurationSeconds) * 16e3)), 16e3);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start();
      const resampled = await offline.startRendering();
      this.lifetime.signal.throwIfAborted();
      return encodeWave(resampled.getChannelData(0));
    } finally {
      await this.dispose();
    }
  }
  /**
   * Release this recording and invalidate pending permission grants.
   * @returns the shared release promise, including any AudioContext close failure.
   */
  dispose() {
    if (!this.disposal) {
      const closing = Promise.withResolvers();
      this.disposal = closing.promise;
      void this.release().then(closing.resolve, closing.reject);
    }
    return this.disposal;
  }
  async release() {
    this.lifetime.abort(new RecordingError("cancelled"));
    if (this.recorder?.state === "recording") this.recorder.stop();
    this.stream?.getTracks().forEach((track) => {
      track.stop();
    });
    this.stream = void 0;
    const context = this.context;
    this.context = void 0;
    this.analyser = void 0;
    this.chunks = [];
    try {
      if (context && context.state !== "closed") await context.close();
    } finally {
      this.onDispose();
    }
  }
};

// src/pinch.js
var width = 160;
var height = 120;
var pile = () => ({ sx: 0, sy: 0, n: 0, left: width, right: 0, top: height, bottom: 0 });
function dot(p) {
  const w = p.right + 1 - p.left, h = p.bottom + 1 - p.top;
  if (p.left < 3 || p.top < 3 || p.right >= width - 3 || p.bottom >= height - 3 || p.n < 35 || p.n > 420 || w > 26 || h > 26 || w < 0.58 * h || h < 0.58 * w || p.n < w * h * 0.48) return;
  return { x: p.sx / p.n, y: p.sy / p.n, r: Math.sqrt(p.n / Math.PI) };
}
var distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function markers(pixels) {
  if (pixels.length !== width * height * 4) return;
  const pink = pile(), green = pile();
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b2 = pixels[i + 2];
    const p = r >= 125 && b2 >= 95 && r - g > 65 && b2 - g > 48 && r - b2 < 116 ? pink : g >= 125 && g - r > 55 && g - b2 > 42 ? green : null;
    if (!p || pixels[i + 3] < 240) continue;
    const x = i / 4 % width, y = Math.floor(i / (4 * width));
    p.n++;
    p.sx += x;
    p.sy += y;
    p.left = Math.min(p.left, x);
    p.right = Math.max(p.right, x);
    p.top = Math.min(p.top, y);
    p.bottom = Math.max(p.bottom, y);
  }
  const a = dot(pink), b = dot(green);
  if (!a || !b || Math.max(a.r, b.r) > 1.45 * Math.min(a.r, b.r)) return;
  const size = a.r + b.r, gap = distance(a, b) / size;
  if (gap >= 0.85 && gap <= 9) return { a, b, size, gap };
}
function onePinch() {
  let phase = "align", since, last, scale, approached = false, frames = 0;
  const end = (value) => {
    phase = "spent";
    return value;
  };
  function held(yes, now2, ms) {
    if (!yes) {
      since = void 0;
      frames = 0;
      return false;
    }
    since ??= now2;
    return ++frames >= 3 && now2 - since >= ms;
  }
  return (pair, now2) => {
    if (phase === "spent") return "spent";
    if (!Number.isFinite(now2)) return end("discard");
    if (last) {
      const dt = now2 - last.now;
      if (!pair || dt <= 0 || dt > 400 || Math.abs(pair.size / scale - 1) > 0.32 || Math.max(distance(pair.a, last.a), distance(pair.b, last.b)) > Math.min(38, 6 + dt * 0.42)) return end("discard");
    }
    if (phase === "align") {
      if (!held(pair?.gap >= 3.1, now2, 350)) return "align";
      scale = pair.size;
      phase = "armed";
      since = void 0;
      frames = 0;
    } else if (phase === "armed") {
      if (pair.gap > 1.85 && pair.gap < 3) approached = true;
      if (held(approached && pair.gap <= 1.7, now2, 220)) {
        phase = "holding";
        since = void 0;
        frames = 0;
        last = { ...pair, now: now2 };
        return "start";
      }
    } else if (held(pair.gap >= 2.6, now2, 120)) {
      return end("stop");
    }
    last = { ...pair, now: now2 };
    return phase;
  };
}
var providerId = "sensevoice-local";
function selection(catalog, waking = false) {
  const choice = catalog?.selection;
  if (choice?.mode !== "explicit" || choice.providerId !== providerId || !["auto", "zh", "en", "yue", "ja", "ko"].includes(choice.language) || !Array.isArray(catalog.providers)) return;
  const choices = catalog.providers.filter((p) => p.id === providerId);
  const provider = choices[0];
  if (choices.length !== 1 || provider.location !== "host-local" || !["SenseVoiceSmall (INT8)", "SenseVoiceSmall (FP32)"].includes(provider.name) || !Array.isArray(provider.languages) || !provider.languages.includes(choice.language) || !["ready", "standby", ...waking ? ["waking"] : []].includes(provider.preparation?.phase)) return;
  const { steps } = provider.preparation;
  if (!Array.isArray(steps) || !["check", "verify"].every((k) => steps.some((s) => s.kind === k && s.status === "complete")) || steps.some((s) => s.kind !== "load" && s.status !== "complete")) return;
  const { maxAudioBytes, maxDurationSeconds } = catalog;
  if (!Number.isSafeInteger(maxAudioBytes) || !Number.isFinite(maxDurationSeconds)) return;
  const seconds = Math.floor(Math.min(10, maxDurationSeconds, (maxAudioBytes - 44) / 32e3));
  if (seconds >= 1) return { language: choice.language, seconds };
}

// src/run.js
var now = () => performance.now();
var halt = (stream) => stream?.getTracks().forEach((track) => track.stop());
var denied = "\u6A29\u9650\u30FB\u63A5\u7D9A\u30FB\u6A5F\u5668\u3001\u307E\u305F\u306F\u7AEF\u672B\u5185\u306E\u97F3\u58F0\u8A2D\u5B9A\u3092\u78BA\u8A8D\u3067\u304D\u306A\u3044\u305F\u3081\u7834\u68C4\u3057\u307E\u3057\u305F\u3002";
var expired = "\u6642\u9593\u5207\u308C\u3067\u3059\u3002\u9332\u97F3\u3084\u4FDD\u7559\u4E2D\u306E\u5185\u5BB9\u3092\u7834\u68C4\u3057\u307E\u3057\u305F\u3002";
function local(remote) {
  return window.isSecureContext && window.top === window && ["127.0.0.1", "[::1]"].includes(location.hostname) && globalThis.__DSH_REMOTE_ACCESS__?.owner === true && remote.$host?.isLoopback === true;
}
var Run = class {
  constructor(remote, actions, emit) {
    this.remote = remote;
    this.actions = actions;
    this.emit = emit;
    this.abort = new AbortController();
    this.signal = this.abort.signal;
    this.key = crypto.randomUUID();
    this.gesture = onePinch();
    this.permissions = [];
    this.phase = "consent";
    this.span = actions.captureInsertion();
    const options = { signal: this.signal };
    const lost = () => this.fail(denied);
    window.addEventListener("blur", lost, options);
    window.addEventListener("pagehide", lost, options);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) lost();
    }, options);
    navigator.mediaDevices?.addEventListener("devicechange", lost, options);
    this.limit(45e3);
  }
  publish(phase, extra = {}) {
    if (this.signal.aborted) return;
    this.phase = phase;
    this.emit({ phase, policy: this.policy, ...extra });
  }
  limit(ms) {
    clearTimeout(this.timer);
    this.due = Math.min(now() + ms, this.authorizationEnds ?? Infinity);
    this.timer = setTimeout(() => this.fail(expired), Math.max(0, this.due - now()));
  }
  guard() {
    if (now() >= this.due) this.fail(expired);
    this.signal.throwIfAborted();
    if (!local(this.remote) || document.hidden || !document.hasFocus() || this.permissions.some((p) => p.state !== "granted")) throw Error();
  }
  fail(message = denied) {
    if (this.signal.aborted) return;
    this.dispose();
    this.emit({ phase: "error", message });
  }
  stopCamera() {
    clearInterval(this.watchdog);
    const video = this.video;
    if (video) {
      if (this.frame !== void 0) video.cancelVideoFrameCallback(this.frame);
      video.pause();
      video.srcObject = null;
    }
    this.video = void 0;
    halt(this.camera);
    this.camera = void 0;
  }
  dispose() {
    if (this.signal.aborted) return;
    this.abort.abort();
    this.ticket = void 0;
    if (this.issued && local(this.remote)) void this.post("drop", void 0, AbortSignal.timeout(1500)).catch(() => {
    });
    clearTimeout(this.timer);
    this.stopCamera();
    void this.recording?.dispose().catch(() => {
    });
    this.recording = void 0;
    this.audio?.fill(0);
    this.audio = void 0;
    this.text = void 0;
    void this.watcher?.dispose().catch(() => {
    });
  }
  async post(op, body, signal = this.signal) {
    const headers = { "x-pinch-recording": this.key };
    if (op === "transcribe") {
      if (!this.ticket || !body) throw Error();
      headers["content-type"] = "audio/wav";
      headers["x-pinch-ticket"] = this.ticket;
      this.ticket = void 0;
    }
    const url = new URL("/tobkiri-pinch-dictation/v1/" + op, location.origin);
    const response = await fetch(url, {
      method: "POST",
      mode: "same-origin",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers,
      body,
      signal
    });
    if (!response.ok) throw Error();
    return response.json();
  }
  async check() {
    this.guard();
    if (!this.issued) {
      this.issued = true;
      this.authorizationEnds = now() + 74e3;
      const { ticket, language, seconds } = await this.post("arm");
      this.guard();
      if (typeof ticket !== "string" || ticket.length !== 36 || !Number.isInteger(seconds) || seconds < 1 || seconds > 10) throw Error();
      this.ticket = ticket;
      this.policy = { language, seconds };
    } else if (!this.same(await this.post("check"))) throw Error();
    this.guard();
    const result = await this.remote.speech.catalog();
    this.guard();
    if (!result?.ok || !this.same(selection(result.value))) throw Error();
  }
  same(policy) {
    return policy && this.policy?.language === policy.language && this.policy.seconds === policy.seconds;
  }
  async watch() {
    try {
      this.watcher = this.remote.$stream({
        name: "Pinch input availability",
        open: (signal) => this.remote.speech.follow(signal),
        ended: () => Error("Speech unavailable"),
        carrierFailed: () => this.fail()
      });
      for await (const item of this.watcher) {
        if (this.signal.aborted) return;
        if (!this.same(selection(item.value, this.phase === "recognizing"))) throw Error();
        item.accept();
      }
    } catch {
    }
    this.fail();
  }
  async permitted(name) {
    const permission = await navigator.permissions.query({ name });
    this.guard();
    if (permission.state !== "granted") throw Error();
    permission.addEventListener("change", () => this.fail(), { signal: this.signal });
    this.permissions.push(permission);
  }
  async microphone() {
    if (this.phase !== "consent") return;
    this.publish("microphone");
    let preview;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !navigator.permissions?.query || !window.MediaRecorder || !window.OfflineAudioContext || !window.AudioContext || !HTMLVideoElement.prototype.requestVideoFrameCallback || !Promise.withResolvers) throw Error();
      if (!Number.isSafeInteger(this.span?.draftRev) || !Number.isSafeInteger(this.span?.start) || this.span.start < 0 || this.span.start !== this.span.end) return this.fail("\u9078\u629E\u7BC4\u56F2\u3092\u89E3\u9664\u3057\u3001\u5165\u529B\u4F4D\u7F6E\u3092\u9078\u3073\u76F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      await this.check();
      this.guard();
      void this.watch();
      this.guard();
      if ((await navigator.permissions.query({ name: "microphone" })).state === "denied") throw Error();
      this.guard();
      preview = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      this.guard();
      const [track] = preview.getAudioTracks();
      if (preview.getTracks().length !== 1 || track.readyState !== "live") throw Error();
      this.device = track.getSettings().deviceId;
      if (!this.device) throw Error();
      halt(preview);
      preview = void 0;
      await this.permitted("microphone");
      this.guard();
      this.publish("ready");
    } catch {
      this.fail();
    } finally {
      halt(preview);
    }
  }
  async cameraOn() {
    if (this.phase !== "ready") return;
    this.publish("camera");
    let stream;
    try {
      await this.check();
      this.guard();
      if ((await navigator.permissions.query({ name: "camera" })).state === "denied") throw Error();
      this.guard();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 20, max: 30 } }
      });
      this.guard();
      const [track] = stream.getVideoTracks();
      if (stream.getTracks().length !== 1 || track.readyState !== "live") throw Error();
      this.camera = stream;
      stream = void 0;
      this.limit(2e4);
      const lost = () => {
        if (this.camera) this.fail();
      };
      for (const event of ["ended", "mute"]) track.addEventListener(event, lost, { signal: this.signal });
      await this.permitted("camera");
      this.guard();
      const video = this.video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = this.camera;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw Error();
      await video.play();
      this.guard();
      this.publish("align");
      let last = now();
      this.watchdog = setInterval(() => {
        if (now() - last > 600 || track.readyState !== "live" || track.muted) this.fail();
      }, 100);
      const frame = () => {
        if (this.signal.aborted || this.video !== video) return;
        try {
          this.guard();
          if (track.muted || track.readyState !== "live" || now() - last > 600) throw Error();
          last = now();
          const scale = Math.min(video.videoWidth / width, video.videoHeight / height);
          context.drawImage(
            video,
            (video.videoWidth - width * scale) / 2,
            (video.videoHeight - height * scale) / 2,
            width * scale,
            height * scale,
            0,
            0,
            width,
            height
          );
          const pixels = context.getImageData(0, 0, width, height).data;
          context.clearRect(0, 0, width, height);
          let pair;
          try {
            pair = markers(pixels);
          } finally {
            pixels.fill(0);
          }
          const action = this.gesture(pair, last);
          if (action === "discard") return this.fail("\u76EE\u5370\u3092\u898B\u5931\u3063\u305F\u305F\u3081\u7834\u68C4\u3057\u307E\u3057\u305F\u3002");
          if (action === "stop") {
            void this.finish();
            return;
          }
          if (action === "start") void this.begin();
          if (!this.camera) return;
          this.publish(action === "armed" ? "armed" : this.phase, {
            pair,
            left: Math.ceil((this.due - last) / 1e3)
          });
          this.frame = video.requestVideoFrameCallback(frame);
        } catch {
          this.fail();
        }
      };
      this.frame = video.requestVideoFrameCallback(frame);
    } catch {
      this.fail();
    } finally {
      halt(stream);
    }
  }
  async begin() {
    if (this.phase !== "armed") return this.fail();
    this.publish("starting");
    try {
      this.guard();
      this.limit(Math.min(this.policy.seconds * 1e3, this.due - now()));
      this.recording = new Recording(() => {
      }, this.device);
      await this.recording.start(() => this.fail());
      this.guard();
      this.publish("recording");
    } catch {
      this.fail();
    }
  }
  async finish() {
    if (this.phase !== "recording") return this.fail();
    this.publish("stopping");
    this.stopCamera();
    let wav;
    try {
      this.guard();
      this.limit(4e3);
      wav = await this.recording.stop(this.policy.seconds);
      this.guard();
      this.recording = void 0;
      if (wav.length < 8044 || wav.length > this.policy.seconds * 32e3 + 44) throw Error();
      this.audio = wav;
      wav = void 0;
      this.limit(2e4);
      this.publish("recorded", { duration: ((this.audio.length - 44) / 32e3).toFixed(1) });
    } catch {
      this.fail();
    } finally {
      wav?.fill(0);
    }
  }
  async recognize() {
    if (this.phase !== "recorded") return;
    this.publish("recognizing");
    try {
      await this.check();
      this.guard();
      this.limit(3e4);
      const transfer = this.post("transcribe", this.audio);
      this.audio.fill(0);
      this.audio = void 0;
      const result = await transfer;
      this.guard();
      await this.check();
      this.guard();
      const text = result?.text;
      if (typeof text !== "string" || !text.trim() || text.length > 4e3) throw Error();
      this.text = text;
      this.limit(3e4);
      this.publish("result", { text });
    } catch {
      this.fail();
    }
  }
  async insert() {
    if (this.phase !== "result") return;
    this.publish("inserting");
    try {
      await this.check();
      this.guard();
      if (!this.actions.insertText(this.text, this.span)) return this.fail("\u4E0B\u66F8\u304D\u304C\u5909\u308F\u3063\u305F\u305F\u3081\u3001\u633F\u5165\u305B\u305A\u7834\u68C4\u3057\u307E\u3057\u305F\u3002");
      this.dispose();
      this.emit({ phase: "done" });
    } catch {
      this.fail();
    }
  }
};

// src/client.jsx
var copy = {
  consent: "\u4ECA\u56DE\u306F\u3001\u89AA\u6307\u3068\u4EBA\u5DEE\u3057\u6307\u306B\u540C\u3058\u5927\u304D\u3055\u306E\u30D4\u30F3\u30AF\u3068\u7DD1\u306E\u4E38\u3044\u30B7\u30FC\u30EB\u3092\u4ED8\u3051\u3066\u304F\u3060\u3055\u3044\u3002\u7D20\u624B\u3067\u306F\u4F7F\u3048\u307E\u305B\u3093\u3002",
  microphone: "\u97F3\u58F0\u8A2D\u5B9A\u3068\u30DE\u30A4\u30AF\u306E\u8A31\u53EF\u3092\u78BA\u8A8D\u3057\u3066\u3044\u307E\u3059\u3002",
  ready: "\u30DE\u30A4\u30AF\u3092\u89E3\u653E\u3057\u307E\u3057\u305F\u3002\u6B21\u306F\u30AB\u30E1\u30E9\u3092\u6700\u957720\u79D2\u3060\u3051\u4F7F\u3044\u307E\u3059\u3002",
  camera: "\u30AB\u30E1\u30E9\u306E\u8A31\u53EF\u3092\u78BA\u8A8D\u3057\u3066\u3044\u307E\u3059\u3002",
  align: "\u8272\u5370\u3092\u96E2\u3057\u305F\u307E\u307E\u67A0\u306B\u6620\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
  armed: "\u3086\u3063\u304F\u308A\u3064\u307E\u307F\u3001\u9332\u97F3\u4E2D\u3068\u8868\u793A\u3055\u308C\u308B\u307E\u3067\u5F85\u3063\u3066\u304F\u3060\u3055\u3044\u3002",
  starting: "\u30DE\u30A4\u30AF\u306E\u6E96\u5099\u4E2D\u3067\u3059\u3002\u307E\u3060\u8A71\u3055\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002",
  recording: "\u9332\u97F3\u4E2D\u3067\u3059\u3002\u6307\u3092\u96E2\u3059\u3068\u505C\u6B62\u3057\u307E\u3059\u3002",
  stopping: "\u9332\u97F3\u3092\u7D42\u4E86\u3057\u3066\u3044\u307E\u3059\u3002",
  recorded: "\u9332\u97F3\u3092\u505C\u6B62\u3057\u307E\u3057\u305F\u3002\u30AB\u30E1\u30E9\u30FB\u30DE\u30A4\u30AF\u3092\u89E3\u653E\u3057\u307E\u3057\u305F\u3002",
  recognizing: "\u7AEF\u672B\u5185\u306E\u6587\u5B57\u8D77\u3053\u3057\u7D50\u679C\u3092\u5F85\u3063\u3066\u3044\u307E\u3059\u3002",
  result: "\u8A8D\u8B58\u7D50\u679C\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u633F\u5165\u5F8C\u3082\u5165\u529B\u6B04\u3067\u7DE8\u96C6\u3067\u304D\u307E\u3059\u3002",
  inserting: "\u5165\u529B\u4F4D\u7F6E\u3092\u78BA\u8A8D\u3057\u3066\u3044\u307E\u3059\u3002"
};
var button = {
  color: "inherit",
  font: "inherit",
  fontSize: 13,
  padding: "7px 11px",
  border: "1px solid #8493a577",
  borderRadius: 9,
  background: "transparent",
  cursor: "pointer"
};
function Guide({ pair }) {
  return /* @__PURE__ */ import_react.default.createElement("div", { "aria-hidden": "true", style: {
    position: "relative",
    background: "#132136",
    width: 200,
    height: 150,
    borderRadius: 12,
    margin: "0 auto"
  } }, pair ? [pair.a, pair.b].map(({ x, y, r }, i) => /* @__PURE__ */ import_react.default.createElement("span", { key: i, style: {
    position: "absolute",
    top: y * 1.25,
    left: (160 - x) * 1.25,
    background: i ? "#45df88" : "#ff5595",
    width: 2.5 * r,
    height: 2.5 * r,
    borderRadius: "50%",
    transform: "translate(-50%,-50%)"
  } })) : /* @__PURE__ */ import_react.default.createElement("span", { style: { position: "absolute", inset: "40% 0", textAlign: "center", color: "white" } }, "\u25CF\u3000\u8272\u5370\u3092\u63A2\u3057\u3066\u3044\u307E\u3059\u3000\u25CF"));
}
function Control({ actions, scope }) {
  const ref = (0, import_react.useRef)(null);
  const dialog = (0, import_react.useRef)(null);
  const [ui, show] = (0, import_react.useState)(null);
  const close = () => {
    ref.current?.dispose();
    ref.current = null;
    show(null);
  };
  const shown = !!ui;
  (0, import_react.useLayoutEffect)(() => {
    if (!shown) return;
    const element = dialog.current;
    if (!element?.showModal) {
      close();
      return;
    }
    element.showModal();
    const reset = scope.on("connection/reset", close);
    return () => {
      reset();
      ref.current?.dispose();
      ref.current = null;
      element.close();
    };
  }, [shown, scope]);
  if (!ui) return /* @__PURE__ */ import_react.default.createElement(
    "button",
    {
      type: "button",
      style: { ...button, display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 6px", whiteSpace: "nowrap" },
      "aria-label": "\u30D4\u30F3\u30C1\u9332\u97F3\uFF08\u8272\u5370\uFF09",
      title: "\u30D4\u30F3\u30C1\u9332\u97F3\uFF08\u8272\u5370\uFF09",
      onMouseDown: (e) => e.preventDefault(),
      onClick: (event) => {
        if (!event.isTrusted || ref.current || !local(scope.remote) || !document.hasFocus()) return;
        const run = new Run(scope.remote, actions, (next) => {
          if (ref.current === run) next.phase === "done" ? close() : show(next);
        });
        ref.current = run;
        show({ phase: "consent" });
      }
    },
    /* @__PURE__ */ import_react.default.createElement("span", { "aria-hidden": "true", style: { color: "#d5487f", fontSize: 11 } }, "\u25CF", /* @__PURE__ */ import_react.default.createElement("span", { style: { color: "#1b9554" } }, "\u25CF")),
    "\u30D4\u30F3\u30C1"
  );
  const { phase, policy, left, pair } = ui;
  const active = ["align", "armed", "starting", "recording"].includes(phase);
  const recordingClock = phase === "starting" || phase === "recording";
  return /* @__PURE__ */ import_react.default.createElement(
    "dialog",
    {
      ref: dialog,
      "aria-label": "\u4ECA\u56DE\u3060\u3051\u306E\u30D4\u30F3\u30C1\u9332\u97F3",
      onCancel: (e) => {
        e.preventDefault();
        close();
      },
      onKeyDown: (e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      },
      style: {
        color: "inherit",
        background: "var(--dsw-alias-bg-body, Canvas)",
        border: "1px solid #8191a777",
        borderRadius: 18,
        margin: "auto",
        padding: 22,
        width: "min(420px, 90vw)",
        boxSizing: "border-box",
        fontSize: 14,
        lineHeight: 1.6,
        overflowWrap: "anywhere",
        boxShadow: "0 18px 65px #1115"
      }
    },
    /* @__PURE__ */ import_react.default.createElement("div", { style: { display: "grid", gap: 12 } }, /* @__PURE__ */ import_react.default.createElement("strong", { style: { fontSize: 17 } }, "\u30D4\u30F3\u30C1\u9332\u97F3 \xB7 \u4ECA\u56DE\u306E1\u56DE\u3060\u3051"), /* @__PURE__ */ import_react.default.createElement("div", { role: "status" }, ui.message ?? copy[phase]), phase === "consent" && /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, /* @__PURE__ */ import_react.default.createElement("div", null, "\u30AB\u30E1\u30E9\u306F\u8272\u5370\u306E\u691C\u51FA\u3060\u3051\u306B\u4F7F\u3044\u3001\u6620\u50CF\u3092\u4FDD\u5B58\u30FB\u9001\u4FE1\u3057\u307E\u305B\u3093\u3002\u3064\u307E\u3080\u3068\u9332\u97F3\u3001\u96E2\u3059\u3068\u505C\u6B62\u3002\u9332\u97F3\u306F\u6307\u793A\u3059\u308B\u307E\u3067\u30D6\u30E9\u30A6\u30B6\u30FC\u5185\u306B\u7F6E\u304D\u307E\u3059\u3002"), /* @__PURE__ */ import_react.default.createElement("label", null, /* @__PURE__ */ import_react.default.createElement(
      "input",
      {
        type: "checkbox",
        checked: !!ui.local,
        onChange: (e) => show({ ...ui, local: e.target.checked })
      }
    ), " \u540C\u3058\u7AEF\u672B\u306E DSH \u306B\u76F4\u63A5\u63A5\u7D9A\u3057\u3066\u3044\u307E\u3059\u3002\u8EE2\u9001\u3084\u30C8\u30F3\u30CD\u30EB\u306F\u4F7F\u3063\u3066\u3044\u307E\u305B\u3093\u3002")), policy && phase !== "error" && /* @__PURE__ */ import_react.default.createElement("small", null, "\u7AEF\u672B\u5185 SenseVoice \xB7 ", policy.language, " \xB7 \u9332\u97F3\u306F\u6700\u9577", policy.seconds, "\u79D2"), active && /* @__PURE__ */ import_react.default.createElement(import_react.default.Fragment, null, /* @__PURE__ */ import_react.default.createElement(Guide, { pair }), /* @__PURE__ */ import_react.default.createElement("div", null, "\u30AB\u30E1\u30E9\u4F7F\u7528\u4E2D ", phase === "recording" && "\xB7 \u30DE\u30A4\u30AF\u4F7F\u7528\u4E2D", " ", left !== void 0 && (recordingClock ? "\xB7 \u9332\u97F3\u4E0A\u9650\u307E\u3067" + Math.min(left, policy.seconds) : "\xB7 \u30AB\u30E1\u30E9\u306F\u6B8B\u308A" + left) + "\u79D2")), phase === "recorded" && /* @__PURE__ */ import_react.default.createElement("div", null, "\u300C\u7AEF\u672B\u5185\u3067\u6587\u5B57\u8D77\u3053\u3057\u300D\u3092\u62BC\u3059\u3068\u3001", ui.duration, "\u79D2\u306E\u9332\u97F3\u3092\u30D6\u30E9\u30A6\u30B6\u30FC\u304B\u3089\u540C\u3058\u7AEF\u672B\u306E DSH Host\uFF08", location.host, "\uFF09\u30781\u56DE\u6E21\u3057\u307E\u3059\u3002\u9078\u3079\u308B\u6642\u9593\u306F\u6700\u957720\u79D2\u3067\u3059\u3002"), phase === "result" && /* @__PURE__ */ import_react.default.createElement("output", { style: {
      whiteSpace: "pre-wrap",
      maxHeight: "25vh",
      overflow: "auto",
      padding: 10,
      borderRadius: 8,
      background: "#8191a720"
    } }, ui.text), /* @__PURE__ */ import_react.default.createElement("small", null, "\u76EE\u5370\u3092\u898B\u5931\u3063\u305F\u5834\u5408\u3084\u6642\u9593\u5207\u308C\u306F\u3001\u3053\u306E\u753B\u9762\u306E\u4FDD\u7559\u5185\u5BB9\u3092\u7834\u68C4\u3057\u307E\u3059\u3002\u4F1A\u8A71\u306B\u306F\u9001\u4FE1\u3057\u307E\u305B\u3093\u3002", ["recorded", "recognizing", "result", "inserting", "error"].includes(phase) && "DSH Host \u306B\u6E21\u3057\u305F\u97F3\u58F0\u306F\u3001\u53D6\u308A\u6D88\u3057\u3066\u3082\u56DE\u53CE\u3067\u304D\u307E\u305B\u3093\u3002"), /* @__PURE__ */ import_react.default.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 8 } }, /* @__PURE__ */ import_react.default.createElement("button", { type: "button", style: button, onClick: close }, "\u9589\u3058\u3066\u7834\u68C4"), [
      ["consent", "\u30DE\u30A4\u30AF\u3060\u3051\u8A31\u53EF\u3059\u308B", "microphone"],
      ["ready", "\u30AB\u30E1\u30E9\u3092\u8A31\u53EF\u3057\u3066\u5F85\u6A5F", "cameraOn"],
      ["recorded", "\u7AEF\u672B\u5185\u3067\u6587\u5B57\u8D77\u3053\u3057", "recognize"],
      ["result", "\u8349\u7A3F\u306B\u633F\u5165", "insert"]
    ].map(([state, title, method]) => phase !== state ? null : /* @__PURE__ */ import_react.default.createElement(
      "button",
      {
        key: state,
        type: "button",
        disabled: state === "consent" && !ui.local,
        style: { ...button, background: "#155c64", color: "#fff", opacity: state === "consent" && !ui.local ? 0.5 : 1 },
        onClick: (event) => {
          if (event.isTrusted) void ref.current?.[method]();
        }
      },
      title
    ))))
  );
}
var inject = [];
function apply(ctx) {
  ctx.inject(["remote", "remote.speech", "slots"], (scope) => {
    function Dock({ sessionId, useSession, useInput, inputActions, useSessions, usePanelInfo, useAccess }) {
      const session = useSession((s) => s);
      const phase = useInput((s) => s.phase);
      const rev = useInput((s) => s.draftRev);
      const main = useSessions((s) => (s.byId[sessionId]?.retainedBy.mainView ?? 0) > 0);
      const visible = usePanelInfo((p) => p.activePanelId === null);
      const allowed = useAccess("speech/transcribe");
      const writable = useAccess("session/prompt");
      if (!allowed || !writable || !main || !visible || !local(scope.remote) || session.sessionId !== sessionId || session.removed || session.running || session.subagent || session.openState !== "open" || phase !== "plain") return null;
      return /* @__PURE__ */ import_react.default.createElement(Control, { key: sessionId + ":" + rev, actions: inputActions, scope });
    }
    const name = "conversation.input.left";
    scope.slots.inject(name, () => scope.slots.register({ name, id: "tobkiri-pinch-dictation", order: 268 }, Dock));
  });
}
return module.exports; } });
