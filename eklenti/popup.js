import {
  activeItems,
  availability as sharedAvailability,
  classify,
  cleanTitle,
  defaultVariant as sharedDefaultVariant,
  formatBytes,
  formatDuration,
  isYoutube,
  variantLabel,
  visibleItems,
} from './lib/medya.js';
import { openDownloadWindow, openManagerWindow } from './lib/pencere.js';
import { captureThumbnail, youtubeThumb } from './lib/kucukresim.js';
import { allRecords, createRecord } from './lib/kayitlar.js';

const $ = sel => document.querySelector(sel);
let tab = null;
let showSmall = false;
let showOthers = false;
let lastKey = '';
let page = emptyPageScan();
let durations = new Map(); // medya listesi adresi → süre (sn)
let playerDuration = 0;
let last = { items: [], play: null };
let helper = null; // yardımcı program kuruluysa { surum, ffmpeg, ytdlp }
let pageThumb = null; // oynatılan videonun önizleme görseli
const choices = new Map(); // öğe → seçilen kalite
const notes = new Map(); // öğe → indirme sonucu notu

function emptyPageScan() {
  return { urls: [], main: null };
}

function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

const ICONS = {
  kopya: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  tamam: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  oynat: '<path d="M8 5.5v13l10.5-6.5z"/>',
  ses: '<path d="M9 17.5V6.5l10-2v11"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>',
  ok: '<path d="m9 6 6 6-6 6"/>',
};

function icon(name) {
  const span = document.createElement('span');
  span.style.display = 'contents';
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

/** "Yalnızca ses" simge düğmesi (sesi ayırmak için yardımcı program gerekir). */
function audioButton(onClick) {
  const b = h('button', 'kopya');
  b.title = 'Yalnızca sesi indir (M4A)';
  b.setAttribute('aria-label', 'Yalnızca sesi indir');
  b.append(icon('ses'));
  b.addEventListener('click', () => onClick(b));
  return b;
}

function thumbImage(src) {
  const img = h('img', 'kapak');
  img.alt = '';
  img.src = src;
  img.addEventListener('error', () => img.remove());
  return img;
}

init();

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  $('#sayfa').textContent = tab.title || tab.url || '';
  $('#kucukler').addEventListener('change', e => {
    showSmall = e.target.checked;
    refresh(true);
  });
  $('#temizle').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'temizle', tabId: tab.id });
    page = emptyPageScan();
    notes.clear();
    refresh(true);
  });
  $('#tani').addEventListener('click', copyDiagnostics);
  $('#indirmeler').addEventListener('click', () => openManagerWindow());
  $('#ayar-ac').addEventListener('click', () => {
    const panel = $('#ayarlar');
    panel.hidden = !panel.hidden;
    $('#ayar-ac').setAttribute('aria-expanded', String(!panel.hidden));
  });
  allRecords()
    .then(list => {
      const active = list.filter(r => r.state === 'indiriliyor' || r.state === 'sirada').length;
      $('#aktif-sayi').textContent = active ? String(active) : '';
    })
    .catch(() => {});
  // Oynatıcı üzerindeki İndir düğmesi (dugme.js) bu ayarı izler.
  chrome.storage.local.get('dugme').then(r => ($('#dugme').checked = r.dugme !== false), () => {});
  $('#dugme').addEventListener('change', e => chrome.storage.local.set({ dugme: e.target.checked }));
  const status = chrome.runtime
    .sendMessage({ type: 'yardimciDurumu' })
    .then(r => (helper = r?.tur === 'merhaba' ? r : null))
    .catch(() => null);
  await Promise.all([scanPage(), refresh(true), status]);
  showHelperStatus();
  refresh(true);
  // Önizleme görseli (oynatıcının kapağı ya da ekrandaki kare); pencereyi bekletmeden sonradan gelir.
  captureThumbnail(tab)
    .then(t => {
      pageThumb = t;
      if (t) refresh(true);
    })
    .catch(() => {});
  setInterval(async () => {
    await scanPage();
    refresh();
  }, 1000);
}

