// HLS (.m3u8) oynatma listesi ayrıştırıcısı.

export function parseAttributes(input) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(input))) {
    let v = m[2];
    if (v.startsWith('"')) v = v.slice(1, -1);
    attrs[m[1]] = v;
  }
  return attrs;
}

function parseByteRange(value) {
  const [len, off] = String(value).split('@');
  return { length: Number(len), offset: off === undefined ? null : Number(off) };
}

function keyFromAttrs(a, abs) {
  let url = null;
  if (a.URI) {
    try {
      url = abs(a.URI);
    } catch {
      url = a.URI;
    }
  }
  return {
    method: a.METHOD || 'NONE',
    url,
    iv: a.IV || null,
    keyformat: (a.KEYFORMAT || 'identity').toLowerCase(),
  };
}

/** AES-128 + identity dışındaki her şifreleme bir DRM sistemidir (Widevine, FairPlay, PlayReady). */
export function isDrmKey(key) {
  return key.method !== 'AES-128' || key.keyformat !== 'identity';
}

export function parsePlaylist(text, baseUrl) {
  const lines = String(text)
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U')) {
    throw new Error('Geçerli bir HLS oynatma listesi değil.');
  }
  const abs = u => {
    try {
      return new URL(u, baseUrl).href;
    } catch (err) {
      // blob: adresli bir listede göreli adresler, listeyi oluşturan sayfanın kökenine göre çözülür.
      if (/^blob:/i.test(baseUrl)) return new URL(u, baseUrl.slice(5)).href;
      throw err;
    }
  };
  const isMaster = lines.some(l => l.startsWith('#EXT-X-STREAM-INF'));
  return isMaster ? parseMaster(lines, abs) : parseMedia(lines, abs);
}

function parseMaster(lines, abs) {
  const variants = [];
  const media = [];
  const sessionKeys = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      let j = i + 1;
      while (j < lines.length && lines[j].startsWith('#')) j++;
      if (j >= lines.length) break;
      const [w, h] = (a.RESOLUTION || '').split('x').map(Number);
      variants.push({
        url: abs(lines[j]),
        bandwidth: Number(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH) || 0,
        width: w || 0,
        height: h || 0,
        codecs: a.CODECS || '',
        audioGroup: a.AUDIO || null,
      });
      i = j;
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      media.push({
        type: a.TYPE,
        groupId: a['GROUP-ID'],
        name: a.NAME || '',
        language: a.LANGUAGE || '',
        url: a.URI ? abs(a.URI) : null,
        isDefault: a.DEFAULT === 'YES',
      });
    } else if (line.startsWith('#EXT-X-SESSION-KEY:')) {
      sessionKeys.push(keyFromAttrs(parseAttributes(line.slice('#EXT-X-SESSION-KEY:'.length)), abs));
    }
  }
  for (const v of variants) {
    // Grubun ana ses kaydının kendi adresi varsa ses, görüntüden ayrı geliyor demektir.
    const group = media.filter(m => m.type === 'AUDIO' && m.groupId === v.audioGroup);
    const main = group.find(m => m.isDefault) || group[0];
    v.separateAudio = !!(v.audioGroup && main && main.url);
  }
  variants.sort((x, y) => y.height - x.height || y.bandwidth - x.bandwidth);
  return { type: 'master', variants, media, drm: sessionKeys.some(isDrmKey) };
}

function parseMedia(lines, abs) {
  const segments = [];
  let mediaSequence = 0;
  let key = null;
  let map = null;
  let duration = 0;
  let byterange = null;
  let endList = false;
  let vod = false;
  let discontinuities = 0;
  const lastEnd = new Map();

  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const a = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      key = !a.METHOD || a.METHOD === 'NONE' ? null : keyFromAttrs(a, abs);
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      const br = a.BYTERANGE ? parseByteRange(a.BYTERANGE) : null;
      map = { url: abs(a.URI), range: br ? { offset: br.offset ?? 0, length: br.length } : null };
    } else if (line.startsWith('#EXTINF:')) {
      duration = parseFloat(line.slice('#EXTINF:'.length)) || 0;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      byterange = parseByteRange(line.slice('#EXT-X-BYTERANGE:'.length));
    } else if (line === '#EXT-X-DISCONTINUITY') {
      // Reklam, giriş jeneriği gibi ayrı kodlanmış bölümlerin sınırı; zaman damgaları burada sıfırlanabilir.
      if (segments.length) discontinuities++;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      endList = true;
    } else if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      vod = line.slice('#EXT-X-PLAYLIST-TYPE:'.length).trim() === 'VOD';
    } else if (!line.startsWith('#')) {
      const url = abs(line);
      let range = null;
      if (byterange) {
        const offset = byterange.offset ?? (lastEnd.get(url) || 0);
        range = { offset, length: byterange.length };
        lastEnd.set(url, offset + byterange.length);
      }
      segments.push({ url, duration, sequence: mediaSequence + segments.length, key, map, range });
      duration = 0;
      byterange = null;
    }
  }

  return {
    type: 'media',
    segments,
    totalDuration: segments.reduce((s, x) => s + x.duration, 0),
    complete: endList || vod,
    discontinuities,
    fmp4: segments.some(s => s.map),
    encrypted: segments.some(s => s.key),
    drm: segments.some(s => s.key && isDrmKey(s.key)),
  };
}

/** Depolanacak ve açılır pencerede gösterilecek kısa özet. */
export function summarize(pl) {
  if (pl.type === 'master') {
    return {
      type: 'master',
      drm: pl.drm,
      variants: pl.variants.map(v => ({
        url: v.url,
        bandwidth: v.bandwidth,
        width: v.width,
        height: v.height,
        separateAudio: v.separateAudio,
      })),
      childUrls: [...pl.variants.map(v => v.url), ...pl.media.filter(m => m.url).map(m => m.url)],
    };
  }
  return {
    type: 'media',
    duration: pl.totalDuration,
    segments: pl.segments.length,
    complete: pl.complete,
    drm: pl.drm,
    encrypted: pl.encrypted,
    fmp4: pl.fmp4,
  };
}
