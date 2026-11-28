// Eklentinin yalıtılmış dünyasında çalışır: sayfa-dinleyici.js'in bulduklarını arka plana iletir.
// Sayfa bu mesajları taklit edebileceği için her alan burada süzülür.
(() => {
  const MAX_TEXT = 2 * 1024 * 1024;
  const isWeb = u => typeof u === 'string' && u.length <= 8192 && /^https?:\/\//i.test(u);
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

  window.addEventListener('message', e => {
    if (e.source !== window || !e.data || e.data.__videoYakalama !== 1) return;
    const d = e.data;
    let msg = null;
    const text = typeof d.text === 'string' && d.text.length <= MAX_TEXT ? d.text : null;
    if (d.type === 'liste' && (d.kind === 'hls' || d.kind === 'dash')) {
      // blob: adresli listeler yalnızca metniyle birlikte işe yarar.
      const blob = typeof d.url === 'string' && d.url.startsWith('blob:') && d.url.length < 300 && text;
      if (isWeb(d.url) || blob) msg = { type: 'akisBulundu', url: d.url, kind: d.kind, text };
    } else if (d.type === 'oynat' && (d.src === 'blob:' || isWeb(d.src))) {
      const s = d.source && typeof d.source === 'object' ? d.source : null;
      msg = {
        type: 'oynatiliyor',
        src: d.src,
        playlists: Array.isArray(d.playlists)
          ? d.playlists.filter(u => isWeb(u) || (typeof u === 'string' && u.startsWith('blob:') && u.length < 300)).slice(-30)
          : [],
        configured: Array.isArray(d.configured)
          ? d.configured.filter(c => c && isWeb(c.url)).slice(0, 10).map(c => ({ url: c.url, type: str(c.type, 60) }))
          : [],
        strong: !!d.strong,
        duration: Number(d.duration) || 0,
        area: Number(d.area) || 0,
        muted: !!d.muted,
        source: s
          ? {
              mse: Array.isArray(s.mse) ? s.mse.filter(t => typeof t === 'string').slice(0, 6) : undefined,
              blob: str(s.blob, 120) || undefined,
            }
          : null,
        net: Array.isArray(d.net)
          ? d.net.slice(-25).map(n => ({ u: str(n?.u, 200), t: str(n?.t, 60), n: Number(n?.n) || 0, b: str(n?.b, 12), y: str(n?.y, 6) }))
          : [],
      };
    }
    if (!msg) return;
    msg.frameUrl = location.href;
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {
      // eklenti yeniden yüklendiyse bu sayfadaki bağlantı kopmuştur
    }
  });
})();
