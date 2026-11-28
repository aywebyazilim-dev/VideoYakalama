// Ağ isteklerinden video türünü tanıma, listeyi süzme ve biçimlendirme yardımcıları.
// Arka plan, açılır pencere ve indirme sayfası ortak kullanır.

const HLS_MIMES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'application/mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
]);
const DASH_MIMES = new Set(['application/dash+xml']);
const FILE_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv', 'flv', '3gp']);
// Akış parçaları, altyazılar ve yalnız ses dosyaları listeye girmez.
const SEGMENT_EXTS = new Set(['ts', 'm4s', 'm4a', 'aac', 'mp3', 'vtt', 'webvtt', 'key', 'cmfv', 'cmfa']);
const SEGMENT_MIMES = new Set(['video/mp2t', 'video/iso.segment', 'video/vnd.dlna.mpeg-tts']);
const MIME_EXT = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/ogg': 'ogv',
  'video/x-flv': 'flv',
  'video/3gpp': '3gp',
};
// Bu sunucular videoyu kendine özgü küçük parçalarla gönderiyor; tek tek listelemek anlamsız.
const IGNORED_HOSTS = ['googlevideo.com'];
// Bazı siteler (Facebook, Instagram) aynı dosyanın bayt aralığını adrese yazıyor.
const STRIP_PARAMS = ['bytestart', 'byteend'];

export const SMALL_FILE_BYTES = 300 * 1024;

export function extOf(url) {
  try {
    const name = new URL(url).pathname.split('/').pop() || '';
    const dot = name.lastIndexOf('.');
    if (dot < 0) return '';
    const ext = name.slice(dot + 1).toLowerCase();
    return /^[a-z0-9]{1,5}$/.test(ext) ? ext : '';
  } catch {
    return '';
  }
}

/** Bir isteğin video olup olmadığına karar verir. Değilse null döner. */
export function classify(url, contentType = '') {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = extOf(url);
  if (HLS_MIMES.has(mime) || ext === 'm3u8') return { kind: 'hls', ext: 'm3u8', mime };
  if (DASH_MIMES.has(mime) || ext === 'mpd') return { kind: 'dash', ext: 'mpd', mime };
  if (SEGMENT_MIMES.has(mime) || SEGMENT_EXTS.has(ext)) return null;
  if (mime.startsWith('text/') || mime.startsWith('image/') || mime.includes('json')) return null;
  if (FILE_EXTS.has(ext)) return { kind: 'file', ext, mime };
  if (mime.startsWith('video/')) return { kind: 'file', ext: MIME_EXT[mime] || 'mp4', mime };
  return null;
}

export function isIgnored(url) {
  try {
    const host = new URL(url).hostname;
    return IGNORED_HOSTS.some(h => host === h || host.endsWith('.' + h));
  } catch {
    return true;
  }
}

export function cleanUrl(url) {
  try {
    const u = new URL(url);
    let changed = false;
    for (const p of STRIP_PARAMS) {
      if (u.searchParams.has(p)) {
        u.searchParams.delete(p);
        changed = true;
      }
    }
    return changed ? u.href : url;
  } catch {
    return url;
  }
}

function segmentPattern(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.replace(/\d+/g, '#');
  } catch {
    return url;
  }
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/** Bir dosya öğesi bütün bir video değil de akışın bir parçası mı? */
function isPart(it, patterns, scriptFetches) {
  if ((patterns.get(segmentPattern(it.url)) || 0) >= 4) return true;
  // Oynatıcı betiğinin aynı sunucudan art arda çektiği video dosyaları akış parçalarıdır
  // (her biri yalnızca birkaç saniyelik). Tek bir dosya ise bütün video olabilir.
  return it.reqType === 'xmlhttprequest' && (scriptFetches.get(originOf(it.url)) || 0) >= 2;
}

/**
 * Kullanıcıya gösterilecek öğeleri seçer: ana listenin alt listelerini,
 * parça parça gelen dosyaları ve (istenmedikçe) küçük dosyaları gizler.
 */
export function visibleItems(items, { showSmall = false } = {}) {
  const children = new Set();
  for (const it of items) {
    if (it.hls?.type === 'master') for (const u of it.hls.childUrls || []) children.add(u);
  }
  const patterns = new Map();
  const scriptFetches = new Map();
  for (const it of items) {
    if (it.kind !== 'file') continue;
    const p = segmentPattern(it.url);
    patterns.set(p, (patterns.get(p) || 0) + 1);
    if (it.reqType === 'xmlhttprequest') {
      const o = originOf(it.url);
      scriptFetches.set(o, (scriptFetches.get(o) || 0) + 1);
    }
  }
  let hiddenSmall = 0;
  let hiddenParts = 0;
  const visible = items.filter(it => {
    if (children.has(it.url)) return false;
    if (it.kind === 'file') {
      if (isPart(it, patterns, scriptFetches)) {
        hiddenParts++;
        return false;
      }
      if (!showSmall && it.size && it.size < SMALL_FILE_BYTES) {
        hiddenSmall++;
        return false;
      }
    }
    return true;
  });
  return { visible, hiddenSmall, hiddenParts };
}

