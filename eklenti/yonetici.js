// İndirme yöneticisi (IDM'nin ana penceresi gibi): bütün indirmeler tek listede.
// Devam edenler canlı izlenir; duraklatılan, bekleyen ve başarısız olanlar buradan sürdürülür.

import { STATES, allRecords, isRecordKey, patchRecord, removeRecord } from './lib/kayitlar.js';
import { formatBytes, formatDuration } from './lib/medya.js';
import { HOST } from './lib/yardimci.js';
import { openDownloadWindow } from './lib/pencere.js';

const $ = sel => document.querySelector(sel);
let filter = 'hepsi';
let records = [];
const liveBytes = new Map(); // Chrome indiricisindeki dosyalar için anlık bayt

const ICONS = {
  indir: '<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
  dur: '<rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/>',
  tamam: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  saat: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 2"/>',
  hata: '<circle cx="12" cy="12" r="8"/><path d="M12 8v5"/><path d="M12 16.5v.01"/>',
  iptal: '<path d="m7 7 10 10"/><path d="M17 7 7 17"/>',
};
const STATE_ICON = {
  indiriliyor: 'indir',
  sirada: 'saat',
  yeni: 'saat',
  bekliyor: 'saat',
  duraklatildi: 'dur',
  tamamlandi: 'tamam',
  hata: 'hata',
  iptal: 'iptal',
};
const GROUPS = {
  hepsi: () => true,
  aktif: r => ['indiriliyor', 'sirada'].includes(r.state),
  bekleyen: r => ['bekliyor', 'duraklatildi', 'yeni'].includes(r.state),
  biten: r => r.state === 'tamamlandi',
  hatali: r => ['hata', 'iptal'].includes(r.state),
};
const ORDER = { indiriliyor: 0, sirada: 1, duraklatildi: 2, bekliyor: 3, yeni: 4, hata: 5, tamamlandi: 6, iptal: 7 };

function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

