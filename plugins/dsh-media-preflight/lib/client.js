// The DSH entry point installs only a launcher. The contract and the offline
// transport run in a separate, non-networked frame, never in the Host.
(() => {
  function media() {
    const models = Object.freeze([
      { task: 'image', id: 'fal-ai/flux/schnell', title: 'fal · FLUX Schnell',
        output: 'PNG', mime: 'image/png', limit: '512×512 / 1 枚 / 4 ステップ' },
      { task: 'video', id: 'fal-ai/ltx-video', title: 'fal · LTX Video',
        output: 'WebM', mime: 'video/webm', limit: '1 本 / 30 ステップ / 参照先は取得しません' },
      { task: 'music', id: 'fal-ai/stable-audio', title: 'fal · Stable Audio',
        output: 'WAV', mime: 'audio/wav', limit: '1〜3 秒 / 100 ステップ' },
      { task: 'music', id: 'stable-audio-2.5', title: 'Stability AI · Stable Audio 2.5',
        output: 'WAV', mime: 'audio/wav', limit: '1〜3 秒 / 8 ステップ', multipart: true },
    ].map(Object.freeze));
    const options = Object.freeze(['ok', 'auth', 'limit', 'retired', 'lost', 'format']);
    const fail = code => { throw new Error(code); };
    const check = value => { if (!value) fail('format'); };
    const toText = bytes => {
      let data = '';
      for (let i = 0; i < bytes.length; i += 8192)
        data += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(data);
    };
    const fromText = data => Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const max = 600 * 1024;

    function fields(input) {
      if (!input || Object.keys(input).sort().join(',') !== 'model,option,prompt,scenario,task') fail('settings');
      const { task, model, prompt, option, scenario } = input;
      const spec = models.find(item => item.id === model && item.task === task);
      if (!spec || !options.includes(scenario) || !Number.isInteger(option) || option < 1 ||
          option > (task === 'music' ? 3 : 65535)) fail('settings');
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 320 ||
          new TextEncoder().encode(prompt).length > 320 || /[\p{C}\u2028\u2029]/u.test(prompt) ||
          /(?:https?:\/\/|(?:api[_ -]?key|password|secret|authorization|token)\s*[:=]|\bbearer\s+)/i.test(prompt)) fail('prompt');
      let body;
      if (task === 'image') body = { prompt, seed: option, image_size: { width: 512, height: 512 }, num_images: 1,
        num_inference_steps: 4, output_format: 'png', sync_mode: true, enable_safety_checker: true };
      else if (task === 'video') body = { prompt, seed: option, num_inference_steps: 30, enable_safety_checker: true };
      else if (!spec.multipart) body = { prompt, seconds_total: option, steps: 100, sync_mode: true, enable_safety_checker: true };
      else body = { prompt, model, output_format: 'wav', duration: String(option), steps: '8' };
      return { spec, body, scenario, option };
    }

    // Compile the native body, not a chat request. No HTTP client and no key
    // argument: authorization describes the required scheme, not a credential.
    function wire(plan) {
      const { spec, body } = plan;
      const headers = { Accept: spec.multipart ? 'audio/*' : 'application/json',
        Authorization: spec.multipart ? 'Bearer <not-set>' : 'Key <not-set>' };
      const endpoint = spec.multipart ? 'https://api.stability.ai/v2beta/audio/stable-audio-2/text-to-audio'
        : 'https://fal.run/' + spec.id;
      if (!spec.multipart) {
        headers['Content-Type'] = 'application/json';
        return { method: 'POST', endpoint, headers, body: JSON.stringify(body) };
      }
      const form = new FormData();
      for (const [key, value] of Object.entries(body)) form.append(key, value);
      // FormData owns its multipart boundary.
      return { method: 'POST', endpoint, headers, body: form };
    }

    // Local fixtures only: two-tone indexed PNG, one second of VP8 test
    // colours, and a quiet stereo PCM marker. Not provider-generated content.
    function sample(plan) {
      if (plan.spec.task === 'image') return fromText(
        'iVBORw0KGgoAAAANSUhEUgAAAgAAAAIAAQMAAADOtka5AAAABlBMVEUVPVml7tMZXNR/AAAAgUlEQVR4nO3MMQEAAAwCIPuX3jp4' +
        'eUAAEgAAWHUtgUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAg' +
        'EAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFAMB0AAMCeB0vX8jfSLMVFAAAAAElFTkSuQmCC');
      if (plan.spec.task === 'video') return fromText(
        'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAANBEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZU' +
        'rmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggMY7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
        'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRM' +
        'YXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+OD' +
        'hAnvIargkLCBYLqBNpqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ih' +
        'RaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2dUGq54EAo0DtgQAAgPAIAJ0BKmAANgAARwiFhYiFhIgCAgMgdeP6' +
        'r+IGqK8rZIDkgPSe+SqRoD/CP5hvAMrBkg36TNRXpUB/0cRM0k6wlrzTQkM5YOvdQJCfPVIqAP7/9l3/5q//f/8cfV8uT/aiP/lX' +
        '4a8ERzxR/rezRxeLmv/wd2TuhuaoZfxpH605vLv8xd///Bu//lvsc/7iH/+OuX2ezjf8UWwIF/p62Tuojms0x7vjDmnDNZYXt71/' +
        'NpTSX5uf51tkf23Jfob+6/8EVv+RR7PLUW3DcUXtbYtpv9fQQ45L+5OH0o6/u+hX5gZpXhlJYowAo6GBAKcAEQIAARAQABgAHDAv' +
        '9AAFnRRtkA67/uahg+txEACjnoEBTQARAgAFEBAAGAAbQC/0AARiURAAD3pzWv4gAKPCgQH0gPADAJ0BKmAANgAARwiFhYiFhIgC' +
        'AgJ1qgP4AgbBLNPqHDhw4cOHDhkA/v6uLH/lnz+Gzqc/+mkeNI8aR8poo5aBApsA0QEAARAQABgAGFgv9AAIhSgAo5aBA0EA0QEA' +
        'ARAQABgAGFgv9AAIhSgAHFO7a6S7j7OBALeK94EB8YIBaPCBA7uRs4IB9LeL94EB8YIBaPCCATY=');
      const size = plan.option * 44100 * 4;
      const bytes = new Uint8Array(size + 44), data = new DataView(bytes.buffer);
      bytes.set(new TextEncoder().encode('RIFF    WAVEfmt '));
      bytes.set(new TextEncoder().encode('data'), 36);
      for (const [offset, value] of [[4, size + 36], [16, 16], [24, 44100], [28, 176400], [40, size]])
        data.setUint32(offset, value, true);
      for (const [offset, value] of [[20, 1], [22, 2], [32, 4], [34, 16]]) data.setUint16(offset, value, true);
      for (let n = 0; n < 44100 * plan.option; n++) {
        const strength = Math.min(1, n / 500, (size / 4 - n) / 500);
        const value = Math.round(1400 * strength * Math.sin(n * Math.PI / 50));
        data.setInt16(44 + n * 4, value, true);
        data.setInt16(46 + n * 4, value, true);
      }
      return bytes;
    }

    // This sentinel is a JSON reference. Never navigate to it or turn any
    // response-provided URL into a media source, even if it looks local.
    const videoRef = 'https://fixture.invalid/ltx/one.webm';
    async function fixture(plan, request) {
      const { spec, scenario } = plan, expected = wire(plan);
      if (request.endpoint !== expected.endpoint || request.method !== expected.method ||
          JSON.stringify(request.headers) !== JSON.stringify(expected.headers)) fail('changed');
      let payload;
      try {
        if (spec.multipart) {
          const form = await new Response(request.body).formData();
          check([...form].length === Object.keys(plan.body).length);
          payload = Object.fromEntries(form);
        } else payload = JSON.parse(request.body);
      } catch { fail('format'); }
      check(JSON.stringify(payload) === JSON.stringify(plan.body));
      if (scenario === 'auth') return { status: 401 };
      if (scenario === 'limit') return { status: 429 };
      if (scenario === 'retired') return { status: 410 };
      if (scenario === 'lost') return { status: 202 };
      if (scenario === 'format') return { status: 200, type: 'text/plain' };
      const bytes = sample(plan);
      if (spec.multipart) return { status: 200, type: spec.mime, bytes, finish: 'SUCCESS', seed: 1 };
      const file = { content_type: spec.mime, file_size: bytes.length,
        url: spec.task === 'video' ? videoRef : 'data:' + spec.mime + ';base64,' + toText(bytes) };
      let body;
      if (spec.task === 'image') body = { images: [file], seed: payload.seed, timings: {},
        has_nsfw_concepts: [false], prompt: payload.prompt };
      else if (spec.task === 'video') body = { video: file, seed: payload.seed };
      else body = { audio_file: file };
      return { status: 200, type: 'application/json', json: JSON.stringify(body) };
    }

    function result(plan, response) {
      if (response.status === 401) fail('auth');
      if (response.status === 402 || response.status === 429) fail('limit');
      if (response.status === 410) fail('retired');
      if (response.status === 202 || response.status >= 500) fail('unknown');
      if (response.status !== 200) fail('failed');
      const { spec } = plan;
      const expected = sample(plan);
      let bytes;
      if (spec.multipart) {
        check(response.type === spec.mime && response.finish === 'SUCCESS' && Number.isInteger(response.seed));
        bytes = response.bytes;
      } else {
        check(response.type === 'application/json' && typeof response.json === 'string' && response.json.length < 2 * max);
        let body;
        try { body = JSON.parse(response.json); } catch { fail('format'); }
        if (spec.task === 'image') check(Array.isArray(body?.images) && body.images.length === 1 &&
          Array.isArray(body.has_nsfw_concepts) && body.has_nsfw_concepts.length === 1 &&
          body.has_nsfw_concepts[0] === false && body.prompt === plan.body.prompt && body.timings &&
          typeof body.timings === 'object' && !Array.isArray(body.timings));
        if (spec.task !== 'music') check(body?.seed === plan.option);
        const file = spec.task === 'image' ? body.images[0] : spec.task === 'video' ? body.video : body?.audio_file;
        check(file?.content_type === spec.mime && file.file_size === expected.length);
        if (spec.task === 'video') {
          check(file.url === videoRef);
          bytes = expected; // Only the one compiled-in reference resolves.
        } else {
          const prefix = 'data:' + spec.mime + ';base64,';
          check(typeof file.url === 'string' && file.url.startsWith(prefix));
          try { bytes = fromText(file.url.slice(prefix.length)); } catch { fail('format'); }
        }
      }
      check(bytes instanceof Uint8Array && bytes.length <= max && bytes.length === expected.length &&
        expected.every((b, i) => b === bytes[i]));
      return new Blob([bytes], { type: spec.mime });
    }

    // Each review owns exactly one simulation. Even a lost response requires
    // a new explicit review; no endpoint switch, poller or retry exists.
    function review(input, now = () => performance.now()) {
      const plan = fields(input);
      const created = now(), lifetime = 60000;
      const { method, endpoint, headers } = wire(plan);
      const details = Object.freeze({
        method, endpoint, accept: headers.Accept, authorization: headers.Authorization,
        type: plan.spec.multipart ? 'multipart/form-data' : headers['Content-Type'],
        body: Object.freeze({ ...plan.body, prompt: '[' + new TextEncoder().encode(plan.body.prompt).length + ' bytes]' }),
      });
      let used = false;
      async function run(current, signal, progress, inspect, delay = pause) {
        if (used) fail('used');
        used = true;
        const other = fields(current);
        if (plan.spec !== other.spec || plan.scenario !== other.scenario ||
            JSON.stringify(plan.body) !== JSON.stringify(other.body)) fail('changed');
        if (now() - created >= lifetime || now() < created) fail('expired');
        function active() { if (signal.aborted) fail('cancelled'); }
        active();
        progress('accepted');
        await delay();
        active();
        progress('running');
        active();
        const response = await fixture(plan, wire(plan));
        await delay();
        active();
        const blob = result(plan, response);
        const decoded = await inspect(blob);
        active();
        if (!decoded) fail('decode');
        return { mime: blob.type, size: blob.size, source: plan.spec.title };
      }
      return { details, run, expiresAt: created + lifetime };
    }
    function pause() { return new Promise(resolve => setTimeout(resolve, 430)); }
    return { models, options, review, fields, wire, fixture, result };
  }

  function mount(api) {
    const by = id => document.getElementById(id);
    const task = by('task'), model = by('model'), prompt = by('prompt'), option = by('option');
    const scenario = by('scenario'), settings = by('settings'), preview = by('preview');
    const details = by('details'), status = by('status'), run = by('run'), stop = by('stop');
    const notices = new Map(Object.entries({
      settings: '媒体、対応モデル、指定範囲の数値を確認してください。',
      prompt: '1〜320 バイトの説明を入力してください。URL・認証設定・制御文字は対象外です。',
      expired: '確認の期限切れです。もう一度確認してください。', retired: '合成応答：提供終了（410）。',
      used: 'この確認は使用済みです。', changed: '内容が変わりました。もう一度確認してください。',
      cancelled: 'ローカル試験を取り消しました。', decode: 'このブラウザーで見本を再生・表示できません。',
      format: '合成応答：未対応の形式または見本と一致しない内容です。', auth: '合成応答：認証失敗。',
      limit: '合成応答：利用上限超過。', unknown: '合成応答：結果不明。受理だけでは完了を確認できません。',
      failed: '試験に失敗しました。',
    }));
    let ticket, controller, url, expiry;
    function read() {
      return { task: task.value, model: model.value, prompt: prompt.value,
        option: option.valueAsNumber, scenario: scenario.value };
    }
    function release() {
      const player = preview.firstElementChild;
      if (player) {
        player.pause?.();
        player.removeAttribute('src');
        player.load?.();
      }
      preview.replaceChildren();
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    }
    function clear() {
      clearTimeout(expiry);
      controller?.abort();
      controller = ticket = undefined;
      release();
      run.disabled = true;
      stop.hidden = true;
      settings.disabled = false;
      details.textContent = '選択したモデルの宛先・認証方式・変換後の項目がここに表示されます。';
      status.textContent = '';
    }
    function reset() {
      clear();
      task.value = '';
      model.replaceChildren(new Option('先に媒体を選択', ''));
      option.value = prompt.value = '';
      scenario.value = 'ok';
      by('count').textContent = '0 / 320 B';
      by('cap').textContent = '会話用のモデル一覧と設定は変更しません。';
      by('label').textContent = 'パラメーター';
      model.disabled = option.disabled = true;
    }
    settings.oninput = () => {
      clear();
      by('count').textContent = new TextEncoder().encode(prompt.value).length + ' / 320 B';
    };
    task.onchange = () => {
      if (!task.value) return reset();
      clear();
      prompt.value = '';
      by('count').textContent = '0 / 320 B';
      scenario.value = 'ok';
      model.replaceChildren(new Option('モデルを選択', ''));
      for (const item of api.models.filter(m => m.task === task.value))
        model.add(new Option(item.title, item.id));
      model.disabled = false;
      option.disabled = true;
      option.value = '';
      by('cap').textContent = 'モデルを選ぶと出力と試験範囲が表示されます。';
      by('label').textContent = task.value === 'music' ? 'リクエスト秒数（1〜3）' : 'シード（1〜65535）';
    };
    model.onchange = () => {
      clear();
      const item = api.models.find(m => m.id === model.value && m.task === task.value);
      option.disabled = !item;
      option.max = task.value === 'music' ? 3 : 65535;
      option.value = item ? '1' : '';
      by('cap').textContent = item ? item.output + ' ・ ' + item.limit : 'モデルを選択してください。';
    };
    function error(e) {
      status.textContent = notices.get(e?.message) || notices.get('failed');
    }
    by('review').onclick = () => {
      clear();
      try {
        ticket = api.review(read());
        const d = ticket.details;
        details.textContent = [d.method + ' ' + d.endpoint, d.type, 'Accept: ' + d.accept,
          'Authorization: ' + d.authorization, '', JSON.stringify(d.body, null, 2)].join('\n');
        run.disabled = false;
        status.textContent = '変換済み。実サービスの利用可否は未確認です。60 秒以内にローカルで 1 回だけ試せます。';
        const reviewed = ticket;
        function expire() {
          if (ticket !== reviewed) return;
          const remaining = Math.ceil(reviewed.expiresAt - performance.now());
          if (remaining > 0) { expiry = setTimeout(expire, remaining); return; }
          clear();
          status.textContent = notices.get('expired');
        }
        expire();
      } catch (err) { error(err); }
    };

    // A status code or blob alone cannot prove this browser can show it.
    function inspect(blob, signal) {
      const kind = blob.type === 'image/png' ? 'img' : blob.type === 'video/webm' ? 'video' : 'audio';
      const player = document.createElement(kind);
      player.hidden = true;
      if (kind === 'img') player.alt = '固定の試験用画像';
      else {
        player.controls = true;
        player.preload = 'auto';
        player.disableRemotePlayback = player.disablePictureInPicture = true;
        player.setAttribute('controlslist', 'nodownload noremoteplayback nofullscreen');
      }
      preview.appendChild(player);
      url = URL.createObjectURL(blob);
      return new Promise(resolve => {
        const end = ok => {
          clearTimeout(timer);
          player.onload = player.onloadeddata = player.onerror = null;
          signal.removeEventListener('abort', stopLoading);
          resolve(ok);
        };
        const stopLoading = () => end(false);
        const timer = setTimeout(stopLoading, 5000);
        signal.addEventListener('abort', stopLoading);
        player.onerror = stopLoading;
        player.onload = () => end(kind === 'img' && player.naturalWidth === 512 && player.naturalHeight === 512);
        player.onloadeddata = () => end(kind === 'audio' ? Math.abs(player.duration - option.valueAsNumber) < 0.05 :
          player.videoWidth === 96 && player.videoHeight === 54 && Math.abs(player.duration - 1) < 0.05);
        player.src = url;
      });
    }
    run.onclick = async () => {
      if (!ticket || controller) return;
      const current = ticket;
      clearTimeout(expiry);
      ticket = undefined;
      const token = controller = new AbortController();
      settings.disabled = run.disabled = true;
      stop.hidden = false;
      try {
        const result = await current.run(read(), token.signal,
          phase => { status.textContent = phase === 'accepted' ? 'ローカル試験：受理' : 'ローカル試験：実行中'; },
          blob => inspect(blob, token.signal));
        if (token !== controller) return;
        preview.firstElementChild.hidden = false;
        status.textContent = '試験完了 ・ 固定見本（生成物ではありません）\n' +
          result.source + ' 仕様 / ' + result.mime + ' / ' + result.size + ' B';
      } catch (err) {
        if (token !== controller) return;
        release();
        error(err);
      } finally {
        if (controller === token) {
          controller = undefined;
          settings.disabled = false;
          stop.hidden = true;
        }
      }
    };
    stop.onclick = () => { clear(); status.textContent = notices.get('cancelled'); };
    by('reset').onclick = reset;
    for (const kind of ['drop', 'dragover']) document.addEventListener(kind, event => event.preventDefault());
    window.addEventListener('pagehide', reset);
    reset();
  }

  function frame() {
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
    // The source is entirely static, before there is any user input.
    const source = '(' + mount.toString() + ')((' + media.toString() + ')());';
    return [
      '<!doctype html><html lang="ja"><head><meta charset="utf-8">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\';' +
        ' img-src blob:; media-src blob:; style-src \'nonce-' + nonce + '\'; script-src \'nonce-' + nonce + '\'">',
      '<style nonce="' + nonce + '">',
      ':root{color-scheme:light dark;--line:#8595a75c;--ink:light-dark(#045a55,#84dfcb)}',
      '*{box-sizing:border-box}body{margin:0;padding:0 18px 16px;background:Canvas;color:CanvasText;font:14px/1.55 system-ui,sans-serif}',
      '.notice{padding:10px 13px;margin:0 0 15px;background:#10a28318;border-radius:10px;color:var(--ink)}',
      '.grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}',
      'fieldset{border:0;padding:0;margin:0;min-width:0}label{display:block;font-weight:600;margin-bottom:11px}',
      'select,input,button{color:inherit;background:Canvas;border:1px solid var(--line);border-radius:8px;font:inherit;',
      'font-weight:400;padding:9px;display:block;width:100%;margin-top:4px}button{cursor:pointer;width:auto;padding:8px 13px}',
      'button:disabled{opacity:.5;cursor:not-allowed}.primary{background:#076e63;color:white;border-color:#076e63}',
      'section{min-width:0;border-left:1px solid var(--line);padding-left:18px}pre{overflow-wrap:anywhere;white-space:pre-wrap;',
      'font:12px/1.5 ui-monospace,monospace;background:#8495ab15;border-radius:8px;padding:11px;margin:6px 0;min-height:70px}',
      'small{font-weight:400}#count{float:right}#cap{margin:-4px 0 10px;font-size:12px;color:var(--ink)}',
      '.actions{display:flex;gap:8px;flex-wrap:wrap}#status{white-space:pre-line;font-weight:600;margin:10px 0 6px}',
      'img,video,audio{max-height:118px;max-width:100%;border-radius:7px}video{width:100%;background:#113851}',
      '[hidden]{display:none}@media(max-width:610px){.grid{display:block}section{padding:0;margin-top:15px;border:0}}',
      '</style></head><body><div class="notice"><b>ローカル試験専用</b>　通信・課金・実生成なし。入力は閉じると破棄します。鍵や個人情報は入力しないでください。</div>',
      '<div class="grid"><fieldset id="settings"><label>媒体<select id="task" autocomplete="off">',
      '<option value="">媒体を選択</option><option value="image">画像</option><option value="video">動画</option>',
      '<option value="music">音楽</option></select></label><label>サービスとモデル<select id="model" autocomplete="off"></select></label>',
      '<p id="cap"></p><label><span id="label"></span><input id="option" type="number" min="1" step="1" autocomplete="off"></label>',
      '<label>テスト用の説明 <small id="count"></small><input id="prompt" maxlength="320" autocomplete="off" spellcheck="false" placeholder="例：静かな夕暮れ"></label>',
      '<label>合成応答<select id="scenario"><option value="ok">固定見本</option><option value="auth">認証失敗</option>',
      '<option value="limit">上限超過</option><option value="retired">提供終了</option><option value="lost">受理後に応答なし</option>',
      '<option value="format">形式不一致</option></select></label>',
      '<button id="review" type="button">リクエスト形式を確認</button></fieldset>',
      '<section><b>変換結果</b> <small>宛先の表示のみ・鍵なし</small><pre id="details"></pre>',
      '<small>外部送信は 0 件。説明は見本に反映しません。音楽の試験音は選んだ秒数に合わせます。</small>',
      '<div class="actions"><button type="button" id="run" class="primary" disabled>ローカルで試す</button>',
      '<button id="stop" hidden>試験を取消</button><button id="reset">消去</button></div>',
      '<div role="status" id="status"></div><div id="preview"></div></section></div>',
      '<script nonce="' + nonce + '">' + source + '</script></body></html>',
    ].join('');
  }

  window.__ModuleLoader__.load({
    id: 'dsh-tobkiri-media-preflight',
    factory(require) {
      const React = require('react'), h = React.createElement;
      const title = '生成 API の事前確認';
      function Launcher({ wide }) {
        const dialog = React.useRef(null);
        const [open, setOpen] = React.useState(false);
        React.useLayoutEffect(() => {
          if (open && !dialog.current.open) dialog.current.showModal();
        }, [open]);
        return h(React.Fragment, null,
          h('button', { type: 'button', 'aria-label': title, title, onClick: () => setOpen(true),
            style: { display: 'flex', gap: 8, alignItems: 'center', padding: '8px 10px', color: 'inherit',
              font: 'inherit', cursor: 'pointer', borderRadius: 8 } },
          h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', 'aria-hidden': true, stroke: 'currentColor',
            fill: 'none', strokeWidth: 1.7, strokeLinejoin: 'round' },
          h('rect', { x: 2, y: 4, width: 20, height: 16, rx: 3 }), h('path', { d: 'M10 8L16 12L10 16Z' })),
          wide ? title : null),
          open && h(Modal, { dialog, close: () => setOpen(false) }));
      }
      function Modal({ dialog, close }) {
        const [source] = React.useState(frame);
        return h('dialog', { ref: dialog, 'aria-label': title, onClose: close,
          style: { padding: 0, margin: 'auto', width: 'min(840px,95vw)', height: 'min(765px,94dvh)', overflow: 'hidden',
            border: '1px solid #8998b460', color: 'CanvasText', background: 'Canvas', borderRadius: 15, colorScheme: 'light dark' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 18px', height: 58 } },
        h('strong', { style: { fontSize: 17 } }, title),
        h('button', { type: 'button', onClick: () => dialog.current.close(),
          style: { padding: '6px 10px', cursor: 'pointer', border: '1px solid #8998b460', borderRadius: 8 } }, '閉じて破棄')),
        h('iframe', { title: '媒体別のローカル試験', sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
          srcDoc: source, style: { width: '100%', height: 'calc(100% - 58px)', display: 'block', border: 0 } }));
      }
      function apply(ctx) {
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) || window !== window.top ||
            window.dshDesktop || '__TAURI_INTERNALS__' in window || '__DSH_NATIVE_PICKER__' in window ||
            !globalThis.HTMLDialogElement?.prototype.showModal) return;
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'tobkiri.media-preflight', order: 93,
        }, Launcher));
      }
      return { inject: ['slots'], apply, media };
    },
  });
})();