function showHelperStatus() {
  const dot = $('#hazir-nokta');
  dot.hidden = !helper;
  if (helper) {
    const ytdlp = helper.ytdlp ? `yt-dlp ${helper.ytdlp}` : 'yt-dlp yok';
    dot.title = `Yardımcı program hazır · MP4 · ${ytdlp}`;
    $('#yardimci').textContent = `Yardımcı hazır · ${ytdlp}${helper.bekleyen ? ' (güncelleme hazır)' : ''}`;
  } else {
    $('#yardimci').textContent = 'Yardımcı program kurulu değil (yardimci\\kur.bat)';
  }
}

async function copyDiagnostics() {
  let extra = {};
  try {
    extra = (await chrome.runtime.sendMessage({ type: 'tanilama', tabId: tab.id })) || {};
  } catch {
    // arka plan yanıt vermedi
  }
  const info = {
    agGunlugu: extra.net || [],
    yakalananListeler: extra.texts || [],
    surum: chrome.runtime.getManifest?.().version,
    sayfa: tab.url,
    oynatma: last.play,
    sayfaTaramasi: page,
    ogeler: last.items.map(i => ({
      url: i.url,
      tur: i.kind,
      uzanti: i.ext,
      boyut: i.size,
      istek: i.reqType,
      sayfadan: i.fromPage || i.hlsFromPage || false,
      hls: i.hls,
    })),
  };
  await navigator.clipboard.writeText(JSON.stringify(info, null, 1));
  const btn = $('#tani');
  btn.textContent = 'Kopyalandı';
  setTimeout(() => (btn.textContent = 'Tanılama'), 1500);
}

// --- Sayfadaki <video> etiketlerini tara ---

async function scanPage() {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: findVideos,
    });
    const urls = new Set();
    const playing = [];
    for (const r of results || []) {
      for (const v of r.result || []) {
        for (const u of v.urls) urls.add(u);
        if (v.playing) playing.push(v);
      }
    }
    page.urls = [...urls];
    // Asıl video: sesi açık olanlar önce, sonra ekranda en büyük olanı. Küçük sessiz önizlemeler elenir.
    playing.sort((a, b) => a.muted - b.muted || b.area - a.area);
    const main = playing[0];
    page.main = main ? { src: main.src, mse: main.src === 'blob:', duration: main.duration, area: main.area, muted: main.muted } : null;
  } catch {
    // chrome:// ve mağaza sayfaları taranamaz
  }
}

// Bu işlev sayfanın içinde çalışır; dışarıdaki hiçbir şeye erişemez.
function findVideos() {
  const out = [];
  for (const v of document.querySelectorAll('video')) {
    const cur = v.currentSrc || '';
    const mse = cur.startsWith('blob:') || (!cur && !!v.srcObject);
    const urls = [cur, v.src, ...Array.from(v.querySelectorAll('source'), s => s.src)].filter(s => /^https?:/i.test(s || ''));
    out.push({
      src: mse ? 'blob:' : cur,
      urls: [...new Set(urls)],
      playing: !v.paused && !v.ended && v.readyState > 2,
      duration: isFinite(v.duration) ? Math.round(v.duration) : 0,
      area: Math.round(v.clientWidth * v.clientHeight),
      muted: v.muted || v.volume === 0,
    });
  }
  return out;
}

// --- Liste ---

async function refresh(force = false) {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'liste', tabId: tab.id });
  } catch {
    res = null;
  }
  const items = mergePage(res?.items || []);
  const play = res?.play || null;
  last = { items, play };
  const key = JSON.stringify([items, play, page.main, showSmall, showOthers]);
  if (!force && key === lastKey) return;
  lastKey = key;
  render(items, play);
}

