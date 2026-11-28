// Bilgisayardaki yardımcı programla (yardimci/yardimci.py) Native Messaging üzerinden konuşma.

import { DownloadError } from './indirici.js';

export const HOST = 'com.videoyakalama.yardimci';
const CHUNK = 4 * 1024 * 1024;

/** Yardımcı kurulu mu? Kuruluysa { tur:'merhaba', surum, ffmpeg, ytdlp, klasor }, değilse null. */
export async function helperStatus() {
  try {
    const r = await chrome.runtime.sendNativeMessage(HOST, { tur: 'merhaba' });
    return r?.tur === 'merhaba' ? r : null;
  } catch {
    return null;
  }
}

export class Helper {
  /** Bağlanır ve selamlaşır; yardımcı kurulu değilse hata fırlatır. */
  static async connect() {
    const helper = new Helper();
    helper.info = await helper.request({ tur: 'merhaba' });
    return helper;
  }

  constructor() {
    this.port = chrome.runtime.connectNative(HOST);
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.error = null;
    this.port.onMessage.addListener(m => this.#receive(m));
    this.port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message || '';
      this.error = new DownloadError(
        /not found|bulunamad/i.test(reason) ? 'Yardımcı program kurulu değil.' : 'Yardımcı program bağlantısı koptu.',
      );
      for (const p of this.pending.values()) p.reject(this.error);
      this.pending.clear();
      for (const handler of this.handlers.values()) handler({ tur: 'hata', mesaj: this.error.message });
    });
  }

  #receive(m) {
    if (m?.istek != null && this.pending.has(m.istek)) {
      const p = this.pending.get(m.istek);
      this.pending.delete(m.istek);
      if (m.tur === 'hata') p.reject(new DownloadError(m.mesaj || 'Yardımcı program hatası.'));
      else p.resolve(m);
      return;
    }
    if (m?.id != null) this.handlers.get(String(m.id))?.(m);
  }

  request(msg) {
    if (this.error) return Promise.reject(this.error);
    const istek = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(istek, { resolve, reject });
      try {
        this.port.postMessage({ ...msg, istek });
      } catch {
        this.pending.delete(istek);
        reject(new DownloadError('Yardımcı programa ulaşılamadı.'));
      }
    });
  }

  /** Bir işin (id) sonradan gelen mesajlarını (ilerleme, bitti, hata) dinler. */
  on(id, handler) {
    this.handlers.set(String(id), handler);
  }

  disconnect() {
    try {
      this.port.disconnect();
    } catch {
      // zaten kapalı
    }
  }
}

export function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** downloadHls için hedef: parçaları yardımcıya akıtır, o da diske yazıp MP4 yapar. */
/** ses: 'm4a' ya da 'mp3' verilirse yardımcı, indirme bitince yalnızca sesi kaydeder. */
export function helperSink(helper, id, title, { ses = null } = {}) {
  const written = {}; // iz → yardımcının diske yazdığını onayladığı bayt
  return {
    multiTrack: true,
    bytes: () => ({ ...written }),
    begin(izler) {
      for (const iz of izler) written[iz.ad] = 0;
      return helper.request({ tur: 'basla', id, ad: title, izler, ses });
    },
    /** Duraklatılmış indirmeyi sürdürür: yarım dosyalar son kayıtlı noktaya kırpılıp açılır. */
    resume(izler, bytes) {
      for (const iz of izler) written[iz.ad] = bytes[iz.ad] || 0;
      return helper.request({ tur: 'devam', id, ad: title, ses, izler: izler.map(iz => ({ ...iz, bayt: written[iz.ad] })) });
    },
    async write(track, data) {
      for (let at = 0; at < data.byteLength; at += CHUNK) {
        const chunk = data.slice(at, at + CHUNK);
        await helper.request({ tur: 'veri', id, iz: track, b64: bytesToBase64(chunk) });
        written[track] = (written[track] || 0) + chunk.byteLength;
      }
    },
    pause: () => helper.request({ tur: 'duraklat', id }).catch(() => {}),
    finish: () =>
      new Promise((resolve, reject) => {
        helper.on(id, m => {
          if (m.tur === 'bitti') resolve(m);
          else if (m.tur === 'hata') reject(new DownloadError(m.mesaj));
        });
        helper.request({ tur: 'bitir', id }).catch(reject);
      }),
    cancel: () => helper.request({ tur: 'iptal', id }).catch(() => {}),
  };
}

/** yt-dlp'nin oturum gerektiren sitelerde kullanması için ilgili alan adlarının çerezleri. */
export async function cookiesFor(urls) {
  const seen = new Set();
  const out = [];
  for (const url of urls) {
    if (!/^https?:\/\//i.test(url || '')) continue;
    let list = [];
    try {
      list = await chrome.cookies.getAll({ url });
    } catch {
      continue;
    }
    for (const c of list) {
      const key = `${c.domain}|${c.path}|${c.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        domain: c.domain,
        hostOnly: c.hostOnly,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        expirationDate: c.expirationDate || 0,
        name: c.name,
        value: c.value,
      });
    }
  }
  return out;
}
