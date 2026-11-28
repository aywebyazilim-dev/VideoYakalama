// Videonun önizleme görseli. Sırasıyla:
//   1. oynatıcının kendi kapak görseli (video poster),
//   2. ekranda oynayan videonun o anki karesi (sekmenin görünen alanından kırpılır),
//   3. sayfanın paylaşım görseli (og:image).
// Sonuç 320×180 küçük bir JPEG (data: adresi) ya da uzak görsel adresidir.

const W = 320;
const H = 180;

// Sayfanın içinde çalışır: en büyük (tercihen oynayan) video ya da gömülü oynatıcı çerçevesinin konumu.
function pageVisual() {
  const area = el => {
    const r = el.getBoundingClientRect();
    return r.width * r.height;
  };
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width >= 160 && r.height >= 90 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  const videos = [...document.querySelectorAll('video')].filter(visible);
  const playing = videos.filter(v => !v.paused);
  const frames = [...document.querySelectorAll('iframe')].filter(visible);
  const target =
    (playing.length ? playing : videos).sort((a, b) => area(b) - area(a))[0] || frames.sort((a, b) => area(b) - area(a))[0];
  let rect = null;
  if (target) {
    const r = target.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    rect = { x, y, w: Math.min(r.right, innerWidth) - x, h: Math.min(r.bottom, innerHeight) - y };
  }
  const poster = videos.map(v => v.poster).find(p => /^https?:/i.test(p || '')) || null;
  const og = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.content;
  let ogUrl = null;
  try {
    ogUrl = og ? new URL(og, location.href).href : null;
  } catch {
    ogUrl = null;
  }
  return { rect, vw: innerWidth, poster, og: ogUrl };
}

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Ekran görüntüsünden videonun bölgesini 16:9 olarak ortadan kırpar. */
async function cropShot(shotUrl, rect, viewportWidth) {
  const bitmap = await createImageBitmap(await (await fetch(shotUrl)).blob());
  const scale = bitmap.width / viewportWidth; // ekran ölçeği × sayfa yakınlaştırması
  let sx = rect.x * scale;
  let sy = rect.y * scale;
  let sw = rect.w * scale;
  let sh = rect.h * scale;
  if (sw / sh > W / H) {
    const nw = sh * (W / H);
    sx += (sw - nw) / 2;
    sw = nw;
  } else {
    const nh = sw * (H / W);
    sy += (sh - nh) / 2;
    sh = nh;
  }
  const canvas = new OffscreenCanvas(W, H);
  canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, W, H);
  return blobToDataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 }));
}

/** YouTube videosunun kendi küçük resmi (adresinden). */
export function youtubeThumb(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)(youtube\.com|youtu\.be)$/.test(u.hostname)) return null;
    const id = u.hostname.endsWith('youtu.be')
      ? u.pathname.slice(1)
      : u.searchParams.get('v') || (u.pathname.match(/\/(?:shorts|embed|live)\/([\w-]{6,})/) || [])[1];
    return id && /^[\w-]{6,}$/.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
  } catch {
    return null;
  }
}

/** Bir sekmedeki videonun önizleme görseli; bulunamazsa null. */
export async function captureThumbnail(tab) {
  if (!tab?.id || !/^https?:/i.test(tab.url || '')) return null;
  const yt = youtubeThumb(tab.url);
  if (yt) return yt;
  let info = null;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageVisual });
    info = res?.result || null;
  } catch {
    return null;
  }
  if (info?.poster) return info.poster;
  if (info?.rect && info.rect.w > 0 && info.rect.h > 0 && tab.active !== false) {
    try {
      const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 85 });
      return await cropShot(shot, info.rect, info.vw);
    } catch {
      // ekran görüntüsü alınamadı (sekme görünmüyor, kısıtlı sayfa…)
    }
  }
  return info?.og || null;
}