function icon(name) {
  const span = h('span', 'simge');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

function hostOf(url) {
  try {
    return /^https?:/i.test(url || '') ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

// --- Başlangıç ---

init();

async function init() {
  for (const btn of document.querySelectorAll('.filtreler button')) {
    btn.addEventListener('click', () => {
      filter = btn.dataset.filtre;
      for (const b of document.querySelectorAll('.filtreler button')) b.classList.toggle('secili', b === btn);
      render();
    });
  }
  $('#temizle').addEventListener('click', clearFinished);
  $('#klasor').addEventListener('click', openFolder);
  $('#denetle').addEventListener('click', checkUpdate);
  showYtdlpVersion();
  const parallel = (await chrome.storage.local.get('eszamanli')).eszamanli || 3;
  $('#eszamanli').value = String(parallel);
  $('#eszamanli').addEventListener('change', e => chrome.storage.local.set({ eszamanli: Number(e.target.value) }));
  const links = Number((await chrome.storage.local.get('baglanti')).baglanti) || 8;
  $('#baglanti').value = String([1, 4, 8, 16].includes(links) ? links : 8);
  $('#baglanti').addEventListener('change', e => chrome.storage.local.set({ baglanti: Number(e.target.value) }));

  let timer = 0;
  chrome.storage.onChanged.addListener(changes => {
    if (!Object.keys(changes).some(isRecordKey)) return;
    clearTimeout(timer);
    timer = setTimeout(load, 120);
  });
  await load();
  setInterval(pollChromeDownloads, 1000);
}

async function load() {
  records = await allRecords();
  render();
}

// Chrome indiricisindeki dosyalar pencere kapalıyken de ilerler; anlık baytı oradan oku.
async function pollChromeDownloads() {
  const active = records.filter(r => r.kind === 'file' && r.state === 'indiriliyor' && r.downloadId != null);
  if (!active.length) return;
  let changed = false;
  for (const r of active) {
    const [item] = await chrome.downloads.search({ id: r.downloadId }).catch(() => []);
    if (!item) continue;
    liveBytes.set(r.id, { bytes: item.bytesReceived || 0, total: item.totalBytes > 0 ? item.totalBytes : r.size || 0 });
    changed = true;
  }
  if (changed) render();
}

// --- Çizim ---

function render() {
  const counts = {};
  for (const [key, test] of Object.entries(GROUPS)) counts[key] = records.filter(test).length;
  for (const btn of document.querySelectorAll('.filtreler button')) {
    btn.querySelector('span').textContent = counts[btn.dataset.filtre] || '';
  }
  const parts = [];
  if (counts.aktif) parts.push(`${counts.aktif} devam ediyor`);
  if (counts.bekleyen) parts.push(`${counts.bekleyen} bekliyor`);
  if (counts.biten) parts.push(`${counts.biten} tamamlandı`);
  if (counts.hatali) parts.push(`${counts.hatali} başarısız`);
  $('#ozet').textContent = parts.join(' · ') || 'Henüz indirme yok';

  const list = records
    .filter(GROUPS[filter])
    .sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || (b.finished || b.updated || 0) - (a.finished || a.updated || 0));
  const nodes = list.length ? list.map(row) : [emptyView()];
  $('#liste').replaceChildren(...nodes);
}

function emptyView() {
  const el = h('div', 'bos');
  el.append(
    h('strong', null, filter === 'hepsi' ? 'Henüz indirme yok' : 'Bu bölümde indirme yok'),
    h('div', null, 'Bir videoyu oynatıp oynatıcıdaki ya da eklenti penceresindeki İndir düğmesine basın.'),
  );
  return el;
}

/** Önizleme görseli varsa onu (köşesinde durum simgesiyle), yoksa yalnızca durum simgesini gösterir. */
function preview(r) {
  if (!r.thumb) return icon(STATE_ICON[r.state] || 'saat');
  const box = h('div', 'onizleme');
  const img = h('img');
  img.alt = '';
  img.src = r.thumb;
  img.addEventListener('error', () => box.replaceWith(icon(STATE_ICON[r.state] || 'saat')));
  const badge = icon(STATE_ICON[r.state] || 'saat');
  badge.classList.add('rozet-simge');
  box.append(img, badge);
  return box;
}

function row(r) {
  const el = h('div', `satir durum-${r.state}`);
  el.append(preview(r));

  const body = h('div', 'govde');
  const title = r.name || r.title || 'Video';
  const name = h('div', 'ad', title);
  name.title = title;
  body.append(name);

  const live = liveBytes.get(r.id);
  const p = { ...(r.progress || {}), ...(live || {}) };
  const total = p.total || r.size || 0;
  const pct = total && p.bytes ? Math.min(100, Math.floor((p.bytes / total) * 100)) : p.pct || 0;

  const meta = h('div', 'meta');
  const status = h('span', 'durum-yazi', STATES[r.state] || r.state);
  meta.append(status);
  const bits = [];
  if (r.state === 'indiriliyor') {
    bits.push(`%${pct}`);
    if (p.bytes) bits.push(total ? `${formatBytes(p.bytes)} / ${formatBytes(total)}` : formatBytes(p.bytes));
    if (p.speed) bits.push(`${formatBytes(Math.round(p.speed))}/sn`);
    if (p.eta > 1) bits.push(`kalan ${formatDuration(p.eta)}`);
    if (p.baglanti > 1) bits.push(`${p.baglanti} bağlantı`);
  } else if (r.state === 'duraklatildi') {
    bits.push(`%${pct}`);
    if (p.bytes) bits.push(total ? `${formatBytes(p.bytes)} / ${formatBytes(total)}` : formatBytes(p.bytes));
  } else if (r.state === 'tamamlandi') {
    if (r.size) bits.push(formatBytes(r.size));
    if (r.duration) bits.push(formatDuration(r.duration));
    if (r.finished) bits.push(new Date(r.finished).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }));
  } else if (r.state === 'hata' && r.error) {
    bits.push(r.error);
  } else if (r.size) {
    bits.push(`~${formatBytes(r.size)}`);
  }
  if (r.state !== 'hata') {
    if (r.quality) bits.push(r.quality);
    const host = hostOf(r.referer) || hostOf(r.url);
    if (host) bits.push(host);
  }
  if (bits.length) meta.append(' · ' + bits.join(' · '));
  meta.title = meta.textContent;
  body.append(meta);

  if (['indiriliyor', 'duraklatildi', 'sirada'].includes(r.state)) {
    const bar = h('div', 'cubuk');
    const fill = h('div');
    fill.style.width = `${pct}%`;
    bar.append(fill);
    body.append(bar);
  }
  el.append(body);
  el.append(actions(r));
  if (r.state === 'tamamlandi') el.addEventListener('dblclick', () => openFile(r));
  return el;
}

