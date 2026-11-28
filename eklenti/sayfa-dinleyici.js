// Sayfanın kendi dünyasında (MAIN) çalışır ve bulduklarını window.postMessage ile kopru.js'e iletir:
//  1. Oynatıcının fetch/XHR ile aldığı yanıtların içeriğine bakarak HLS/DASH listelerini tanır.
//     Liste .txt/.png gibi bir adla, başında sahte baytlarla, base64 ile kodlanmış ya da bir JSON
//     yanıtının içinde gelse de bulunur.
//  2. Oynatıcı kitaplıklarından (hls.js, JW Player, Video.js) oynatılan kaynağın adresini ve
//     hls.js'in çözdüğü parça listesini okur.
//  3. Hangi videonun oynatılmaya başladığını bildirir; tanılama için son ağ yanıtlarının özetini ekler.
(() => {
  const MAX_SIZE = 5 * 1024 * 1024;
  const MAX_TEXT = 2 * 1024 * 1024;
  const HEAD = 4096;
  const HLS_SIGN = '#EXTM3U';
  const HLS_B64 = 'I0VYVE0zV'; // "#EXTM3U" base64 ile kodlanmış hâli
  const SKIP_TYPES = /^font\/|css|wasm/;
  const sent = new Map(); // adres → gönderilen liste metni
  const loaded = []; // bu çerçevede yüklenen listeler, en son yüklenen sonda
  const netLog = []; // tanılama: son yanıtların kısa özeti

  const post = data => window.postMessage({ __videoYakalama: 1, ...data }, '*');

  // Listenin metnini de gönderiyoruz: bazı sunucular aynı listeyi ikinci kez isteyene
  // (eklentiye) kısa bir "tuzak" liste verir. İndirici, oynatıcının gördüğü bu metni kullanır.
  const report = (url, kind, text) => {
    if (!/^(https?|blob):/i.test(url || '')) return;
    const body = typeof text === 'string' && text.length <= MAX_TEXT ? text : null;
    if (url.startsWith('blob:') && !body) return;
    const i = loaded.indexOf(url);
    if (i >= 0) loaded.splice(i, 1);
    loaded.push(url);
    if (loaded.length > 30) loaded.shift();
    if (sent.has(url) && sent.get(url) === body) return;
    sent.set(url, body);
    post({ type: 'liste', url, kind, text: body });
  };

  // --- İçerikten liste çıkarma ---

  const looksLikeHls = t => /^#EXTM3U[ \t]*\r?\n/.test(t) && /#EXTINF|#EXT-X-STREAM-INF/.test(t);

  function decodeB64(s) {
    try {
      const bin = atob(s.replace(/\s+/g, ''));
      return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
    } catch {
      return null;
    }
  }

  function findInJson(value, depth = 0) {
    if (depth > 6 || value == null) return null;
    if (typeof value === 'string') {
      const s = value.trim();
      if (looksLikeHls(s)) return s;
      if (s.startsWith(HLS_B64)) {
        const d = decodeB64(s);
        if (d && looksLikeHls(d)) return d;
      }
      return null;
    }
    if (typeof value === 'object') {
      for (const v of Array.isArray(value) ? value : Object.values(value)) {
        const r = findInJson(v, depth + 1);
        if (r) return r;
      }
    }
    return null;
  }

  /** Yanıt metninden liste çıkarır: { kind, text } ya da null. */
  function extractPlaylist(text) {
    if (!text) return null;
    const head = text.slice(0, HEAD);
    const at = head.indexOf(HLS_SIGN);
    if (at >= 0 && looksLikeHls(text.slice(at))) return { kind: 'hls', text: text.slice(at) };
    if (/<MPD[\s>]/.test(head)) return { kind: 'dash', text };
    const t = head.trimStart();
    if (t.startsWith(HLS_B64)) {
      const d = decodeB64(text.trim());
      if (d && looksLikeHls(d)) return { kind: 'hls', text: d };
    }
    if ((t[0] === '{' || t[0] === '[') && (text.includes('EXTM3U') || text.includes(HLS_B64))) {
      try {
        const found = findInJson(JSON.parse(text));
        if (found) return { kind: 'hls', text: found };
      } catch {
        // JSON değil
      }
    }
    return null;
  }

  /** İlk baytlara bakıp yanıtın bir liste olabileceğini (tamamını okumaya değer mi) söyler. */
  function promising(headText) {
    const t = headText.trimStart();
    return (
      headText.includes(HLS_SIGN) ||
      t.startsWith(HLS_B64) ||
      t[0] === '{' ||
      t[0] === '[' ||
      t.startsWith('<?xml') ||
      t.startsWith('<MPD')
    );
  }

  function signature(bytes) {
    if (!bytes || !bytes.length) return '';
    const u = bytes.subarray(0, 12);
    if (u[0] === 0x47) return 'TS';
    let s = '';
    for (const b of u) s += b >= 32 && b < 127 ? String.fromCharCode(b) : '.';
    return s;
  }

  function logNet(url, type, size, sig, how) {
    netLog.push({ u: String(url).slice(0, 200), t: String(type || '').slice(0, 60), n: size || 0, b: sig, y: how });
    if (netLog.length > 40) netLog.shift();
  }

  const joinChunks = chunks => {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  };
  const decode = bytes => new TextDecoder().decode(bytes);

  // --- fetch ---
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      promise.then(peekResponse, () => {});
      return promise;
    };
  }

  async function peekResponse(res) {
    try {
      if (!res.ok || !res.body || res.bodyUsed) return;
      const type = (res.headers.get('content-type') || '').toLowerCase();
      if (SKIP_TYPES.test(type)) return;
      const length = Number(res.headers.get('content-length') || 0);
      if (length > MAX_SIZE) return logNet(res.url, type, length, '', 'fetch');
      const reader = res.clone().body.getReader();
      try {
        const first = await reader.read();
        if (!first.value) return;
        logNet(res.url, type, length, signature(first.value), 'fetch');
        if (!promising(decode(first.value.subarray(0, HEAD)))) return;
        const chunks = [first.value];
        let total = first.value.length;
        let done = first.done;
        while (!done) {
          const next = await reader.read();
          done = next.done;
          if (next.value) {
            chunks.push(next.value);
            total += next.value.length;
          }
          if (total > MAX_TEXT) return;
        }
        const found = extractPlaylist(decode(joinChunks(chunks)));
        if (found) report(res.url, found.kind, found.text);
      } finally {
        reader.cancel().catch(() => {});
      }
    } catch {
      // sayfanın akışını asla bozma
    }
  }

  // --- XMLHttpRequest ---
  const proto = XMLHttpRequest.prototype;
  const urls = new WeakMap();
  const hooked = new WeakSet();
  const origOpen = proto.open;
  const origSend = proto.send;

  proto.open = function (method, url, ...rest) {
    try {
      urls.set(this, new URL(url, document.baseURI).href);
    } catch {
      // geçersiz adres
    }
    return origOpen.call(this, method, url, ...rest);
  };

  proto.send = function (...args) {
    if (!hooked.has(this)) {
      hooked.add(this);
      this.addEventListener('load', onXhrLoad);
    }
    return origSend.apply(this, args);
  };

  function onXhrLoad() {
    try {
      if (this.status < 200 || this.status >= 300) return;
      const url = this.responseURL || urls.get(this);
      const type = this.getResponseHeader('content-type') || '';
      const rt = this.responseType;
      let found = null;
      if (rt === '' || rt === 'text') {
        const text = this.responseText;
        logNet(url, type, text.length, signature(new TextEncoder().encode(text.slice(0, 12))), 'xhr');
        if (text.length <= MAX_TEXT) found = extractPlaylist(text);
      } else if (rt === 'arraybuffer' && this.response) {
        const bytes = new Uint8Array(this.response);
        logNet(url, type, bytes.length, signature(bytes), 'xhr');
        if (bytes.length <= MAX_TEXT && promising(decode(bytes.subarray(0, HEAD)))) found = extractPlaylist(decode(bytes));
      } else if (rt === 'json' && this.response) {
        logNet(url, type, 0, 'JSON', 'xhr');
        const text = findInJson(this.response);
        if (text) found = { kind: 'hls', text };
      } else if (rt === 'blob' && this.response) {
        logNet(url, type, this.response.size, 'blob', 'xhr');
        if (this.response.size <= MAX_TEXT) {
          this.response
            .text()
            .then(text => {
              const f = extractPlaylist(text);
              if (f) report(url, f.kind, f.text);
            })
            .catch(() => {});
        }
      }
      if (found) report(url, found.kind, found.text);
    } catch {
      // sayfanın akışını asla bozma
    }
  }

  // --- hls.js: sayfa kitaplığı window.Hls olarak yüklerse, çözdüğü parça listesini doğrudan al ---
  const hlsInstances = [];

  function fragmentsToPlaylist(details) {
    const frags = details?.fragments || [];
    if (!frags.length) return null;
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7'];
    lines.push(`#EXT-X-TARGETDURATION:${Math.ceil(details.targetduration || Math.max(...frags.map(f => f.duration || 0)) || 10)}`);
    lines.push(`#EXT-X-MEDIA-SEQUENCE:${frags[0].sn ?? 0}`);
    if (!details.live) lines.push('#EXT-X-PLAYLIST-TYPE:VOD');
    let lastMap = '';
    let lastKey = '';
    for (const f of frags) {
      const init = f.initSegment;
      if (init?.url && init.url !== lastMap) {
        lastMap = init.url;
        const br = init.byteRange;
        lines.push(`#EXT-X-MAP:URI="${init.url}"${br?.length === 2 ? `,BYTERANGE="${br[1] - br[0]}@${br[0]}"` : ''}`);
      }
      const k = f.decryptdata || (f.levelkeys && Object.values(f.levelkeys)[0]);
      let keyLine = '#EXT-X-KEY:METHOD=NONE';
      if (k && k.method && k.method !== 'NONE') {
        const iv = k.iv ? '0x' + Array.from(k.iv, b => b.toString(16).padStart(2, '0')).join('') : '';
        keyLine = `#EXT-X-KEY:METHOD=${k.method},URI="${k.uri || ''}"${iv ? `,IV=${iv}` : ''}${k.keyFormat && k.keyFormat !== 'identity' ? `,KEYFORMAT="${k.keyFormat}"` : ''}`;
      }
      if (keyLine !== lastKey && (lastKey || !keyLine.endsWith('NONE'))) lines.push(keyLine);
      lastKey = keyLine;
      if (f.byteRange?.length === 2) lines.push(`#EXT-X-BYTERANGE:${f.byteRange[1] - f.byteRange[0]}@${f.byteRange[0]}`);
      lines.push(`#EXTINF:${f.duration},`, f.url);
    }
    if (!details.live) lines.push('#EXT-X-ENDLIST');
    return lines.join('\n') + '\n';
  }

  function watchHls(hls, Hls) {
    hlsInstances.push(hls);
    if (hlsInstances.length > 5) hlsInstances.shift();
    const onDetails = (_, data) => {
      try {
        const details = data?.details;
        const text = fragmentsToPlaylist(details);
        if (text) report(details.url || hls.url, 'hls', text);
      } catch {
        // yok say
      }
    };
    const ev = Hls.Events || {};
    hls.on(ev.LEVEL_LOADED || 'hlsLevelLoaded', onDetails);
    hls.on(ev.AUDIO_TRACK_LOADED || 'hlsAudioTrackLoaded', onDetails);
  }

  function wrapHls(Hls) {
    if (typeof Hls !== 'function' || Hls.__videoYakalama) return Hls;
    try {
      class Wrapped extends Hls {
        constructor(...args) {
          super(...args);
          try {
            watchHls(this, Hls);
          } catch {
            // yok say
          }
        }
      }
      Object.defineProperty(Wrapped, 'name', { value: Hls.name });
      Object.defineProperty(Wrapped, '__videoYakalama', { value: true });
      return Wrapped;
    } catch {
      return Hls;
    }
  }

  try {
    let current = window.Hls ? wrapHls(window.Hls) : undefined;
    Object.defineProperty(window, 'Hls', {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: v => {
        current = wrapHls(v);
      },
    });
  } catch {
    // özellik tanımlanamadıysa hls.js izlenmez
  }

  // --- Oynatıcı kitaplıklarına verilen kaynak adresleri ---
  function playerSources() {
    const out = [];
    const add = (u, type) => {
      try {
        if (typeof u !== 'string' || !u) return;
        const abs = new URL(u, document.baseURI).href;
        if (/^https?:/i.test(abs) && !out.some(o => o.url === abs)) out.push({ url: abs, type: String(type || '').slice(0, 60) });
      } catch {
        // geçersiz adres
      }
    };
    try {
      const jw = window.jwplayer;
      const item = typeof jw === 'function' ? jw()?.getPlaylistItem?.() : null;
      if (item) {
        add(item.file, item.type);
        for (const s of item.sources || []) add(s.file, s.type);
      }
    } catch {
      // JW Player yok
    }
    try {
      const players = window.videojs?.getPlayers ? Object.values(window.videojs.getPlayers()) : [];
      for (const p of players) if (p?.currentSrc) add(p.currentSrc(), p.currentType?.());
    } catch {
      // Video.js yok
    }
    for (const h of hlsInstances) add(h.url, 'hls');
    return out.slice(0, 10);
  }

  // --- MediaSource: blob: adresli oynatıcıların hangi tür veri eklediğini (tanılama için) not et ---
  const sourceTypes = new WeakMap(); // MediaSource → eklenen SourceBuffer türleri
  const blobTargets = new Map(); // blob adresi → MediaSource ya da Blob türü
  if (window.MediaSource) {
    const origAdd = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (type) {
      try {
        const list = sourceTypes.get(this) || [];
        list.push(String(type).slice(0, 120));
        sourceTypes.set(this, list);
      } catch {
        // yok say
      }
      return origAdd.call(this, type);
    };
  }
  const origCreateUrl = URL.createObjectURL;
  URL.createObjectURL = function (obj) {
    const url = origCreateUrl.call(this, obj);
    try {
      if (window.MediaSource && obj instanceof MediaSource) blobTargets.set(url, obj);
      else if (obj instanceof Blob) blobTargets.set(url, obj.type || 'blob');
    } catch {
      // yok say
    }
    return url;
  };

  function describeSource(el, raw) {
    const target = raw.startsWith('blob:') ? blobTargets.get(raw) : el.srcObject;
    if (window.MediaSource && target instanceof MediaSource) return { mse: (sourceTypes.get(target) || []).slice(0, 6) };
    if (typeof target === 'string') return { blob: target.slice(0, 120) };
    return null;
  }

  // --- Oynatılan video ---
  let last = { src: '', time: 0 };

  function notePlaying(el) {
    try {
      if (!(el instanceof HTMLVideoElement)) return;
      const raw = el.currentSrc || el.src || '';
      const isMse = raw.startsWith('blob:') || (!raw && !!el.srcObject);
      if (!raw && !isMse) return;
      const src = isMse ? 'blob:' : raw;
      const now = Date.now();
      if (src === last.src && now - last.time < 3000) return;
      last = { src, time: now };
      // Sesi açık oynayan ya da kullanıcının tıklamasıyla başlayan video "güçlü" sayılır;
      // sessiz kendiliğinden oynayan önizlemeler, kullanıcının oynattığı videonun yerini almaz.
      const audible = !el.muted && el.volume > 0;
      post({
        type: 'oynat',
        src,
        playlists: loaded.slice(),
        configured: playerSources(),
        strong: audible || !!navigator.userActivation?.isActive,
        duration: isFinite(el.duration) ? Math.round(el.duration) : 0,
        area: Math.round(el.clientWidth * el.clientHeight),
        muted: !audible,
        source: describeSource(el, raw),
        net: netLog.slice(-25),
      });
    } catch {
      // sayfanın akışını asla bozma
    }
  }

  document.addEventListener('playing', e => notePlaying(e.target), true);
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    const p = origPlay.apply(this, args);
    if (p && typeof p.then === 'function') p.then(() => notePlaying(this), () => {});
    return p;
  };
})();
