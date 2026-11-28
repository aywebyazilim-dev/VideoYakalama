// Oynatıcının üzerinde "İndir" düğmesi. Fare videonun üstüne gelince ya da video başlayınca
// sağ üst köşede birkaç saniye görünür. Sayfanın stillerinden etkilenmemesi için kapalı Shadow DOM içindedir.
(() => {
  if (window.__videoYakalamaDugme) return;
  window.__videoYakalamaDugme = true;

  const MIN_W = 220;
  const MIN_H = 124;
  const STOP = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'touchstart', 'touchend', 'contextmenu'];
  let enabled = true;
  let target = null;
  let hideTimer = 0;
  let resetTimer = 0;
  let frame = 0;
  let hovering = false;
  let busy = false;
  let lastMove = 0;

  try {
    chrome.storage.local.get('dugme').then(r => (enabled = r.dugme !== false), () => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.dugme) {
        enabled = changes.dugme.newValue !== false;
        if (!enabled) hide();
      }
    });
  } catch {
    // eklenti bağlamı yoksa varsayılan açık kalır
  }

  // --- Görünüm ---
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;display:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      button {
        all: initial;
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        max-width: 300px;
        padding: 8px 14px 8px 11px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.22);
        background: rgba(18, 16, 28, 0.82);
        color: #fff;
        font: 600 13px/1.3 'Segoe UI', system-ui, sans-serif;
        cursor: pointer;
        box-shadow: 0 2px 12px rgba(0, 0, 0, 0.4);
        transition: background-color 0.15s;
      }
      button:hover { background: #6d4aff; }
      button:focus-visible { outline: 2px solid #b8a7ff; outline-offset: 2px; }
      button.tamam { background: #1b7f4b; }
      button.hata { background: #a3261e; }
      button.bekle { cursor: progress; }
      svg { width: 16px; height: 16px; flex: none; }
    </style>
    <button type="button" title="Video Yakalama ile bu videoyu indir">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>
      </svg>
      <span>İndir</span>
    </button>`;
  const btn = root.querySelector('button');
  const label = root.querySelector('span');

  // Düğmeye yapılan tıklamalar oynatıcıya ulaşmasın (video durmasın, tam ekran açılmasın).
  for (const type of STOP) host.addEventListener(type, e => e.stopPropagation());
  host.addEventListener('pointerenter', () => {
    hovering = true;
    clearTimeout(hideTimer);
  });
  host.addEventListener('pointerleave', () => {
    hovering = false;
    scheduleHide(1500);
  });

  function setState(cls, text) {
    btn.className = cls;
    label.textContent = text;
    btn.title = cls === 'hata' ? text : 'Video Yakalama ile bu videoyu indir';
  }

  // --- Hangi video, nerede ---
  function usable(v) {
    if (!(v instanceof HTMLVideoElement) || !v.isConnected) return false;
    if (!v.currentSrc && !v.srcObject) return false;
    const r = v.getBoundingClientRect();
    return r.width >= MIN_W && r.height >= MIN_H && getComputedStyle(v).visibility !== 'hidden';
  }

  function videoAt(x, y) {
    for (const v of document.querySelectorAll('video')) {
      if (!usable(v)) continue;
      const r = v.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return v;
    }
    return null;
  }

  function place() {
    frame = 0;
    if (!usable(target)) return hide();
    const fs = document.fullscreenElement;
    // Tam ekranda yalnızca tam ekran öğesinin içi görünür; düğmeyi oraya taşı.
    const parent = fs && fs !== target && fs.contains(target) ? fs : document.documentElement;
    if (fs === target) return hide(); // videonun kendisi tam ekransa üstüne bir şey konamaz
    if (host.parentNode !== parent) parent.appendChild(host);
    const r = target.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) return hide();
    host.style.display = 'block';
    const w = host.offsetWidth || 96;
    host.style.top = `${Math.round(Math.max(r.top, 0) + 12)}px`;
    host.style.left = `${Math.round(Math.max(Math.min(r.right, innerWidth) - w - 12, r.left + 8))}px`;
    frame = requestAnimationFrame(place); // kaydırma ve boyut değişimini izle
  }

  function show(video, ms) {
    if (!enabled) return;
    if (target !== video && !busy) setState('', 'İndir');
    target = video;
    if (!frame) place();
    scheduleHide(ms);
  }

  function scheduleHide(ms) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!busy && !hovering) hide();
    }, ms);
  }

  function hide() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    host.style.display = 'none';
  }

  document.addEventListener(
    'pointermove',
    e => {
      if (!enabled || e.timeStamp - lastMove < 120) return;
      lastMove = e.timeStamp;
      const v = videoAt(e.clientX, e.clientY);
      if (v) show(v, 2500);
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    'playing',
    e => {
      if (usable(e.target)) show(e.target, 4000);
    },
    true,
  );

  // --- İndirme ---
  btn.addEventListener('click', async e => {
    e.preventDefault();
    if (busy || !target) return;
    busy = true;
    clearTimeout(resetTimer);
    setState('bekle', 'Hazırlanıyor…');
    let res = null;
    try {
      const src = target.currentSrc || '';
      res = await chrome.runtime.sendMessage({
        type: 'videoyuIndir',
        src: /^https?:/i.test(src) ? src : 'blob:',
        frameUrl: location.href,
      });
    } catch {
      res = { ok: false, mesaj: 'Eklenti yanıt vermedi; sayfayı yenileyin.' };
    }
    setState(res?.ok ? 'tamam' : 'hata', res?.mesaj || 'İndirme başlatılamadı.');
    busy = false;
    scheduleHide(res?.ok ? 3000 : 7000);
    resetTimer = setTimeout(() => setState('', 'İndir'), res?.ok ? 3200 : 7200);
  });
})();
