// HLS akışını parça parça indirip tek dosyada birleştirir.
// AES-128 ile şifrelenmiş akışları çözer; DRM'li akışları reddeder.

import { parsePlaylist } from './hls.js';

export class DownloadError extends Error {}

class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status}`);
    this.status = status;
    this.url = url;
  }
}

const FLUSH_BYTES = 32 * 1024 * 1024;
const SEPARATE_AUDIO_MSG =
  'Bu akışta ses görüntüden ayrı geliyor. Birleştirmek için yardımcı program gerekiyor (yardimci klasöründeki kur.bat).';
const DRM_MSG = 'Bu video DRM ile korunuyor; indirilemez.';

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

function toDownloadError(err) {
  if (err instanceof DownloadError) return err;
  if (err instanceof HttpError) {
    if (err.status === 403 || err.status === 401) {
      return new DownloadError(
        `Sunucu erişimi reddetti (${err.status}). Sayfayı yenileyip videoyu tekrar oynatın, sonra yeniden deneyin.`,
      );
    }
    if (err.status === 404 || err.status === 410) {
      return new DownloadError(`Parça bulunamadı (${err.status}). Bağlantının süresi dolmuş olabilir; sayfayı yenileyin.`);
    }
    return new DownloadError(`Sunucu hatası (${err.status}).`);
  }
  return new DownloadError(`Bağlantı hatası: ${err?.message || err}`);
}

async function fetchBytes(url, range, opts, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      const headers = {};
      if (range) headers.Range = `bytes=${range.offset}-${range.offset + range.length - 1}`;
      const res = await fetch(url, { ...opts, headers });
      if (!res.ok) throw new HttpError(res.status, url);
      let buf = await res.arrayBuffer();
      // Sunucu Range isteğini yok sayıp tüm dosyayı gönderirse ilgili kısmı kes.
      if (range && res.status === 200 && buf.byteLength > range.length) {
        buf = buf.slice(range.offset, range.offset + range.length);
      }
      return buf;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      const permanent = err instanceof HttpError && err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status);
      if (permanent || attempt >= tries) throw toDownloadError(err);
      await sleep(500 * 2 ** attempt, opts.signal);
    }
  }
}

async function fetchText(url, opts) {
  return new TextDecoder().decode(await fetchBytes(url, null, opts));
}

function hexToBytes(hex) {
  const clean = hex.replace(/^0x/i, '').padStart(32, '0');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

function ivFor(segment) {
  if (segment.key.iv) return hexToBytes(segment.key.iv);
  // IV verilmemişse parçanın sıra numarası kullanılır (RFC 8216, 5.2).
  const iv = new Uint8Array(16);
  const view = new DataView(iv.buffer);
  view.setUint32(8, Math.floor(segment.sequence / 2 ** 32));
  view.setUint32(12, segment.sequence >>> 0);
  return iv;
}

const TS_PACKET = 188;
const MP4_START_BOXES = new Set(['ftyp', 'styp', 'moof', 'sidx', 'prft', 'emsg', 'moov', 'free']);
const SEARCH_LIMIT = 64 * 1024;

function boxTypeAt(u, i) {
  return String.fromCharCode(u[i + 4], u[i + 5], u[i + 6], u[i + 7]);
}

/**
 * Bazı siteler parçaları resim gibi göstermek için başlarına sahte bir başlık (ör. PNG) ekler.
 * Parça TS ya da MP4 ile başlamıyorsa gerçek verinin başladığı yeri bulup öncesini atar.
 */
export function stripFakeHeader(buf) {
  const u = new Uint8Array(buf);
  if (u.length < 8) return buf;
  if (u[0] === 0x47 && (u.length <= TS_PACKET || u[TS_PACKET] === 0x47)) return buf;
  if (MP4_START_BOXES.has(boxTypeAt(u, 0))) return buf;
  if (u[0] === 0x49 && u[1] === 0x44 && u[2] === 0x33) return buf; // ID3 ile başlayan ses parçası

  // MPEG-TS: art arda 5 paketin eşitleme baytı (0x47) tutmalı; rastlantı olasılığı yok denecek kadar az.
  const tsLimit = Math.min(u.length - TS_PACKET * 4, SEARCH_LIMIT);
  for (let k = 1; k < tsLimit; k++) {
    if (u[k] !== 0x47) continue;
    let ok = true;
    for (let j = 1; j < 5 && ok; j++) ok = u[k + TS_PACKET * j] === 0x47;
    if (ok) return buf.slice(k);
  }

  // fMP4: boyutu tutarlı bir ftyp/styp/moof kutusu ara.
  const mp4Limit = Math.min(u.length - 8, SEARCH_LIMIT);
  const view = new DataView(u.buffer, u.byteOffset, u.byteLength);
  for (let k = 1; k < mp4Limit; k++) {
    const type = boxTypeAt(u, k);
    if (type !== 'ftyp' && type !== 'styp' && type !== 'moof') continue;
    const size = view.getUint32(k);
    if (size >= 8 && k + size <= u.length) return buf.slice(k);
  }
  return buf;
}

function rangeId(r) {
  return r ? `${r.offset}-${r.length}` : '';
}

// --- İndirmeden önce boyut ve süre bilgisi (onay penceresi için) ---

/** Bir dosyanın boyutu: önce HEAD, olmazsa tek baytlık Range isteğinin Content-Range'i. */
export async function headSize(url, opts = { credentials: 'include', cache: 'no-store' }) {
  try {
    const res = await fetch(url, { ...opts, method: 'HEAD' });
    const n = Number(res.headers.get('content-length'));
    if (res.ok && n > 0) return n;
  } catch {
    // HEAD desteklenmiyor olabilir
  }
  try {
    const res = await fetch(url, { ...opts, headers: { Range: 'bytes=0-0' } });
    const m = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
    res.body?.cancel().catch(() => {});
    if (m) return Number(m[1]);
  } catch {
    // boyut alınamadı
  }
  return null;
}

function exactSize(pl) {
  if (!pl.segments.length || !pl.segments.every(s => s.range)) return null;
  let total = pl.segments.reduce((n, s) => n + s.range.length, 0);
  const maps = new Map();
  for (const s of pl.segments) if (s.map?.range) maps.set(s.map.url + '|' + rangeId(s.map.range), s.map.range.length);
  for (const n of maps.values()) total += n;
  return total;
}

/** Baştan, ortadan ve sondan birer parçanın boyutuyla saniye başına bayt bulup tüm süreye yayar. */
async function sampledSize(pl, opts) {
  const segs = pl.segments;
  if (!segs.length) return null;
  const picks = [...new Set([0, Math.floor(segs.length / 2), segs.length - 1])].map(i => segs[i]);
  const samples = await Promise.all(picks.map(async s => ({ bytes: await headSize(s.url, opts), dur: s.duration })));
  const ok = samples.filter(s => s.bytes && s.dur);
  if (!ok.length) return null;
  const perSecond = ok.reduce((n, s) => n + s.bytes, 0) / ok.reduce((n, s) => n + s.dur, 0);
  return Math.round(perSecond * pl.totalDuration);
}

/**
 * İndirmeye başlamadan akışı inceler: süre, DRM, canlı yayın ve tahmini boyut.
 * Ana listede her kalite için boyut = bant genişliği × süre (yaklaşık).
 */
export async function probeHls({ url, getText, credentials = 'include' }) {
  const opts = { credentials, cache: 'no-store' };
  const load = async u => {
    const captured = getText ? await getText(u).catch(() => null) : null;
    return parsePlaylist(captured || (await fetchText(u, opts)), u);
  };
  const first = await load(url);
  if (first.type === 'master') {
    if (!first.variants.length) throw new DownloadError('Listede indirilebilir bir kalite bulunamadı.');
    const media = await load(first.variants[0].url);
    const duration = media.totalDuration;
    return {
      duration,
      drm: first.drm || media.drm,
      live: !media.complete,
      fmp4: media.fmp4,
      variants: first.variants.map(v => ({ ...v, size: v.bandwidth && duration ? Math.round((v.bandwidth * duration) / 8) : null })),
    };
  }
  return {
    duration: first.totalDuration,
    drm: first.drm,
    live: !first.complete,
    fmp4: first.fmp4,
    size: exactSize(first) ?? (await sampledSize(first, opts)),
  };
}

function playlistUrls(pl) {
  const urls = new Set();
  for (const s of pl.segments) {
    urls.add(s.url);
    if (s.key?.url) urls.add(s.key.url);
    if (s.map) urls.add(s.map.url);
  }
  return [...urls];
}


const MAX_PENDING_WRITE = 64 * 1024 * 1024;

/** Yardımcı program yoksa parçalar tarayıcıda tek bir Blob'da toplanır. */
function blobCollector(mime) {
  let blob = new Blob([], { type: mime });
  let pending = [];
  let pendingBytes = 0;
  return {
    write(data) {
      pending.push(data);
      pendingBytes += data.byteLength;
      if (pendingBytes >= FLUSH_BYTES) {
        blob = new Blob([blob, ...pending], { type: mime });
        pending = [];
        pendingBytes = 0;
      }
    },
    done: () => new Blob([blob, ...pending], { type: mime }),
  };
}

/**
 * Bir medya listesinin parçalarını indirir ve sırayla write() ile teslim eder.
 * startAt: kaldığı yerden devam için ilk parça; onWritten(k): ilk k parça yazıldığında çağrılır.
 */
async function downloadSegments(pl, write, { opts, ctrl, concurrency, progress, onProgress, startAt = 0, onWritten }) {
  const segs = pl.segments;
  const total = segs.length;
  const keyCache = new Map();
  const mapCache = new Map();
  const getKey = k => {
    if (!keyCache.has(k.url)) {
      keyCache.set(
        k.url,
        fetchBytes(k.url, null, opts).then(b => {
          if (b.byteLength !== 16) throw new DownloadError('Şifre çözme anahtarı geçersiz.');
          return crypto.subtle.importKey('raw', b, 'AES-CBC', false, ['decrypt']);
        }),
      );
    }
    return keyCache.get(k.url);
  };
  const getMap = m => {
    const id = m.url + '|' + rangeId(m.range);
    if (!mapCache.has(id)) mapCache.set(id, fetchBytes(m.url, m.range, opts));
    return { id, promise: mapCache.get(id) };
  };

  const results = new Array(total);
  let next = startAt;
  let flushed = startAt;
  // Devam ederken başlangıç (init) parçası zaten yazılmıştır; aynısını yeniden yazma.
  const prevMap = startAt > 0 ? segs[startAt - 1].map : null;
  let lastMapId = prevMap ? prevMap.url + '|' + rangeId(prevMap.range) : null;
  // Yazma (diske ya da Blob'a) sırayla yapılır; çok birikirse indirme bekler.
  let chain = Promise.resolve();
  let pendingWrite = 0;
  let writeError = null;
  const emit = data => {
    pendingWrite += data.byteLength;
    chain = chain.then(() => write(data)).then(() => {
      pendingWrite -= data.byteLength;
    });
    chain.catch(err => {
      if (!writeError) {
        writeError = err;
        ctrl.abort();
      }
    });
  };

  // Parçalar karışık sırayla gelir; sıradakiler hazır oldukça teslim edilir.
  const flush = () => {
    while (flushed < total && results[flushed]) {
      const r = results[flushed];
      results[flushed] = null;
      if (r.mapId && r.mapId !== lastMapId) {
        emit(r.mapData);
        lastMapId = r.mapId;
      }
      emit(r.data);
      flushed++;
      if (onWritten) {
        const k = flushed;
        chain = chain.then(() => onWritten(k));
      }
    }
  };

  const fetchSegment = async s => {
    let data = await fetchBytes(s.url, s.range, opts);
    if (s.key) {
      const key = await getKey(s.key);
      try {
        data = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivFor(s) }, key, data);
      } catch {
        throw new DownloadError('Parçanın şifresi çözülemedi.');
      }
    }
    const r = { data: stripFakeHeader(data) };
    if (s.map) {
      const m = getMap(s.map);
      r.mapId = m.id;
      r.mapData = stripFakeHeader(await m.promise);
    }
    return r;
  };

  const worker = async () => {
    for (;;) {
      if (ctrl.signal.aborted) return;
      const i = next++;
      if (i >= total) return;
      // Yavaş bir parça ya da yavaş yazma yüzünden belleğin şişmemesi için çok öne geçme.
      while (i - flushed > concurrency * 8 || pendingWrite > MAX_PENDING_WRITE) await sleep(50, ctrl.signal);
      const r = await fetchSegment(segs[i]);
      results[i] = r;
      progress.done++;
      progress.bytes += r.data.byteLength;
      flush();
      onProgress?.({ ...progress });
    }
  };

  if (startAt >= total) return;
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, total - startAt) }, worker));
  } catch (err) {
    ctrl.abort();
    throw writeError || err;
  }
  await chain;
  if (writeError) throw writeError;
  if (ctrl.signal.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * @param {object} o
 * @param {string} o.url  Ana liste ya da medya listesi adresi
 * @param {string} [o.variantUrl]  Ana listede indirilecek kalitenin adresi (yoksa en yükseği)
 * @param {object} [o.sink]  Yardımcı program: { multiTrack, begin(izler), write(iz, veri) }.
 *   Verilmezse sonuç tarayıcıda Blob olarak toplanır.
 * @param {(urls: string[]) => Promise<void>} [o.onPlaylist]  Erişilecek adresler belli olunca çağrılır
 * @param {(p: {done:number,total:number,bytes:number}) => void} [o.onProgress]
 * @param {(url: string) => Promise<string|null>} [o.getText]  Oynatıcının gördüğü liste metni (varsa)
 * @param {{track:number, segment:number, bytes:object}} [o.resume]  Kaldığı yerden devam (yalnızca sink ile)
 * @param {(c: {track:number, segment:number, bytes:object}) => void} [o.onCheckpoint]  Diske yazılan son nokta
 */
export async function downloadHls({
  url,
  variantUrl,
  credentials = 'include',
  concurrency = 6,
  signal,
  sink,
  onPlaylist,
  onProgress,
  onInfo,
  getText,
  resume,
  onCheckpoint,
  audioOnly = false,
}) {
  const ctrl = new AbortController();
  const relayAbort = () => ctrl.abort();
  signal?.addEventListener('abort', relayAbort);
  const opts = { credentials, signal: ctrl.signal, cache: 'no-store' };
  // Önce oynatıcının aldığı metni kullan: sunucu aynı listeyi ikinci kez isteyene kısa bir liste verebilir.
  const loadPlaylist = async u => {
    const captured = getText ? await getText(u).catch(() => null) : null;
    return parsePlaylist(captured || (await fetchText(u, opts)), u);
  };

  try {
    const first = await loadPlaylist(url);
    const tracks = [];
    if (first.type === 'master') {
      if (first.drm) throw new DownloadError(DRM_MSG);
      const variant = first.variants.find(v => v.url === variantUrl) || first.variants[0];
      if (!variant) throw new DownloadError('Listede indirilebilir bir kalite bulunamadı.');
      if (variant.separateAudio) {
        if (!sink?.multiTrack) throw new DownloadError(SEPARATE_AUDIO_MSG);
        const group = first.media.filter(m => m.type === 'AUDIO' && m.groupId === variant.audioGroup && m.url);
        const audio = group.find(m => m.isDefault) || group[0];
        // Yalnızca ses isteniyorsa görüntü izi hiç indirilmez.
        if (!audioOnly) tracks.push({ name: 'video', url: variant.url });
        tracks.push({ name: 'ses', url: audio.url });
      } else {
        tracks.push({ name: 'video', url: variant.url });
      }
      if (onPlaylist) await onPlaylist(tracks.map(t => t.url));
      for (const t of tracks) t.pl = await loadPlaylist(t.url);
    } else {
      tracks.push({ name: 'video', url, pl: first });
    }
    for (const t of tracks) {
      if (t.pl.type !== 'media') throw new DownloadError('Beklenmeyen liste türü.');
      if (t.pl.drm) throw new DownloadError(DRM_MSG);
      if (!t.pl.complete) throw new DownloadError('Bu bir canlı yayın; canlı yayın indirme henüz desteklenmiyor.');
      if (!t.pl.segments.length) throw new DownloadError('Listede hiç parça yok.');
    }
    if (onPlaylist) await onPlaylist(tracks.flatMap(t => playlistUrls(t.pl)));

    const main = tracks[0].pl;
    const total = tracks.reduce((n, t) => n + t.pl.segments.length, 0);
    const ext = main.fmp4 ? 'mp4' : 'ts';
    const mime = main.fmp4 ? 'video/mp4' : 'video/mp2t';
    onInfo?.({
      total,
      duration: main.totalDuration,
      ext,
      encrypted: tracks.some(t => t.pl.encrypted),
      tracks: tracks.map(t => t.name),
    });

    const progress = { done: 0, total, bytes: 0 };
    const collector = sink ? null : blobCollector(mime);
    const izler = tracks.map(t => ({ ad: t.name, uzanti: t.pl.fmp4 ? 'mp4' : 'ts' }));
    // Devam: yardımcı yarım dosyaları yazılan son noktaya kadar kırpıp açar; parçalar oradan sürer.
    const resuming = !!(sink?.resume && resume && resume.track < tracks.length);
    if (resuming) {
      await sink.resume(izler, resume.bytes || {});
      progress.bytes = Object.values(resume.bytes || {}).reduce((n, b) => n + (b || 0), 0);
    } else if (sink) {
      await sink.begin(izler);
    }
    for (let ti = 0; ti < tracks.length; ti++) {
      const t = tracks[ti];
      let startAt = 0;
      if (resuming) {
        if (ti < resume.track) {
          progress.done += t.pl.segments.length;
          continue;
        }
        if (ti === resume.track) {
          startAt = Math.min(resume.segment, t.pl.segments.length);
          progress.done += startAt;
        }
      }
      const write = sink ? data => sink.write(t.name, data) : data => collector.write(data);
      const onWritten = onCheckpoint && sink ? k => onCheckpoint({ track: ti, segment: k, bytes: sink.bytes?.() || {} }) : null;
      await downloadSegments(t.pl, write, { opts, ctrl, concurrency, progress, onProgress, startAt, onWritten });
    }

    const result = {
      ext,
      mime,
      segments: total,
      duration: main.totalDuration,
      discontinuities: main.discontinuities,
      tracks: tracks.map(t => t.name),
    };
    if (collector) result.blob = collector.done();
    return result;
  } catch (err) {
    if (signal?.aborted) throw new DownloadError('İndirme iptal edildi.');
    throw toDownloadError(err);
  } finally {
    signal?.removeEventListener('abort', relayAbort);
  }
}
