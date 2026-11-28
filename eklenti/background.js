// Arka plan: sekmelerin ağ trafiğini dinler, video isteklerini sekme başına listeler.

import {
  activeItems,
  availability,
  buildFilename,
  classify,
  cleanUrl,
  defaultVariant,
  isIgnored,
  isYoutube,
  variantLabel,
} from './lib/medya.js';
import { parsePlaylist, summarize } from './lib/hls.js';
import { isWebUrl, newRuleId, removeRule, setHeaderRule } from './lib/kurallar.js';
import { HOST, helperStatus } from './lib/yardimci.js';
import { openDownloadWindow } from './lib/pencere.js';
import { captureThumbnail } from './lib/kucukresim.js';
import { allRecords, createRecord, patchRecord } from './lib/kayitlar.js';

// Yardımcı programın durumu kısa süre önbellekte tutulur (her soruda yeni süreç açılmasın).
let helperCache = null;

const MAX_ITEMS = 150;
const states = new Map();
const loads = new Map();
const saveTimers = new Map();
const storeKey = tabId => `sekme_${tabId}`;

chrome.action.setBadgeBackgroundColor({ color: '#6D4AFF' });

// --- Sekme durumu (servis çalışanı kapanıp açılabildiği için oturum deposunda da tutulur) ---

async function getState(tabId) {
  if (states.has(tabId)) return states.get(tabId);
  if (!loads.has(tabId)) {
    const key = storeKey(tabId);
    loads.set(
      tabId,
      chrome.storage.session.get(key).then(r => {
        if (!states.has(tabId)) states.set(tabId, r[key] || { items: [] });
        loads.delete(tabId);
        return states.get(tabId);
      }),
    );
  }
  return loads.get(tabId);
}

function scheduleSave(tabId) {
  clearTimeout(saveTimers.get(tabId));
  saveTimers.set(
    tabId,
    setTimeout(() => {
      saveTimers.delete(tabId);
      const s = states.get(tabId);
      if (s) chrome.storage.session.set({ [storeKey(tabId)]: s });
    }, 250),
  );
}

function resetTab(tabId) {
  clearTimeout(saveTimers.get(tabId));
  states.set(tabId, { items: [] });
  chrome.storage.session.remove(storeKey(tabId));
  updateBadge(tabId);
}

// Rozet yalnızca kullanıcının oynattığı videoyu sayar.
function updateBadge(tabId) {
  const s = states.get(tabId);
  const n = s ? activeItems(s.items, s.play).length : 0;
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
}

// --- Ağ dinleyici ---

function headerMap(list = []) {
  const map = {};
  for (const h of list) map[h.name.toLowerCase()] = h.value || '';
  return map;
}

function sizeFrom(status, headers) {
  const range = /\/(\d+)\s*$/.exec(headers['content-range'] || '');
  if (range) return Number(range[1]);
  if (status === 200 && headers['content-length']) return Number(headers['content-length']) || null;
  return null;
}

chrome.webRequest.onBeforeRequest.addListener(
  d => {
    if (d.tabId >= 0) resetTab(d.tabId);
  },
  { urls: ['<all_urls>'], types: ['main_frame'] },
);

chrome.webRequest.onResponseStarted.addListener(
  d => {
    handleResponse(d).catch(err => console.warn('Video Yakalama:', err));
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'object', 'other'] },
  ['responseHeaders'],
);

async function handleResponse(d) {
  if (d.tabId < 0 || d.statusCode >= 400) return;
  if (d.initiator && d.initiator.startsWith('chrome-extension://')) return;
  const headers = headerMap(d.responseHeaders);
  logRequest(d, headers);
  if (isIgnored(d.url)) return;
  const cls = classify(d.url, headers['content-type']);
  if (!cls) return;

  await addItem(d.tabId, {
    url: d.url,
    kind: cls.kind,
    ext: cls.ext,
    mime: cls.mime,
    size: sizeFrom(d.statusCode, headers),
    // <video> öğesinin kendi isteği "media", oynatıcı betiğinin (parça) isteği "xmlhttprequest" olur.
    reqType: d.type,
    // Video bir çerçevenin (iframe) içindeyse sunucu o çerçevenin adresini bekler.
    referer: d.frameId === 0 || !d.initiator ? null : d.initiator + '/',
  });
}