function mergePage(items) {
  const known = new Set(items.map(i => i.url));
  const extra = [];
  for (const url of page.urls) {
    if (known.has(url)) continue;
    const cls = classify(url) || { kind: 'file', ext: 'mp4' };
    extra.push({
      id: 'sayfa:' + url,
      url,
      kind: cls.kind,
      ext: cls.ext,
      size: null,
      title: tab.title,
      referer: tab.url,
      fromPage: true,
    });
  }
  return [...items, ...extra];
}

function render(items, play) {
  let active = activeItems(items, play);
  const main = page.main;
  // Eklenti, video başladıktan sonra yüklendiyse oynayan videoyu sayfa taramasından buluruz.
  // Asıl oynatıcı blob: (parça parça) ise küçük bir önizleme dosyasını onun yerine koymayız.
  if (!active.length && main && !main.mse) {
    const it = items.find(i => i.url === main.src);
    if (it) active = [it];
  }
  durations = new Map(items.filter(i => i.hls?.type === 'media' && i.hls.duration).map(i => [i.url, i.hls.duration]));
  playerDuration = main?.duration || play?.duration || 0;
  const activeIds = new Set(active.map(i => i.id));
  const { visible, hiddenSmall, hiddenParts } = visibleItems(items, { showSmall });
  const others = visible.filter(i => !activeIds.has(i.id));
  // Ağdan yakalananlar en yeniden eskiye, sayfadan bulunanlar en sonda.
  const ordered = [...others.filter(i => !i.fromPage).reverse(), ...others.filter(i => i.fromPage)];

  $('#kucuk-yazi').textContent = `Küçük dosyaları göster${hiddenSmall ? ` (${hiddenSmall})` : ''}`;
  renderHint(active, hiddenParts);

  const nodes = [];
  if (active.length) {
    const title = h('div', 'bolum');
    title.append(h('span', null, 'Şu an oynatılan'));
    if (playerDuration) title.append(h('span', null, formatDuration(playerDuration)));
    nodes.push(title);
    nodes.push(...active.map(it => card(it, true)));
  } else if (!isYoutube(tab.url)) {
    nodes.push(emptyView());
  }
  if (ordered.length) {
    const toggle = h('button', `digerleri${showOthers ? ' acik' : ''}`);
    toggle.append(icon('ok'), `Diğer videolar (${ordered.length})`);
    toggle.addEventListener('click', () => {
      showOthers = !showOthers;
      refresh(true);
    });
    nodes.push(toggle);
    if (showOthers) nodes.push(...ordered.map(it => card(it, false)));
  }
  $('#liste').replaceChildren(...nodes);
}

function renderHint(active, hiddenParts) {
  const box = $('#ipucu');
  box.replaceChildren();
  if (isYoutube(tab.url)) {
    if (helper?.ytdlp) {
      const el = h('div', 'kart');
      const top = h('div', 'kart-ust');
      const title = cleanTitle(tab.title) || 'YouTube videosu';
      const name = h('span', 'ad', title);
      name.title = title;
      top.append(name, h('span', 'rozet', 'YOUTUBE'));
      const thumb = youtubeThumb(tab.url);
      if (thumb) el.append(thumbImage(thumb));
      el.append(top, h('div', 'meta', 'En yüksek kalite · MP4'));
      const btn = h('button', 'birincil', 'İndir');
      btn.addEventListener('click', () => startYtdlp(tab.url, false, btn));
      const actions = h('div', 'eylemler');
      actions.append(btn, audioButton(b => startYtdlp(tab.url, false, b, { audio: 'm4a' })));
      el.append(actions);
      box.append(el);
    } else {
      box.append(
        h(
          'div',
          'not not-uyari',
          'YouTube videoları yardımcı programla (yt-dlp) indirilir. Proje klasöründeki yardimci\\kur.bat dosyasıyla kurun.',
        ),
      );
    }
  } else if (!active.length && hiddenParts) {
    box.append(
      h(
        'div',
        'not not-uyari',
        `Video parça parça geliyor (${hiddenParts} parça görüldü) ama parçaların listesi bulunamadı. ` +
          'Tek bir parça videonun yalnızca birkaç saniyesidir. Sayfayı yenileyip videoyu yeniden başlatın.',
      ),
    );
  } else if (!active.length && page.main?.mse) {
    box.append(
      h(
        'div',
        'not not-uyari',
        'Video oynuyor ama parça listesi görülemedi. Sayfayı yenileyip videoyu yeniden başlatın. ' +
          'Yine olmazsa alttaki "Tanılama" düğmesiyle bilgileri kopyalayıp paylaşın.',
      ),
    );
  }
}

