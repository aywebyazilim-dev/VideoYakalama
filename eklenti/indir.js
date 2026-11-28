// İndirme penceresi (IDM'deki gibi):
//   1. Dosya bilgisi: ad, kaynak, kalite, süre, boyut → "İndirmeyi başlat" ya da "Daha sonra"
//   2. İndirme durumu: indirilen, hız, kalan süre; Duraklat / Devam et (kaldığı yerden)
//   3. Bitince Aç / Klasörü aç / Kapat
// Her indirme, indirme yöneticisinde bir kayıttır (lib/kayitlar.js); pencere o kaydı günceller.

import { DownloadError, downloadHls, headSize, probeHls } from './lib/indirici.js';
import { buildFilename, cleanTitle, defaultVariant, formatBytes, formatDuration, variantLabel } from './lib/medya.js';
import { hostsOf, isWebUrl, newRuleId, removeRule, setHeaderRule } from './lib/kurallar.js';
import { HOST, Helper, cookiesFor, helperSink } from './lib/yardimci.js';
import { activeCount, getRecord, isRecordKey, maxParallel, patchRecord, removeRecord } from './lib/kayitlar.js';
import { openManagerWindow } from './lib/pencere.js';

const $ = sel => document.querySelector(sel);
const id = location.hash.slice(1) || 'is';
const hosts = new Set();
const NO_HELPER =
  'Bu video yardımcı programla (yt-dlp) indirilir ama yardımcı kurulu değil. ' +
  'Proje klasöründeki yardimci\\kur.bat dosyasına çift tıklayarak kurun.';
let job = null; // indirme kaydı
let ruleId = null;
let helper = null;
let sink = null;
let name = '';
let ctrl = new AbortController();
let running = false;
let blobMode = false; // yardımcı yok: veri tarayıcı belleğinde; kaldığı yerden sürdürülemez
let pauseRequested = false;
let cancelled = false;
let resumeSignal = null; // duraklatılmışken: true → devam, false → iptal
let retrySignal = null; // hata sonrası: true → yeniden dene
let progress = { pct: 0, bytes: 0, total: 0, speed: 0, eta: 0 };
let lastProgressSave = 0;

/** İndirmeyi başlatmayı engelleyen durum (DRM, canlı yayın, yardımcı yok…). */
class Blocked extends DownloadError {}