/** Tanılama için sekmenin son isteklerinin kısa kaydı (çalışan/worker istekleri dahil). */
function logRequest(d, headers) {
  getState(d.tabId).then(s => {
    s.net = s.net || [];
    s.net.push({
      u: d.url.slice(0, 200),
      y: d.type,
      t: (headers['content-type'] || '').slice(0, 60),
      n: sizeFrom(d.statusCode, headers) || 0,
    });
    if (s.net.length > 60) s.net.splice(0, s.net.length - 60);
  });
}

/** Yakalanan videoyu sekmenin listesine ekler (aynı adres ikinci kez eklenmez). */
async function addItem(tabId, info) {
  const url = cleanUrl(info.url);
  const state = await getState(tabId);
  const existing = state.items.find(i => i.url === url);
  if (existing) {
    if (info.size && info.size > (existing.size || 0)) {
      existing.size = info.size;
      scheduleSave(tabId);
    }
    return;
  }

  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (states.get(tabId) !== state || state.items.some(i => i.url === url)) return;
  const item = {
    id: crypto.randomUUID(),
    url,
    kind: info.kind,
    ext: info.ext,
    mime: info.mime || '',
    size: info.size || null,
    reqType: info.reqType || null,
    time: Date.now(),
    title: tab?.title || '',
    referer: info.referer || tab?.url || '',
  };
  state.items.push(item);
  if (state.items.length > MAX_ITEMS) state.items.splice(0, state.items.length - MAX_ITEMS);
  scheduleSave(tabId);
  updateBadge(tabId);
  if (item.kind === 'hls') inspectHls(tabId, item);
}

/** Oynatıcının gerçekte aldığı liste metnini saklar; özet ve indirme bu metne dayanır. */
async function usePageText(tabId, url, text) {
  const state = await getState(tabId);
  state.texts = state.texts || {};
  state.texts[url] = text;
  const item = state.items.find(i => i.url === url);
  if (item) {
    try {
      item.hls = summarize(parsePlaylist(text, url));
      item.hlsFromPage = true;
    } catch {
      // liste değilmiş; ağdan yapılan incelemeye bırak
    }
  }
  scheduleSave(tabId);
  updateBadge(tabId);
}

async function inspectHls(tabId, item) {
  try {
    const cached = states.get(tabId)?.texts?.[item.url];
    const text = cached ?? (await fetchTextWithReferer(item.url, item.referer));
    const summary = summarize(parsePlaylist(text, item.url));
    // Sayfadan gelen metin, eklentinin kendi isteğine verilen yanıttan önceliklidir.
    if (!item.hlsFromPage || cached) item.hls = summary;
  } catch (err) {
    if (!item.hls) item.hls = { type: 'unknown', error: String(err?.message || err) };
  }
  if (states.get(tabId)?.items.includes(item)) {
    scheduleSave(tabId);
    updateBadge(tabId);
  }
}

async function fetchTextWithReferer(url, referer) {
  let ruleId = null;
  if (isWebUrl(referer)) {
    ruleId = newRuleId();
    try {
      await setHeaderRule(ruleId, { referer, requestDomains: [new URL(url).hostname], forFetch: true });
    } catch {
      ruleId = null;
    }
  }
  try {
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    if (ruleId) removeRule(ruleId).catch(() => {});
  }
}

// --- Oynatılan video ---