/** Kaydın süresi (biliniyorsa). */
function itemDuration(it, variant) {
  const s = it.hls;
  if (s?.type === 'media') return s.duration || 0;
  if (s?.type === 'master') {
    return durations.get(variant?.url) || s.variants.map(v => durations.get(v.url)).find(Boolean) || 0;
  }
  return 0;
}

function emptyView() {
  const el = h('div', 'bos');
  const ring = h('div', 'halka');
  ring.append(icon('oynat'));
  el.append(ring, h('strong', null, 'Videoyu başlatın'), h('div', null, 'Oynattığınız video burada görünecek.'));
  if (helper?.ytdlp && /^https?:/i.test(tab.url || '')) {
    // yt-dlp binlerce siteyi tanır; liste görünmese bile sayfa adresinden indirebilir.
    const btn = h('button', 'metin-dugme', 'Sayfa adresiyle dene');
    btn.title = 'yt-dlp ile sayfa adresinden indir';
    btn.addEventListener('click', () => startYtdlp(tab.url, false, btn));
    el.append(btn);
  }
  return el;
}

async function startYtdlp(url, useTitle, btn, { audio = null } = {}) {
  btn.disabled = true;
  const thumb = pageThumb || (await captureThumbnail(tab).catch(() => null));
  const rec = await createRecord(
    {
      kind: 'ytdlp',
      tabId: tab.id,
      url,
      title: tab.title,
      referer: tab.url,
      useTitle,
      audio,
      thumb,
      quality: audio ? 'Ses · M4A' : 'En yüksek kalite',
    },
    { incognito: tab.incognito },
  );
  await openDownloadWindow(rec.id, tab);
}

function card(it, isActive) {
  const variants = it.hls?.type === 'master' ? it.hls.variants : [];
  const selected = choices.get(it.id) ?? defaultVariant(variants);
  const variant = variants[selected] || null;

  const el = h('div', 'kart');
  if (isActive && pageThumb) el.append(thumbImage(pageThumb));
  const top = h('div', 'kart-ust');
  const name = h('span', 'ad', isActive ? cleanTitle(tab.title) || displayName(it) : displayName(it));
  name.title = it.url;
  top.append(name, h('span', `rozet rozet-${it.kind}`, badgeText(it)));
  el.append(top, h('div', 'meta', metaText(it, variant)));

  // Kayıt, oynatıcıdaki videodan belirgin biçimde kısaysa uyar.
  const dur = itemDuration(it, variant);
  if (isActive && playerDuration > 20 && dur && dur < playerDuration * 0.8) {
    el.append(
      h(
        'div',
        'not not-uyari',
        `Oynatıcıdaki video ${formatDuration(playerDuration)}, bu kayıt ${formatDuration(dur)}. Videonun yalnızca bir bölümü olabilir.`,
      ),
    );
  }

  const actions = h('div', 'eylemler');
  if (variants.length) {
    const select = h('select');
    variants.forEach((v, i) => {
      const o = h('option', null, variantLabel(v));
      o.value = String(i);
      select.append(o);
    });
    select.value = String(selected);
    select.addEventListener('change', () => {
      choices.set(it.id, Number(select.value));
      refresh(true);
    });
    actions.append(select);
  }

  const status = availability(it, variant);
  const btn = h('button', 'birincil', 'İndir');
  btn.disabled = !status.ok;
  btn.addEventListener('click', () => startDownload(it, variant, btn));
  const copy = h('button', 'kopya');
  copy.title = 'Video bağlantısını kopyala';
  copy.setAttribute('aria-label', 'Video bağlantısını kopyala');
  copy.append(icon('kopya'));
  copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(variant?.url || it.url);
    copy.replaceChildren(icon('tamam'));
    copy.classList.add('tamam');
    setTimeout(() => {
      copy.replaceChildren(icon('kopya'));
      copy.classList.remove('tamam');
    }, 1200);
  });
  if (helper && status.ok) actions.append(btn, audioButton(b => startDownload(it, variant, b, { audio: 'm4a' })), copy);
  else actions.append(btn, copy);

  if (it.guessed) {
    el.append(h('div', 'not not-bilgi', 'Oynatıcının listesi doğrudan görülemedi; sayfadaki son akış gösteriliyor.'));
  }
  if (status.reason) el.append(h('div', `not ${status.ok ? 'not-bilgi' : 'not-uyari'}`, status.reason));
  const note = notes.get(it.id);
  if (note) el.append(h('div', `not not-${note.type}`, note.text));
  el.append(actions);
  return el;
}