$('#iptal').addEventListener('click', cancelDownload);
$('#kapat').addEventListener('click', closeSelf);
$('#hepsi').addEventListener('click', () => openManagerWindow());
$('#duraklat').addEventListener('click', () => (resumeSignal ? resumeSignal(true) : requestPause()));
$('#yeniden').addEventListener('click', () => retrySignal?.(true));
window.addEventListener('beforeunload', e => {
  // Yardımcıyla inen videolar pencere kapanınca duraklar ve sonra sürdürülebilir; tarayıcıda toplananlar kaybolur.
  if (running && blobMode) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// İndirme yöneticisinden gelen komutlar
chrome.runtime.onMessage.addListener(m => {
  if (m?.type !== 'indirmeKomutu' || m.id !== id) return;
  if (m.komut === 'duraklat') requestPause();
  else if (m.komut === 'devam') (resumeSignal || retrySignal)?.(true);
  else if (m.komut === 'iptal') cancelDownload();
  else if (m.komut === 'goster') focusSelf();
});

main();

async function main() {
  job = (await getRecord(id)) || (await legacyJob());
  if (!job) {
    showProgressView();
    return finish('hata', 'İndirme bilgisi bulunamadı. Açılır pencereden yeniden başlatın.');
  }
  name = job.name || cleanTitle(job.title) || 'video';
  $('#baslik').textContent = name;
  $('#baslik').title = name;
  $('#ad').value = name;
  $('#kaynak').textContent = hostOf(job.referer) || hostOf(job.url);
  $('#kaynak').title = job.url;
  document.title = `Dosya bilgisi — ${name}`;
  showThumb(job.thumb);
  const me = await chrome.tabs.getCurrent().catch(() => null);
  if (me?.id != null) job = (await patchRecord(id, { windowTabId: me.id })) || job;

  // Yardımcı kuruluysa parçalar diske yazılır ve video MP4 olur; değilse tarayıcıda toplanır.
  helper = await Helper.connect().catch(() => null);
  $('#uzanti').textContent = '.' + (job.audio || (job.kind === 'file' ? job.ext || 'mp4' : 'mp4'));
  if (isWebUrl(job.referer) && job.kind !== 'ytdlp') {
    ruleId = newRuleId();
    await allowHosts([job.url]);
  }

  let choice;
  if (job.confirmed) {
    // İndirme yöneticisinden "Başlat / Devam et / Yeniden dene": bilgi adımı atlanır.
    choice = { variantUrl: job.variantUrl || null, height: job.height || null };
  } else {
    choice = await confirmStep();
    if (!choice) {
      if (job.state === 'yeni') await removeRecord(id);
      removeHeaderRule();
      return closeSelf();
    }
    name = cleanTitle($('#ad').value) || name;
    job =
      (await patchRecord(id, {
        name,
        variantUrl: choice.variantUrl,
        height: choice.height,
        audio: choice.audio || null,
        quality: choice.audio ? AUDIO_LABELS[choice.audio] : job.quality || '',
        size: job.size || null,
        confirmed: true,
        ...(choice.later ? { state: 'bekliyor' } : {}),
      })) || job;
    if (choice.later) {
      removeHeaderRule();
      return closeSelf();
    }
  }
  await downloadLoop(choice);
  removeHeaderRule();
}

const AUDIO_LABELS = { m4a: 'Ses · M4A', mp3: 'Ses · MP3 320' };

/** Videonun önizleme görseli: varsa logo yerine başlığın yanında görünür. */
function showThumb(src) {
  if (!src) return;
  const img = $('#kapak');
  img.onload = () => {
    img.hidden = false;
    $('#logo').hidden = true;
  };
  img.onerror = () => {
    img.hidden = true;
    $('#logo').hidden = false;
  };
  img.src = src;
}

/** Eski sürümlerin oturum deposundaki iş bilgisi (kayıt olarak saklanmaz). */
async function legacyJob() {
  const key = 'is_' + location.hash.slice(1);
  const old = (await chrome.storage.session.get(key))[key];
  return old ? { ...old, id, state: 'yeni' } : null;
}

function removeHeaderRule() {
  if (ruleId) removeRule(ruleId).catch(() => {});
  ruleId = null;
}

function hostOf(url) {
  try {
    return /^https?:/i.test(url || '') ? new URL(url).hostname : '';
  } catch {
    return '';
  }
}

function headers() {
  return isWebUrl(job.referer) ? { Referer: job.referer } : {};
}

async function getText(url) {
  if (job.tabId == null) return null;
  try {
    return (await chrome.runtime.sendMessage({ type: 'listeMetni', tabId: job.tabId, url }))?.text || null;
  } catch {
    return null;
  }
}

async function allowHosts(urls) {
  if (!ruleId) return;
  const before = hosts.size;
  for (const host of hostsOf(urls)) hosts.add(host);
  if (before && hosts.size === before) return;
  try {
    await setHeaderRule(ruleId, { referer: job.referer, requestDomains: [...hosts], forFetch: true });
  } catch (err) {
    console.warn('Başlık kuralı eklenemedi:', err);
  }
}

// --- 1. adım: dosya bilgisi ve onay ---

function setText(elId, text) {
  const el = document.getElementById(elId);
  el.textContent = text;
  el.title = text;
}

function prepNote(text, type = 'uyari') {
  const el = $('#hazirlik-not');
  el.hidden = !text;
  el.className = `not not-${type}`;
  el.textContent = text || '';
}

// Boyut satırı: video seçiliyken kalitenin boyutu, yalnızca ses seçiliyken sesin tahmini boyutu.
let videoSizeText = 'Hesaplanıyor…';
let videoExt = 'mp4';
let audioInfo = null; // yt-dlp'nin bildirdiği en iyi ses akışı { boyut, kbps }
let currentChoice = null;

function showVideoSize(text) {
  videoSizeText = text;
  if (!currentChoice?.audio) setText('boyut', text);
}

function audioSizeText(fmt) {
  if (fmt === 'm4a' && audioInfo?.boyut) return `~${formatBytes(audioInfo.boyut)}`;
  if (!job.duration) return 'Bilinmiyor';
  const bytesPerSecond = fmt === 'mp3' ? 40000 : (audioInfo?.kbps || 128) * 125; // MP3 320 kbps; AAC ~128 kbps
  return `~${formatBytes(Math.round(job.duration * bytesPerSecond))}`;
}

/** Biçim seçimine göre uzantıyı, kalite satırını ve boyutu güncelle. */
function refreshFormat() {
  const fmt = currentChoice?.audio || null;
  $('#uzanti').textContent = '.' + (fmt || videoExt);
  $('#kalite-etiket').hidden = !!fmt;
  $('#kalite-satir').hidden = !!fmt;
  setText('boyut', fmt ? audioSizeText(fmt) : videoSizeText);
}

function setupFormat(choice) {
  const sel = $('#bicim');
  videoExt = job.kind === 'file' ? job.ext || 'mp4' : 'mp4';
  sel.options[0].textContent = `Video · ${videoExt.toUpperCase()}`;
  if (!helper) {
    // Sesi ayırmak için ffmpeg gerekir; o da yardımcı programla gelir.
    for (const opt of sel.options) if (opt.value) opt.disabled = true;
    sel.title = 'Yalnızca ses indirmek için yardımcı program gerekiyor (yardimci\\kur.bat).';
    choice.audio = null;
  }
  sel.value = choice.audio || '';
  sel.addEventListener('change', () => {
    choice.audio = sel.value || null;
    refreshFormat();
  });
  refreshFormat();
}

function confirmStep() {
  const choice = { variantUrl: job.variantUrl || null, height: job.height || null, audio: job.audio || null, later: false };
  currentChoice = choice;
  setupFormat(choice);
  const start = $('#baslat');
  let blocked = false;
  const setBlocked = b => {
    blocked = b;
    start.disabled = b;
    $('#sonra').disabled = b;
  };
  return new Promise(resolve => {
    const go = later => {
      if (start.disabled && !later) return;
      choice.later = later;
      resolve(choice);
    };
    start.addEventListener('click', () => go(false));
    $('#sonra').addEventListener('click', () => go(true));
    $('#vazgec').addEventListener('click', () => resolve(null));
    document.addEventListener('keydown', e => {
      if ($('#hazirlik').hidden) return;
      if (e.key === 'Escape') resolve(null);
      else if (e.key === 'Enter' && e.target.tagName !== 'SELECT') go(false);
    });

    if (job.duration) setText('sure', formatDuration(job.duration));
    // Bilgi gecikirse (yavaş sunucu) bekletme: 15 sn sonra boyut bilinmeden de başlatılabilir.
    const unlock = () => {
      if (!blocked) start.disabled = false;
    };
    const timer = setTimeout(unlock, 15000);
    (async () => {
      try {
        if (job.kind === 'file') await probeFile();
        else if (job.kind === 'ytdlp') await probeYtdlp(choice);
        else await probeStream(choice, setBlocked);
      } catch (err) {
        if (err instanceof Blocked) setBlocked(true);
        for (const elId of ['boyut', 'kalite-yazi']) {
          if (/Hesaplanıyor|alınıyor/.test(document.getElementById(elId).textContent)) setText(elId, 'Bilinmiyor');
        }
        prepNote(err?.message || String(err), err instanceof Blocked ? 'uyari' : 'bilgi');
      }
      refreshFormat();
      clearTimeout(timer);
      unlock();
      if (!start.disabled) start.focus();
    })();
  });
}

async function probeFile() {
  setText('kalite-yazi', 'Özgün dosya');
  const size = job.size || (await headSize(job.url));
  if (size) job.size = size;
  showVideoSize(size ? formatBytes(size) : 'Bilinmiyor');
}

async function probeStream(choice, setBlocked) {
  const info = await probeHls({ url: job.url, getText });
  if (info.drm) throw new Blocked('Bu video DRM ile korunuyor; indirilemez.');
  if (info.live) throw new Blocked('Canlı yayın; şimdilik desteklenmiyor.');
  if (info.duration) {
    job.duration = info.duration;
    setText('sure', formatDuration(info.duration));
  }
  videoExt = helper || info.fmp4 ? 'mp4' : 'ts';
  $('#bicim').options[0].textContent = `Video · ${videoExt.toUpperCase()}`;
  refreshFormat();
  if (!info.variants) {
    setText('kalite-yazi', 'Tek kalite');
    showVideoSize(info.size ? `~${formatBytes(info.size)}` : 'Bilinmiyor');
    if (info.size) job.size = info.size;
    return;
  }
  const sel = $('#kalite-sec');
  info.variants.forEach((v, i) => sel.append(new Option(`${variantLabel(v)}${v.size ? ` · ~${formatBytes(v.size)}` : ''}`, String(i))));
  const preset = info.variants.findIndex(v => v.url === choice.variantUrl);
  sel.value = String(preset >= 0 ? preset : defaultVariant(info.variants, helper));
  const apply = () => {
    const v = info.variants[Number(sel.value)];
    choice.variantUrl = v.url;
    job.size = v.size || null;
    job.quality = variantLabel(v);
    showVideoSize(v.size ? `~${formatBytes(v.size)}` : 'Bilinmiyor');
    const stop = v.separateAudio && !helper;
    setBlocked(stop);
    prepNote(stop ? 'Bu kalitede ses ayrı geliyor; birleştirmek için yardımcı program gerekiyor (yardimci\\kur.bat).' : '');
  };
  sel.addEventListener('change', apply);
  sel.hidden = false;
  $('#kalite-yazi').hidden = true;
  apply();
}

async function probeYtdlp(choice) {
  if (!helper?.info?.ytdlp) throw new Blocked(NO_HELPER);
  showVideoSize('Bilgiler alınıyor…');
  setText('kalite-yazi', 'Bilgiler alınıyor…');
  const cerezler = await cookiesFor([job.url, job.referer]);
  const info = await new Promise((resolve, reject) => {
    helper.on(id, m => {
      if (m.tur === 'bilgi') resolve(m);
      else if (m.tur === 'hata') reject(new DownloadError(m.mesaj));
    });
    helper.request({ tur: 'bilgi', id, url: job.url, basliklar: headers(), cerezler }).catch(reject);
  });
  // YouTube gibi sitelerde sekme başlığı yerine videonun asıl adı (kullanıcı değiştirmediyse).
  if (info.baslik && !job.useTitle && $('#ad').value === name) {
    name = info.baslik;
    $('#ad').value = name;
    $('#baslik').textContent = name;
  }
  if (info.sure) {
    job.duration = info.sure;
    setText('sure', formatDuration(info.sure));
  }
  audioInfo = info.ses || null;
  if (info.kucukresim && !job.thumb) {
    job.thumb = info.kucukresim;
    showThumb(job.thumb);
    patchRecord(id, { thumb: job.thumb });
  }
  const q = info.kaliteler || [];
  if (!q.length) {
    setText('kalite-yazi', 'En yüksek');
    showVideoSize('Bilinmiyor');
    return;
  }
  const sel = $('#kalite-sec');
  q.forEach((k, i) => {
    const fps = k.fps > 30 ? Math.round(k.fps) : '';
    sel.append(new Option(`${k.yukseklik}p${fps}${k.boyut ? ` · ~${formatBytes(k.boyut)}` : ''}`, String(i)));
  });
  const apply = () => {
    const k = q[Number(sel.value)];
    choice.height = k.yukseklik;
    job.size = k.boyut || null;
    job.quality = `${k.yukseklik}p`;
    showVideoSize(k.boyut ? `~${formatBytes(k.boyut)}` : 'Bilinmiyor');
  };
  sel.addEventListener('change', apply);
  sel.value = '0';
  sel.hidden = false;
  $('#kalite-yazi').hidden = true;
  apply();
}

// --- 2. adım: indirme (duraklat / devam / yeniden dene döngüsü) ---

async function downloadLoop(choice) {
  showProgressView();
  await patchRecord(id, { size: job.size || null, duration: job.duration || null, quality: job.quality || '' });
  for (;;) {
    ctrl = new AbortController();
    pauseRequested = false;
    cancelled = false;
    await waitForSlot();
    if (cancelled) return markCancelled();

    running = true;
    job = (await patchRecord(id, { state: 'indiriliyor', error: null })) || job;
    setButtons('calisiyor');
    $('#evre').textContent = 'İndiriliyor';
    const started = performance.now();
    try {
      const result = await runOnce(choice, started);
      running = false;
      job =
        (await patchRecord(id, {
          state: 'tamamlandi',
          path: result.path || null,
          downloadId: result.downloadId ?? job.downloadId ?? null,
          size: result.size || job.size || null,
          duration: result.duration || job.duration || null,
          finished: Date.now(),
          checkpoint: null,
          progress: { pct: 100, bytes: result.size || 0, total: result.size || 0 },
        })) || job;
      showResult(result);
      return;
    } catch (err) {
      running = false;
      if (pauseRequested && !cancelled) {
        await patchRecord(id, { state: 'duraklatildi', progress });
        showPaused();
        const go = await new Promise(resolve => (resumeSignal = resolve));
        resumeSignal = null;
        if (!go) return markCancelled();
        continue;
      }
      if (cancelled) return markCancelled();
      const text = err instanceof DownloadError ? err.message : `Beklenmeyen hata: ${err?.message || err}`;
      await patchRecord(id, { state: 'hata', error: text, progress });
      finish('hata', text);
      const again = await new Promise(resolve => (retrySignal = resolve));
      retrySignal = null;
      if (!again) return;
      $('#durum').hidden = true;
    }
  }
}

function runOnce(choice, started) {
  if (job.kind === 'ytdlp') return runYtdlp(choice.height);
  if (job.kind === 'file') return runFile(started);
  return runHls(choice, started);
}

/** Aynı anda en çok N indirme: doluysa sırada bekle. */
async function waitForSlot() {
  if ((await activeCount(id)) < (await maxParallel())) return;
  await patchRecord(id, { state: 'sirada' });
  $('#evre').textContent = 'Sırada';
  setStatusRow('Sırada — başka bir indirme bitince kendiliğinden başlayacak');
  setButtons('sirada');
  await new Promise(resolve => {
    let done = false;
    const check = async () => {
      if (done) return;
      if (cancelled || (await activeCount(id)) < (await maxParallel())) {
        done = true;
        chrome.storage.onChanged.removeListener(listener);
        resolve();
      }
    };
    const listener = changes => {
      if (Object.keys(changes).some(k => isRecordKey(k) || k === 'eszamanli')) check();
    };
    chrome.storage.onChanged.addListener(listener);
    waitForSlot.wake = check;
    check();
  });
  waitForSlot.wake = null;
}

function requestPause() {
  if (!running || pauseRequested) return;
  pauseRequested = true;
  setStatusRow('Duraklatılıyor…');
  $('#duraklat').disabled = true;
  if (job.kind === 'file' && job.downloadId != null) chrome.downloads.pause(job.downloadId).catch(() => ctrl.abort());
  else ctrl.abort();
}

function cancelDownload() {
  cancelled = true;
  if (resumeSignal) return resumeSignal(false);
  if (waitForSlot.wake) return waitForSlot.wake();
  ctrl.abort();
}

async function markCancelled() {
  running = false;
  // Yarım dosyaları sil (yardımcı: geçici klasör ya da yt-dlp parçaları; Chrome: indirme)
  if (job.kind === 'file' && job.downloadId != null) await chrome.downloads.cancel(job.downloadId).catch(() => {});
  else if (helper && !helper.error) await helper.request({ tur: 'iptal', id, taban: job.taban || undefined }).catch(() => {});
  else if (job.kind !== 'file') await chrome.runtime.sendNativeMessage(HOST, { tur: 'iptal', id, taban: job.taban }).catch(() => {});
  await patchRecord(id, { state: 'iptal', checkpoint: null, progress });
  finish('uyari', 'İndirme iptal edildi.');
}

async function runHls(choice, started) {
  blobMode = !helper;
  sink = helper ? helperSink(helper, id, name, { ses: job.audio || null }) : null;
  const resume = sink && job.checkpoint ? job.checkpoint : null;
  let lastCheckpointSave = 0;
  const onCheckpoint = c => {
    job.checkpoint = c;
    if (Date.now() - lastCheckpointSave > 1500) {
      lastCheckpointSave = Date.now();
      patchRecord(id, { checkpoint: c, progress });
    }
  };
  let result;
  try {
    result = await downloadHls({
      url: job.url,
      variantUrl: choice.variantUrl,
      signal: ctrl.signal,
      // Parçalar aynı anda bu kadar bağlantıyla alınır (ayar).
      concurrency: await connections(),
      sink,
      getText,
      resume,
      onCheckpoint,
      // Yalnızca ses: ses ayrı bir izse görüntü hiç indirilmez.
      audioOnly: !!(sink && job.audio),
      onPlaylist: allowHosts,
      onInfo: info => {
        const parts = [resume ? `Kaldığı yerden sürüyor · ${info.total} parça` : `Alınıyor · ${info.total} parça`];
        if (info.tracks.length > 1) parts.push('görüntü ve ses ayrı');
        if (info.encrypted) parts.push('şifre çözülüyor');
        setStatusRow(parts.join(' · '));
      },
      onProgress: p => showSegments(p, started, resume),
    });
  } catch (err) {
    if (sink && pauseRequested && !cancelled) {
      // Yardımcı dosyaları kapatır ama silmez; yazılan son nokta kayıtta.
      await sink.pause();
      await patchRecord(id, { checkpoint: job.checkpoint || null });
    } else if (resume && /Yarım kalan dosya/.test(err?.message || '')) {
      job = (await patchRecord(id, { checkpoint: null })) || { ...job, checkpoint: null };
      return runHls(choice, started);
    }
    throw err;
  }
  setButtons('bitiriliyor');
  if (sink) {
    setStatusRow(job.audio ? 'Ses ayrılıyor…' : 'MP4 hazırlanıyor (kalite değişmez)…');
    const done = await sink.finish();
    sink = null;
    return { ...result, size: done.boyut, path: done.yol, converted: done.donusturuldu, warning: done.uyari };
  }
  setStatusRow('Dosya kaydediliyor… Bu pencereyi kapatmayın.');
  const blobUrl = URL.createObjectURL(result.blob);
  try {
    const downloadId = await chrome.downloads.download({
      url: blobUrl,
      filename: buildFilename(name, result.ext),
      conflictAction: 'uniquify',
      saveAs: false,
    });
    await waitForDownload(downloadId);
    return { ...result, size: result.blob.size, downloadId };
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/** Aynı anda kaç bağlantı (ayar; varsayılan 8). */
async function connections() {
  const n = Number((await chrome.storage.local.get('baglanti')).baglanti);
  return n >= 1 && n <= 16 ? n : 8;
}

async function runFile(started) {
  // Yardımcı varsa IDM gibi çoklu bağlantı; sunucu buna izin vermezse Chrome'un indiricisi.
  if (helper && !helper.error && !job.chromeFallback && job.downloadId == null) {
    try {
      return await runFileFast(started);
    } catch (err) {
      if (!err?.early || pauseRequested || cancelled) throw err;
      job = (await patchRecord(id, { chromeFallback: true })) || { ...job, chromeFallback: true };
      setStatusRow('Sunucu çoklu bağlantıya izin vermedi; Chrome ile indiriliyor');
    }
  }
  const result = await runFileChrome(started);
  if (job.audio && helper && !helper.error && result.filename) {
    // Chrome'un indirdiği videodan yalnızca sesi ayır (video dosyası silinir).
    setStatusRow('Ses ayrılıyor…');
    const res = await helper.request({ tur: 'sese_cevir', yol: result.filename, ses: job.audio, ad: name });
    return { size: res.boyut, path: res.yol, converted: true, duration: job.duration };
  }
  return result;
}

async function runFileFast(started) {
  const baglanti = await connections();
  setStatusRow(`Hızlandırılmış indirme başlıyor (${baglanti} bağlantı)…`);
  const cerezler = await cookiesFor([job.url]);
  ctrl.signal.addEventListener(
    'abort',
    () => helper.request({ tur: pauseRequested && !cancelled ? 'duraklat' : 'iptal', id }).catch(() => {}),
    { once: true },
  );
  return new Promise((resolve, reject) => {
    helper.on(id, m => {
      if (m.tur === 'ilerleme') showFastProgress(m);
      else if (m.tur === 'bitti') resolve({ size: m.boyut, path: m.yol, converted: true, duration: job.duration });
      else if (m.tur === 'duraklatildi') reject(new DownloadError('Duraklatıldı.'));
      else if (m.tur === 'hata') {
        const err = new DownloadError(m.iptal ? 'İndirme iptal edildi.' : m.mesaj);
        err.early = !!m.erken;
        reject(err);
      }
    });
    helper
      .request({
        tur: 'hizli',
        id,
        url: job.url,
        ad: name,
        uzanti: job.ext || 'mp4',
        ses: job.audio || null,
        baglanti,
        basliklar: { ...headers(), 'User-Agent': navigator.userAgent },
        cerezler,
      })
      .catch(reject);
  });
}

function showFastProgress(m) {
  if (m.asama === 'ses') {
    setStatusRow('Ses ayrılıyor…');
    return;
  }
  const pct = m.toplam ? Math.min(100, Math.floor((m.indirilen / m.toplam) * 100)) : 0;
  setBar(pct);
  setStatusRow(m.baglanti > 1 ? `Alınıyor · ${m.baglanti} bağlantı` : 'Alınıyor · tek bağlantı');
  setText('indirilen', m.toplam ? `${formatBytes(m.indirilen)} / ${formatBytes(m.toplam)} (%${pct})` : formatBytes(m.indirilen));
  setText('hiz', m.hiz ? `${formatBytes(Math.round(m.hiz))}/sn` : '—');
  setText('kalan', m.kalan > 1 ? formatDuration(m.kalan) : '—');
  progress = { pct, bytes: m.indirilen, total: m.toplam || 0, speed: m.hiz || 0, eta: m.kalan || 0, baglanti: m.baglanti };
  saveProgress();
}

async function runFileChrome(started) {
  let downloadId = job.downloadId ?? null;
  const [existing] = downloadId != null ? await chrome.downloads.search({ id: downloadId }) : [];
  if (existing?.state === 'complete') {
    return { size: existing.fileSize || existing.bytesReceived, downloadId, filename: existing.filename };
  }
  if (existing?.state === 'in_progress' && existing.paused && existing.canResume) {
    await chrome.downloads.resume(downloadId);
    setStatusRow('Kaldığı yerden sürüyor (Chrome indiricisiyle)');
  } else if (existing?.state !== 'in_progress') {
    setStatusRow('Alınıyor (Chrome indiricisiyle)');
    const res = await chrome.runtime.sendMessage({ type: 'dosyaIndir', url: job.url, ext: job.ext, title: name, referer: job.referer });
    if (!res || res.error) throw new DownloadError(`İndirme başlatılamadı: ${res?.error || 'arka plan yanıt vermedi'}`);
    downloadId = res.downloadId;
  }
  job = (await patchRecord(id, { downloadId })) || { ...job, downloadId };
  ctrl.signal.addEventListener('abort', () => !pauseRequested && chrome.downloads.cancel(downloadId).catch(() => {}), { once: true });
  for (;;) {
    const [item] = await chrome.downloads.search({ id: downloadId });
    if (!item) throw new DownloadError('İndirme bulunamadı.');
    if (item.state === 'complete') return { size: item.fileSize || item.bytesReceived, downloadId, filename: item.filename };
    if (item.state === 'interrupted') {
      throw new DownloadError(item.error === 'USER_CANCELED' ? 'İndirme iptal edildi.' : `İndirme yarıda kaldı (${item.error}).`);
    }
    if (item.paused) {
      pauseRequested = true; // Chrome'un kendi indirme listesinden duraklatılmış da olabilir
      throw new DownloadError('Duraklatıldı.');
    }
    showBytes(item.bytesReceived || 0, item.totalBytes > 0 ? item.totalBytes : job.size, started);
    await new Promise(r => setTimeout(r, 400));
  }
}

async function runYtdlp(height) {
  if (!helper?.info?.ytdlp) throw new DownloadError(NO_HELPER);
  setStatusRow(job.taban ? 'Kaldığı yerden sürüyor (yt-dlp)…' : 'yt-dlp başlatılıyor…');
  const cerezler = await cookiesFor([job.url, job.referer]);
  const baglanti = await connections();
  ctrl.signal.addEventListener(
    'abort',
    () => helper.request({ tur: pauseRequested && !cancelled ? 'duraklat' : 'iptal', id }).catch(() => {}),
    { once: true },
  );
  return new Promise((resolve, reject) => {
    helper.on(id, m => {
      if (m.tur === 'ilerleme' && m.taban) {
        job.taban = m.taban;
        patchRecord(id, { taban: m.taban });
      } else if (m.tur === 'ilerleme') showYtdlpProgress(m);
      else if (m.tur === 'bitti') resolve({ duration: m.sure, size: m.boyut, path: m.yol, converted: true });
      else if (m.tur === 'duraklatildi') reject(new DownloadError('Duraklatıldı.'));
      else if (m.tur === 'hata') reject(new DownloadError(m.iptal ? 'İndirme iptal edildi.' : m.mesaj));
    });
    helper
      .request({
        tur: 'ytdlp',
        id,
        url: job.url,
        ad: name,
        baglanti,
        yukseklik: height,
        ses: job.audio || null,
        taban: job.taban || undefined,
        basliklar: headers(),
        cerezler,
      })
      .catch(reject);
  });
}

// --- Görünüm ---

function showProgressView() {
  $('#hazirlik').hidden = true;
  $('#ilerleme').hidden = false;
  $('#evre').textContent = 'İndiriliyor';
  $('#baslik').textContent = name || 'Video';
  $('#baslik').title = name;
  if (job?.progress?.pct) {
    progress = { ...progress, ...job.progress };
    setBar(job.progress.pct);
  }
  titleProgress(progress.pct || 0);
}

/** Durumlara göre görünen düğmeler. */
function setButtons(mode) {
  const show = { iptal: false, duraklat: false, kapat: false, yeniden: false, goster: false, ac: false };
  if (mode === 'calisiyor') Object.assign(show, { iptal: true, duraklat: true });
  else if (mode === 'sirada' || mode === 'bitiriliyor') show.iptal = mode === 'sirada';
  else if (mode === 'duraklatildi') Object.assign(show, { iptal: true, duraklat: true });
  else if (mode === 'hata') Object.assign(show, { kapat: true, yeniden: true });
  else if (mode === 'bitti') Object.assign(show, { kapat: true, goster: true, ac: true });
  else if (mode === 'durdu') show.kapat = true;
  for (const [btn, visible] of Object.entries(show)) document.getElementById(btn).hidden = !visible;
  const pause = $('#duraklat');
  pause.disabled = false;
  pause.textContent = mode === 'duraklatildi' ? 'Devam et' : 'Duraklat';
  pause.className = mode === 'duraklatildi' ? 'birincil' : 'ikincil';
}

function titleProgress(pct) {
  document.title = `%${pct} · ${name || 'Video'}`;
}

function setStatusRow(text) {
  setText('durum-yazi', text);
}

function setBar(pct) {
  $('#dolgu').style.width = `${pct}%`;
  titleProgress(pct);
}

function saveProgress() {
  if (Date.now() - lastProgressSave < 1500) return;
  lastProgressSave = Date.now();
  patchRecord(id, { progress });
}

function rates(bytes, started, doneRatio) {
  const secs = (performance.now() - started) / 1000;
  const speed = secs > 0.5 ? bytes / secs : 0;
  const remain = doneRatio > 0 && doneRatio < 1 && speed ? (secs / doneRatio) * (1 - doneRatio) : 0;
  setText('hiz', speed ? `${formatBytes(Math.round(speed))}/sn` : '—');
  setText('kalan', remain > 1 ? formatDuration(remain) : '—');
  return { speed, eta: remain };
}

function showSegments({ done, total, bytes }, started, resume) {
  const pct = Math.floor((done / total) * 100);
  setBar(pct);
  setText('indirilen', `${formatBytes(bytes)} · ${done}/${total} parça (%${pct})`);
  // Devam ederken hız yalnızca bu oturumda inenden hesaplanır.
  const already = resume ? Object.values(resume.bytes || {}).reduce((n, b) => n + (b || 0), 0) : 0;
  const { speed, eta } = rates(bytes - already, started, done / total);
  progress = { pct, bytes, total: job.size || 0, speed, eta, parca: `${done}/${total}` };
  saveProgress();
}

function showBytes(received, total, started) {
  const pct = total ? Math.min(100, Math.floor((received / total) * 100)) : 0;
  setBar(pct);
  setText('indirilen', total ? `${formatBytes(received)} / ${formatBytes(total)} (%${pct})` : formatBytes(received));
  const { speed, eta } = rates(received, started, total ? received / total : 0);
  progress = { pct, bytes: received, total: total || 0, speed, eta };
  saveProgress();
}

function showYtdlpProgress(m) {
  if (m.asama === 'birlestiriliyor') {
    setStatusRow(job.audio ? 'Ses hazırlanıyor…' : 'Görüntü ve ses birleştiriliyor (kalite değişmez)…');
    setText('kalan', '—');
    return;
  }
  const pct = m.toplam ? Math.min(100, Math.floor((m.indirilen / m.toplam) * 100)) : 0;
  setBar(pct);
  setStatusRow(`Alınıyor (${m.iz})`);
  setText('indirilen', m.toplam ? `${formatBytes(m.indirilen)} / ${formatBytes(m.toplam)} (%${pct})` : formatBytes(m.indirilen));
  setText('hiz', m.hiz ? `${formatBytes(Math.round(m.hiz))}/sn` : '—');
  setText('kalan', m.kalan ? formatDuration(m.kalan) : '—');
  progress = { pct, bytes: m.indirilen, total: m.toplam || 0, speed: m.hiz || 0, eta: m.kalan || 0, iz: m.iz };
  saveProgress();
}

function waitForDownload(downloadId) {
  return new Promise((resolve, reject) => {
    const check = item => {
      if (!item) return;
      if (item.state === 'complete') {
        cleanupListener();
        resolve();
      } else if (item.state === 'interrupted') {
        cleanupListener();
        reject(new DownloadError(`Dosya kaydedilemedi (${item.error || 'bilinmeyen neden'}).`));
      }
    };
    const listener = delta => {
      if (delta.id === downloadId && delta.state) chrome.downloads.search({ id: downloadId }).then(([item]) => check(item));
    };
    const cleanupListener = () => chrome.downloads.onChanged.removeListener(listener);
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id: downloadId }).then(([item]) => check(item));
  });
}

function showNote(type, text) {
  const el = $('#durum');
  el.hidden = false;
  el.className = `not not-${type}`;
  el.textContent = text;
}

function showPaused() {
  $('#evre').textContent = 'İndirme duraklatıldı';
  setStatusRow('Duraklatıldı');
  setText('hiz', '—');
  setText('kalan', '—');
  setButtons('duraklatildi');
  document.title = `Duraklatıldı — ${name || 'Video'}`;
  if (blobMode) showNote('bilgi', 'Yardımcı program kurulu olmadığı için devam edince indirme baştan başlar.');
  else showNote('bilgi', 'Pencereyi kapatsanız da sonra "Tüm indirmeler"den kaldığı yerden sürdürebilirsiniz.');
}

function finish(type, text) {
  setStatusRow(type === 'hata' ? 'Hata' : 'Durduruldu');
  $('#evre').textContent = type === 'hata' ? 'İndirme başarısız' : 'İndirme durduruldu';
  showNote(type, text);
  setButtons(type === 'hata' ? 'hata' : 'durdu');
  setText('hiz', '—');
  setText('kalan', '—');
  document.title = `${type === 'hata' ? 'Hata' : 'Durdu'} — ${name || 'Video Yakalama'}`;
}

async function focusSelf() {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    // öne getirilemedi
  }
}

/** İndirme penceresini (ya da sekmesini) kapatır. */
async function closeSelf() {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id != null) return void (await chrome.tabs.remove(tab.id));
  } catch {
    // sekme bilgisi alınamadı
  }
  window.close();
}