async function notePlay(tabId, msg) {
  if (tabId == null || tabId < 0) return { ok: false };
  const frameUrl = isWebUrl(msg.frameUrl) ? msg.frameUrl : null;
  const direct = isWebUrl(msg.src);
  let urls;
  if (direct) {
    // Video doğrudan bir dosyadan oynuyor; ağda görülmemişse (önbellek vb.) listeye biz ekleriz.
    const cls = classify(msg.src) || { kind: 'file', ext: 'mp4', mime: '' };
    await addItem(tabId, { url: msg.src, kind: cls.kind, ext: cls.ext, mime: cls.mime, referer: frameUrl });
    urls = [cleanUrl(msg.src)];
  } else {
    urls = (msg.playlists || []).filter(u => isWebUrl(u) || /^blob:/i.test(u)).map(cleanUrl);
    // Oynatıcı kitaplığına (JW Player, Video.js, hls.js) verilen kaynak adresleri.
    for (const c of msg.configured || []) {
      if (!isWebUrl(c.url) || isIgnored(c.url)) continue;
      const hinted = /mpegurl|hls|m3u8/i.test(c.type) ? 'hls' : /dash|mpd/i.test(c.type) ? 'dash' : null;
      const cls = hinted ? { kind: hinted, ext: hinted === 'hls' ? 'm3u8' : 'mpd', mime: '' } : classify(c.url);
      if (!cls) continue;
      await addItem(tabId, { url: c.url, kind: cls.kind, ext: cls.ext, mime: cls.mime, referer: frameUrl });
      const u = cleanUrl(c.url);
      if (!urls.includes(u)) urls.push(u);
    }
  }
  const state = await getState(tabId);
  const play = {
    time: Date.now(),
    strong: !!msg.strong,
    direct,
    urls,
    duration: Number(msg.duration) || 0,
    area: Number(msg.area) || 0,
    muted: !!msg.muted,
    source: msg.source || null,
    net: Array.isArray(msg.net) ? msg.net : [],
  };
  // Sessiz, kendiliğinden oynayan bir önizleme, kullanıcının başlattığı videonun yerini almaz.
  if (play.strong || !state.play?.strong) {
    state.play = play;
    scheduleSave(tabId);
    updateBadge(tabId);
  }
  return { ok: true };
}

async function cachedHelper(refresh = false) {
  const ttl = helperCache?.value ? 60_000 : 4_000;
  if (refresh || !helperCache || Date.now() - helperCache.time > ttl) {
    helperCache = { time: Date.now(), value: await helperStatus() };
  }
  return helperCache.value;
}

// --- Oynatıcı üzerindeki "İndir" düğmesi ---

/** İndirmeyi yöneticiye kaydeder ve indirme penceresini açar; kullanıcı videoyu izlemeyi sürdürebilir. */
async function openJob(job, opener) {
  const rec = await createRecord(job, { incognito: !!opener?.incognito });
  await openDownloadWindow(rec.id, opener);
}

/** Düğmeye basılan videoyu, açılır penceredeki kurallarla ve en yüksek kalitede indirir. */
async function downloadPlayed(sender, msg) {
  const tabId = sender?.tab?.id;
  if (tabId == null || tabId < 0) return { ok: false, mesaj: 'Sekme bulunamadı.' };
  const tab = await chrome.tabs.get(tabId).catch(() => sender.tab);
  const title = tab?.title || '';
  const helper = await cachedHelper();
  const frameUrl = isWebUrl(msg.frameUrl) ? msg.frameUrl : tab?.url || '';

  // Önizleme görseli: düğmeye basıldığı an sekme ekranda olduğu için oynayan kare de alınabilir.
  const thumb = await captureThumbnail(tab).catch(() => null);

  if (isYoutube(tab?.url)) {
    if (!helper?.ytdlp) return { ok: false, mesaj: 'YouTube için yardımcı program gerekiyor (yardimci\\kur.bat).' };
    await openJob(
      { kind: 'ytdlp', tabId, url: tab.url, title, referer: tab.url, useTitle: false, thumb, quality: 'En yüksek kalite' },
      tab,
    );
    return { ok: true, mesaj: 'İndirme penceresi açıldı' };
  }

  const state = await getState(tabId);
  let item = null;
  if (isWebUrl(msg.src)) {
    // Video doğrudan bir dosyadan oynuyor.
    const cls = classify(msg.src) || { kind: 'file', ext: 'mp4', mime: '' };
    await addItem(tabId, { url: msg.src, kind: cls.kind, ext: cls.ext, mime: cls.mime, referer: frameUrl });
    item = states.get(tabId)?.items.find(i => i.url === cleanUrl(msg.src));
  } else {
    // blob: / MSE: oynatıcının yüklediği akış; oynatma bilgisi yoksa sekmedeki son akış.
    item = activeItems(state.items, state.play)[0] || activeItems(state.items, { direct: false, urls: [] })[0];
  }
  if (!item) {
    return { ok: false, mesaj: 'Bu videonun akışı henüz yakalanmadı. Sayfayı yenileyip videoyu yeniden başlatın.' };
  }

  const variants = item.hls?.type === 'master' ? item.hls.variants : [];
  const variant = variants[defaultVariant(variants, helper)] || null;
  const status = availability(item, variant, helper);
  if (!status.ok) return { ok: false, mesaj: status.reason };

  // Her indirme önce indirme penceresinde boyutuyla gösterilir; kullanıcı onaylayınca başlar.
  await openJob(
    {
      kind: item.kind === 'dash' ? 'ytdlp' : item.kind === 'file' ? 'file' : 'hls',
      tabId,
      url: item.url,
      variantUrl: variant?.url,
      ext: item.ext,
      size: item.size || null,
      duration: state.play?.duration || null,
      thumb,
      title,
      referer: item.referer || frameUrl,
      useTitle: true,
      quality: variant ? variantLabel(variant) : '',
    },
    tab,
  );
  return { ok: true, mesaj: 'İndirme penceresi açıldı' };
}