function badgeText(it) {
  if (it.kind === 'hls') return 'HLS';
  if (it.kind === 'dash') return 'DASH';
  return (it.ext || 'video').toUpperCase();
}

function displayName(it) {
  try {
    const u = new URL(it.url);
    let file = u.pathname.split('/').pop() || '';
    try {
      file = decodeURIComponent(file);
    } catch {
      // bozuk kodlama; olduğu gibi bırak
    }
    const name = it.kind === 'file' ? file || u.hostname : `${file || 'akış'} · ${u.hostname}`;
    return name.length > 60 ? name.slice(0, 57) + '…' : name;
  } catch {
    return it.url;
  }
}

function metaText(it, variant) {
  const parts = [];
  const s = it.hls;
  if (it.kind === 'file') parts.push(it.size ? formatBytes(it.size) : 'Boyut bilinmiyor');
  else if (it.kind === 'dash') parts.push('DASH akışı');
  else if (!s) parts.push(it.fromPage ? 'Akış' : 'İnceleniyor…');
  else if (s.type === 'master') {
    const dur = itemDuration(it, variant);
    if (dur) parts.push(formatDuration(dur));
    parts.push(`${s.variants.length} kalite seçeneği`);
  } else if (s.type === 'media') {
    if (s.duration) parts.push(formatDuration(s.duration));
    parts.push(`${s.segments} parça`);
    if (s.encrypted && !s.drm) parts.push('AES şifreli');
  } else parts.push('Akış');
  if (it.fromPage) parts.push('sayfadan bulundu');
  return parts.join(' · ');
}

const defaultVariant = variants => sharedDefaultVariant(variants, helper);
const availability = (it, variant) => sharedAvailability(it, variant, helper);

// Her indirme, önce boyutun görülüp onaylandığı indirme penceresinde açılır (IDM'deki gibi).
async function startDownload(it, variant, btn, { audio = null } = {}) {
  btn.disabled = true;
  try {
    const thumb = pageThumb || (await captureThumbnail(tab).catch(() => null));
    const rec = await createRecord(
      {
        kind: it.kind === 'dash' ? 'ytdlp' : it.kind === 'file' ? 'file' : 'hls',
        tabId: tab.id,
        // Ana liste ve seçilen kalite ayrı gönderilir: ses ayrıysa indirici ses listesini ana listeden bulur.
        url: it.url,
        variantUrl: variant?.url,
        ext: it.ext,
        size: it.size || null,
        duration: playerDuration || null,
        title: tab.title,
        referer: it.referer || tab.url,
        useTitle: true,
        audio,
        thumb,
        quality: audio ? 'Ses · M4A' : variant ? variantLabel(variant) : '',
      },
      { incognito: tab.incognito },
    );
    await openDownloadWindow(rec.id, tab);
  } catch (err) {
    notes.set(it.id, { type: 'hata', text: `İndirme başlatılamadı: ${err?.message || err}` });
    refresh(true);
  }
}