/**
 * Kullanıcının oynattığı videoya karşılık gelen öğe(ler).
 * play: { direct, urls } — direct ise urls videonun kendi adresi; değilse (blob: / MSE) oynatıcının
 * çerçevesinde yüklenen listeler, yükleme sırasıyla.
 */
export function activeItems(items, play) {
  if (!play) return [];
  const byUrl = new Map(items.map(i => [i.url, i]));
  const found = (play.urls || []).map(u => byUrl.get(u)).filter(Boolean);
  if (play.direct) return found.slice(-1);
  const streams = found.filter(i => i.kind === 'hls' || i.kind === 'dash');
  // Ana liste bütün kaliteleri kapsar; varsa en son yükleneni seç.
  const masters = streams.filter(i => i.hls?.type === 'master');
  if (masters.length) return [masters.at(-1)];
  if (streams.length) return [streams.at(-1)];
  // Oynatıcının listeleri görülemediyse sekmedeki en son akışı tahmin et.
  const guess = visibleItems(items, { showSmall: true })
    .visible.filter(i => i.kind === 'hls' || i.kind === 'dash')
    .at(-1);
  return guess ? [{ ...guess, guessed: true }] : [];
}

// --- Kalite seçimi ve indirilebilirlik (açılır pencere ve oynatıcı düğmesi aynı kuralları kullanır) ---

export function variantLabel(v) {
  const parts = [v.height ? `${v.height}p` : 'Kalite'];
  if (v.bandwidth) parts.push(`${(v.bandwidth / 1e6).toFixed(1)} Mbps`);
  if (v.separateAudio) parts.push('ses ayrı');
  return parts.join(' · ');
}

/** En yüksek kalite önce gelir; yardımcı yoksa sesi ayrı gelmeyen en yükseği seçilir. */
export function defaultVariant(variants, helper) {
  if (helper) return 0;
  const i = variants.findIndex(v => !v.separateAudio);
  return i < 0 ? 0 : i;
}

const NEEDS_HELPER = 'yardımcı program gerekiyor (proje klasöründeki yardimci\\kur.bat ile kurulur).';

/** { ok, reason } — reason, ok iken bilgi notu, değilken engel nedenidir. */
export function availability(it, variant, helper) {
  if (it.kind === 'dash') {
    return helper?.ytdlp
      ? { ok: true, reason: 'DASH akışı yt-dlp ile indirilir; görüntü ve ses MP4 olarak birleştirilir.' }
      : { ok: false, reason: `DASH akışında ses ve görüntü ayrı geliyor; ${NEEDS_HELPER}` };
  }
  if (it.kind !== 'hls') return { ok: true };
  const s = it.hls;
  if (!s) return { ok: true };
  if (s.type === 'unknown') return { ok: true, reason: 'Liste önceden incelenemedi; yine de indirmeyi deneyebilirsiniz.' };
  if (s.drm) return { ok: false, reason: 'Bu video DRM ile korunuyor; indirilemez.' };
  if (s.type === 'media' && !s.complete) return { ok: false, reason: 'Canlı yayın; şimdilik desteklenmiyor.' };
  if (variant?.separateAudio && !helper) {
    return { ok: false, reason: `Bu kalitede ses ayrı geliyor; birleştirmek için ${NEEDS_HELPER}` };
  }
  return { ok: true };
}

export function isYoutube(url) {
  try {
    return /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Sekme başlığındaki gürültüyü atar: "(5) Video adı - YouTube" → "Video adı". */
export function cleanTitle(title) {
  return String(title || '')
    .replace(/^\(\d+\+?\)\s*/, '')
    .replace(/\s+[-–—|]\s+YouTube$/i, '')
    .trim();
}

/** İndirilenler klasöründe kullanılacak güvenli dosya adı. */
export function buildFilename(title, ext) {
  let name = cleanTitle(title)
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!name || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) name = 'video';
  return `VideoYakalama/${name}.${ext}`;
}

export function formatBytes(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function formatDuration(sec) {
  if (!sec || !isFinite(sec)) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = x => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}
