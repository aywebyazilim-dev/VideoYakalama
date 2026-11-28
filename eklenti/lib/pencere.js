// İndirme penceresini IDM'deki gibi küçük, ayrı bir pencerede, tarayıcı penceresinin ortasında açar.

export const WIDTH = 400;
export const HEIGHT = 430;

function pageUrl(jobId) {
  return chrome.runtime.getURL('indir.html') + '#' + jobId;
}

/**
 * @param {string} jobId  chrome.storage.session'daki iş anahtarının (is_<jobId>) kimliği
 * @param {chrome.tabs.Tab} [opener]  İndirmeyi başlatan sekme (konum ve gizli mod için)
 */
export async function openDownloadWindow(jobId, opener, { focused = true } = {}) {
  const url = pageUrl(jobId);
  try {
    const base =
      opener?.windowId != null ? await chrome.windows.get(opener.windowId) : await chrome.windows.getLastFocused();
    // Aynı anda birden fazla indirme penceresi açıksa üst üste binmesin; biraz kaydır.
    let open = 0;
    try {
      const popups = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
      open = popups.filter(w => w.tabs?.some(t => (t.url || t.pendingUrl || '').startsWith(pageUrl('')))).length;
    } catch {
      // sayılamazsa kaydırma yok
    }
    const shift = (open % 6) * 28;
    return await chrome.windows.create({
      url,
      type: 'popup',
      width: WIDTH,
      height: HEIGHT,
      left: Math.max(0, Math.round(base.left + (base.width - WIDTH) / 2 + shift)),
      top: Math.max(0, Math.round(base.top + (base.height - HEIGHT) / 2 + shift)),
      focused,
      ...(opener?.incognito ? { incognito: true } : {}),
    });
  } catch {
    // Pencere açılamazsa eski yol: yeni sekme
    return chrome.tabs.create({ url, ...(opener?.id != null ? { openerTabId: opener.id } : {}) });
  }
}

/** İndirme yöneticisini açar; zaten açıksa öne getirir. */
export async function openManagerWindow() {
  const url = chrome.runtime.getURL('yonetici.html');
  try {
    const windows = await chrome.windows.getAll({ populate: true });
    for (const w of windows) {
      if (w.tabs?.some(t => (t.url || t.pendingUrl || '').startsWith(url))) {
        return chrome.windows.update(w.id, w.state === 'minimized' ? { focused: true, state: 'normal' } : { focused: true });
      }
    }
  } catch {
    // pencereler okunamadı; yenisini aç
  }
  const W = 780;
  const H = 540;
  try {
    const base = await chrome.windows.getLastFocused();
    return await chrome.windows.create({
      url,
      type: 'popup',
      width: W,
      height: H,
      left: Math.max(0, Math.round(base.left + (base.width - W) / 2)),
      top: Math.max(0, Math.round(base.top + (base.height - H) / 2)),
      focused: true,
    });
  } catch {
    return chrome.tabs.create({ url });
  }
}