// --- Doğrudan dosya indirme ---

async function downloadFile({ url, ext, title, referer }) {
  let ruleId = null;
  if (isWebUrl(referer)) {
    ruleId = newRuleId();
    try {
      await setHeaderRule(ruleId, { referer, urlFilter: '|' + url + '|' });
    } catch {
      try {
        await setHeaderRule(ruleId, { referer, requestDomains: [new URL(url).hostname] });
      } catch {
        ruleId = null;
      }
    }
  }
  try {
    const downloadId = await chrome.downloads.download({
      url,
      filename: buildFilename(title, ext),
      conflictAction: 'uniquify',
      saveAs: false,
    });
    if (ruleId) await chrome.storage.session.set({ [`kural_${downloadId}`]: ruleId });
    return downloadId;
  } catch (err) {
    if (ruleId) await removeRule(ruleId).catch(() => {});
    throw err;
  }
}

chrome.downloads.onChanged.addListener(async delta => {
  const st = delta.state?.current;
  if (st !== 'complete' && st !== 'interrupted') return;
  const key = `kural_${delta.id}`;
  const r = await chrome.storage.session.get(key);
  if (r[key]) {
    await removeRule(r[key]).catch(() => {});
    await chrome.storage.session.remove(key);
  }
});

// --- Açılır pencereyle mesajlaşma ---

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender).then(sendResponse, err => sendResponse({ error: String(err?.message || err) }));
  return true;
});

async function handleMessage(msg, sender) {
  switch (msg?.type) {
    // Sayfa içi dinleyici, adı ya da türü gizlenmiş bir oynatma listesini içeriğinden tanıdı.
    case 'akisBulundu': {
      const tabId = sender?.tab?.id;
      const hasText = typeof msg.text === 'string';
      // blob: adresli listeyi (oynatıcının bellekte oluşturduğu) yalnızca metniyle kabul ederiz.
      const usable = isWebUrl(msg.url) || (hasText && /^blob:/i.test(msg.url || ''));
      if (tabId == null || tabId < 0 || !usable || isIgnored(msg.url)) return { ok: false };
      // Metni önce sakla ki yeni öğenin incelemesi ağa gitmeden bu metni kullansın.
      if (msg.kind === 'hls' && hasText) await usePageText(tabId, cleanUrl(msg.url), msg.text);
      await addItem(tabId, {
        url: msg.url,
        kind: msg.kind === 'dash' ? 'dash' : 'hls',
        ext: msg.kind === 'dash' ? 'mpd' : 'm3u8',
        referer: isWebUrl(msg.frameUrl) ? msg.frameUrl : null,
      });
      return { ok: true };
    }
    case 'yardimciDurumu':
      return (await cachedHelper(msg.yenile)) || { tur: 'yok' };
    case 'ytdlpGuncelle':
      return (await checkYtdlpUpdate(true)) || { tur: 'hata', mesaj: 'Yardımcı program yanıt vermedi.' };
    case 'videoyuIndir':
      return downloadPlayed(sender, msg);
    case 'tanilama': {
      const s = await getState(msg.tabId);
      return { net: s.net || [], texts: Object.keys(s.texts || {}) };
    }
    case 'listeMetni': {
      const s = await getState(msg.tabId);
      return { text: s.texts?.[cleanUrl(msg.url)] ?? null };
    }
    case 'oynatiliyor':
      return notePlay(sender?.tab?.id, msg);
    case 'liste': {
      const s = await getState(msg.tabId);
      return { items: s.items, play: s.play || null };
    }
    case 'temizle':
      resetTab(msg.tabId);
      return { ok: true };
    case 'dosyaIndir':
      return { downloadId: await downloadFile(msg) };
    default:
      return { error: 'Bilinmeyen istek' };
  }
}