/** Yardımcıya bir dosya işlemi (goster: klasörde göster, ac: varsayılan oynatıcıyla aç) yaptırır. */
async function helperFileAction(tur, path) {
  try {
    if (helper && !helper.error) await helper.request({ tur, yol: path });
    else await chrome.runtime.sendNativeMessage(HOST, { tur, yol: path });
  } catch {
    // işlem yapılamadı
  }
}

function showResult(r) {
  setBar(100);
  $('#evre').textContent = 'İndirme tamamlandı';
  setStatusRow('Tamamlandı');
  setText('indirilen', [r.size ? formatBytes(r.size) : '', r.duration ? formatDuration(r.duration) : ''].filter(Boolean).join(' · ') || '—');
  setText('hiz', '—');
  setText('kalan', '—');
  showNote('basari', `Kaydedildi: ${r.path || 'İndirilenler\\VideoYakalama'}`);
  setButtons('bitti');
  $('#goster').onclick = () => (r.path ? helperFileAction('goster', r.path) : chrome.downloads.show(r.downloadId));
  $('#ac').onclick = () => (r.path ? helperFileAction('ac', r.path) : chrome.downloads.open(r.downloadId));
  $('#ac').focus();
  document.title = `Tamamlandı — ${name || 'Video'}`;

  const tip = $('#ipucu');
  tip.replaceChildren();
  const code = document.createElement('code');
  code.textContent = `ffmpeg -i "video.${r.ext}" -c copy -movflags +faststart "video.mp4"`;
  if (r.path && r.converted === false) {
    tip.className = 'not not-uyari';
    tip.append(`Dosya MP4'e çevrilemedi ve olduğu gibi kaydedildi. ${r.warning || ''}`);
  } else if (!r.path && r.discontinuities) {
    tip.className = 'not not-uyari';
    tip.append(
      `Bu akış ${r.discontinuities + 1} ayrı bölümden oluşuyor; bazı oynatıcılar videoyu erken bitmiş sanabilir. Düzeltmek için:`,
      code,
    );
  } else if (!r.path && r.ext === 'ts') {
    tip.className = 'not not-bilgi';
    tip.append('Video .ts olarak kaydedildi (ileri sarma yavaş olabilir). Yardımcı programla her video kendiliğinden MP4 olur.');
  }
}
