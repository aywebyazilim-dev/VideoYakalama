// İndirme kayıtları (indirme yöneticisinin listesi). Her indirme ayrı bir anahtarda tutulur;
// böylece aynı anda çalışan indirme pencereleri birbirinin yazdığını ezmez.
// Gizli moddan başlatılan indirmeler diske yazılmaz (yalnızca oturum belleğinde tutulur).

const PREFIX = 'indirme_';

export const STATES = {
  yeni: 'Hazırlanıyor',
  bekliyor: 'Daha sonra',
  sirada: 'Sırada',
  indiriliyor: 'İndiriliyor',
  duraklatildi: 'Duraklatıldı',
  tamamlandi: 'Tamamlandı',
  hata: 'Başarısız',
  iptal: 'İptal edildi',
};

const areas = () => [chrome.storage.local, chrome.storage.session];
const areaOf = rec => (rec?.incognito ? chrome.storage.session : chrome.storage.local);

export const isRecordKey = key => key.startsWith(PREFIX);

export async function createRecord(job, { incognito = false } = {}) {
  const now = Date.now();
  const rec = { ...job, id: crypto.randomUUID(), incognito, state: 'yeni', created: now, updated: now };
  await areaOf(rec).set({ [PREFIX + rec.id]: rec });
  return rec;
}

export async function getRecord(id) {
  const key = PREFIX + id;
  for (const area of areas()) {
    const rec = (await area.get(key))[key];
    if (rec) return rec;
  }
  return null;
}

export async function patchRecord(id, patch) {
  const rec = await getRecord(id);
  if (!rec) return null;
  const next = { ...rec, ...patch, updated: Date.now() };
  await areaOf(next).set({ [PREFIX + id]: next });
  return next;
}

export async function removeRecord(id) {
  for (const area of areas()) await area.remove(PREFIX + id);
}

/** En yeni en üstte. */
export async function allRecords() {
  const out = [];
  for (const area of areas()) {
    const all = await area.get(null);
    for (const [key, value] of Object.entries(all)) if (isRecordKey(key)) out.push(value);
  }
  return out.sort((a, b) => b.created - a.created);
}

/** Aynı anda en çok kaç indirme yapılacağı (ayar; varsayılan 3). */
export async function maxParallel() {
  const n = Number((await chrome.storage.local.get('eszamanli')).eszamanli);
  return n >= 1 && n <= 10 ? n : 3;
}

export async function activeCount(exceptId) {
  return (await allRecords()).filter(r => r.state === 'indiriliyor' && r.id !== exceptId).length;
}