// --- yt-dlp'nin kendini güncellemesi ---
// Siteler (özellikle YouTube) sık değiştiği için yt-dlp güncel kalmalı. Yardımcı günde en çok bir kez
// PyPI'ye bakar; yeni sürüm varsa arka planda ayrı klasöre kurar, bir sonraki açılışta devreye girer.

const UPDATE_ALARM = 'ytdlp-guncelle';

async function checkYtdlpUpdate(force = false) {
  try {
    const res = await chrome.runtime.sendNativeMessage(HOST, { tur: 'guncelle', zorla: force });
    helperCache = null; // sürüm bilgisi yenilensin
    return res;
  } catch {
    return null; // yardımcı kurulu değil
  }
}

async function ensureUpdateAlarm() {
  if (!(await chrome.alarms.get(UPDATE_ALARM))) {
    await chrome.alarms.create(UPDATE_ALARM, { delayInMinutes: 2, periodInMinutes: 360 });
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === UPDATE_ALARM) checkYtdlpUpdate();
});
chrome.runtime.onInstalled.addListener(ensureUpdateAlarm);
chrome.runtime.onStartup.addListener(ensureUpdateAlarm);

// --- İndirme yöneticisi kayıtları ---

// Chrome'un indirdiği dosyalar (tek parça) pencere kapalıyken de sürer; kaydı Chrome'un durumuna göre güncelle.
chrome.downloads.onChanged.addListener(async delta => {
  if (!delta.state && !delta.paused) return;
  const rec = (await allRecords()).find(r => r.kind === 'file' && r.downloadId === delta.id);
  if (!rec) return;
  const [item] = await chrome.downloads.search({ id: delta.id }).catch(() => []);
  if (!item) return;
  if (item.state === 'complete' && rec.state !== 'tamamlandi') {
    await patchRecord(rec.id, {
      state: 'tamamlandi',
      size: item.fileSize || item.bytesReceived,
      finished: Date.now(),
      progress: { pct: 100, bytes: item.fileSize || item.bytesReceived },
    });
  } else if (item.state === 'interrupted' && !['iptal', 'hata'].includes(rec.state)) {
    await patchRecord(rec.id, item.error === 'USER_CANCELED' ? { state: 'iptal' } : { state: 'hata', error: `İndirme yarıda kaldı (${item.error}).` });
  } else if (item.state === 'in_progress') {
    const state = item.paused ? 'duraklatildi' : 'indiriliyor';
    if (rec.state !== state) await patchRecord(rec.id, { state });
  }
});

// İndirme penceresi kapanınca indirme duraklatılmış sayılır; yöneticiden sürdürülür.
// (Chrome'un indiricisine bırakılmış dosyalar hariç: onlar pencere kapalıyken de sürer.)
async function pauseOrphans(isOrphan) {
  for (const rec of await allRecords()) {
    const chromeManaged = rec.kind === 'file' && rec.downloadId != null;
    if (!chromeManaged && ['indiriliyor', 'sirada'].includes(rec.state) && isOrphan(rec)) {
      await patchRecord(rec.id, { state: 'duraklatildi' });
    }
  }
}

chrome.tabs.onRemoved.addListener(tabId => pauseOrphans(rec => rec.windowTabId === tabId));
chrome.runtime.onStartup.addListener(() => pauseOrphans(() => true));

chrome.tabs.onRemoved.addListener(tabId => {
  clearTimeout(saveTimers.get(tabId));
  states.delete(tabId);
  chrome.storage.session.remove(storeKey(tabId));
});