function button(text, cls, onClick, title) {
  const b = h('button', `${cls} kucuk`, text);
  if (title) b.title = title;
  b.addEventListener('click', e => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

function actions(r) {
  const box = h('div', 'eylemler');
  switch (r.state) {
    case 'indiriliyor':
      box.append(
        button('Göster', 'ikincil', () => command(r, 'goster'), 'İndirme penceresini öne getir'),
        button('Duraklat', 'ikincil', () => command(r, 'duraklat')),
        button('İptal', 'ikincil', () => command(r, 'iptal')),
      );
      break;
    case 'sirada':
      box.append(button('İptal', 'ikincil', () => command(r, 'iptal')));
      break;
    case 'duraklatildi':
      box.append(button('Devam et', 'birincil', () => resume(r)), button('Kaldır', 'ikincil', () => remove(r)));
      break;
    case 'bekliyor':
    case 'yeni':
      box.append(button('Başlat', 'birincil', () => resume(r)), button('Kaldır', 'ikincil', () => remove(r)));
      break;
    case 'hata':
      box.append(button('Yeniden dene', 'birincil', () => resume(r)), button('Kaldır', 'ikincil', () => remove(r)));
      break;
    case 'iptal':
      box.append(button('Yeniden başlat', 'ikincil', () => restart(r)), button('Kaldır', 'ikincil', () => remove(r)));
      break;
    case 'tamamlandi':
      box.append(
        button('Aç', 'birincil', () => openFile(r)),
        button('Klasör', 'ikincil', () => showFile(r), 'Klasörde göster'),
        button('Kaldır', 'ikincil', () => remove(r), 'Listeden kaldır (dosya silinmez)'),
      );
      break;
  }
  return box;
}

// --- Eylemler ---

/** İndirme penceresi açık mı? (pencere kapanınca indirme duraklatılmış sayılır) */
async function windowAlive(r) {
  if (r.windowTabId == null) return false;
  try {
    await chrome.tabs.get(r.windowTabId);
    return true;
  } catch {
    return false;
  }
}

async function command(r, komut) {
  if (await windowAlive(r)) {
    chrome.runtime.sendMessage({ type: 'indirmeKomutu', id: r.id, komut }).catch(() => {});
    return;
  }
  // Pencere yok: Chrome'un indirdiği dosyayı doğrudan, diğerlerini kayıt üzerinden yönet.
  if (r.kind === 'file' && r.downloadId != null) {
    if (komut === 'duraklat') await chrome.downloads.pause(r.downloadId).catch(() => {});
    if (komut === 'iptal') await chrome.downloads.cancel(r.downloadId).catch(() => {});
  } else if (komut === 'iptal') {
    await chrome.runtime.sendNativeMessage(HOST, { tur: 'iptal', id: r.id, taban: r.taban }).catch(() => {});
  }
  if (komut === 'goster') return resume(r);
  await patchRecord(r.id, { state: komut === 'iptal' ? 'iptal' : 'duraklatildi' });
}

async function resume(r) {
  if (await windowAlive(r)) {
    chrome.runtime.sendMessage({ type: 'indirmeKomutu', id: r.id, komut: 'devam' }).catch(() => {});
    chrome.runtime.sendMessage({ type: 'indirmeKomutu', id: r.id, komut: 'goster' }).catch(() => {});
    return;
  }
  await patchRecord(r.id, { confirmed: true });
  await openDownloadWindow(r.id, null);
}

async function restart(r) {
  await patchRecord(r.id, { checkpoint: null, taban: null, downloadId: null, progress: null, error: null, confirmed: true });
  await openDownloadWindow(r.id, null);
}

async function remove(r) {
  // Yarım kalmış bir indirme kaldırılıyorsa geçici dosyalarını da sil.
  if (['duraklatildi', 'hata', 'bekliyor', 'sirada'].includes(r.state)) {
    if (r.kind === 'file' && r.downloadId != null) await chrome.downloads.cancel(r.downloadId).catch(() => {});
    else await chrome.runtime.sendNativeMessage(HOST, { tur: 'iptal', id: r.id, taban: r.taban }).catch(() => {});
  }
  await removeRecord(r.id);
}

async function clearFinished() {
  for (const r of records) if (r.state === 'tamamlandi' || r.state === 'iptal') await removeRecord(r.id);
}

async function openFile(r) {
  if (r.path) await chrome.runtime.sendNativeMessage(HOST, { tur: 'ac', yol: r.path }).catch(() => {});
  else if (r.downloadId != null) chrome.downloads.open(r.downloadId);
}

async function showFile(r) {
  if (r.path) await chrome.runtime.sendNativeMessage(HOST, { tur: 'goster', yol: r.path }).catch(() => {});
  else if (r.downloadId != null) chrome.downloads.show(r.downloadId);
}

// --- yt-dlp sürümü ve güncelleme ---

async function showYtdlpVersion() {
  const info = await chrome.runtime.sendMessage({ type: 'yardimciDurumu', yenile: true }).catch(() => null);
  if (info?.tur !== 'merhaba') {
    $('#ytdlp').textContent = 'Yardımcı program kurulu değil';
    $('#denetle').hidden = true;
    return;
  }
  $('#ytdlp').textContent = info.bekleyen
    ? `yt-dlp ${info.ytdlp} · ${info.bekleyen} hazır`
    : `yt-dlp ${info.ytdlp || '—'}`;
}

async function checkUpdate() {
  const btn = $('#denetle');
  btn.disabled = true;
  btn.textContent = 'Denetleniyor…';
  const res = await chrome.runtime.sendMessage({ type: 'ytdlpGuncelle' }).catch(() => null);
  btn.disabled = false;
  btn.textContent = 'Güncellemeyi denetle';
  if (!res || res.tur === 'hata') {
    $('#ytdlp').textContent = 'Güncelleme denetlenemedi';
    return;
  }
  const texts = {
    guncel: `yt-dlp ${res.surum} · güncel`,
    indiriliyor: `yt-dlp ${res.yeni} indiriliyor · sonraki indirmede devreye girer`,
    beklemede: `yt-dlp ${res.yeni} hazır · sonraki indirmede devreye girer`,
  };
  $('#ytdlp').textContent = texts[res.durum] || `yt-dlp ${res.surum || ''}`;
}

async function openFolder() {
  try {
    const res = await chrome.runtime.sendNativeMessage(HOST, { tur: 'klasor' });
    if (res?.tur === 'tamam') return;
  } catch {
    // yardımcı yok
  }
  chrome.downloads.showDefaultFolder();
}
