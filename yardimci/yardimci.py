"""Video Yakalama yardımcı programı.

Chrome eklentisiyle Native Messaging üzerinden konuşur (her mesaj: 4 baytlık uzunluk + UTF-8 JSON):
  - Eklentinin indirdiği akış parçalarını doğrudan diske yazar; tarayıcı belleği dolmaz.
  - ffmpeg ile kalitesine dokunmadan MP4'e aktarır (ileri sarma anında olur) ve
    ayrı gelen ses ile görüntüyü tek dosyada birleştirir.
  - DASH akışları ve YouTube gibi siteler için yt-dlp'yi çalıştırır.
"""

from __future__ import annotations

import base64
import collections
import ctypes
import glob
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid
from pathlib import Path

KOK = Path(__file__).resolve().parent
PAKETLER = KOK / 'paketler'
YENI_PAKETLER = KOK / 'paketler.yeni'  # arka planda kurulan güncel yt-dlp; açılışta yerine geçer
ESKI_PAKETLER = KOK / 'paketler.eski'
GUNCELLEME_KAYDI = KOK / 'guncelleme.json'


def bekleyen_guncellemeyi_uygula() -> None:
    """Arka planda indirilen yt-dlp sürümünü, hiçbir modül yüklenmeden önce yerine koy.
    Başka bir yardımcı süreci eski paketleri kullanıyorsa Windows yeniden adlandırmaya izin vermez;
    o zaman bir sonraki açılışa kalır."""
    if not (YENI_PAKETLER / '.tamam').exists():
        return
    try:
        shutil.rmtree(ESKI_PAKETLER, ignore_errors=True)
        if PAKETLER.exists():
            PAKETLER.rename(ESKI_PAKETLER)
        try:
            YENI_PAKETLER.rename(PAKETLER)
        except OSError:
            if ESKI_PAKETLER.exists() and not PAKETLER.exists():
                ESKI_PAKETLER.rename(PAKETLER)  # geri al
            raise
        shutil.rmtree(ESKI_PAKETLER, ignore_errors=True)
    except OSError:
        pass


bekleyen_guncellemeyi_uygula()
if PAKETLER.is_dir():
    sys.path.insert(0, str(PAKETLER))

SURUM = '0.2.0'
PENCERESIZ = getattr(subprocess, 'CREATE_NO_WINDOW', 0)

# Protokol stdout'tan akar; başka bir şeyin oraya yazıp onu bozmaması için print'leri stderr'e yönlendir.
_CIKIS = sys.stdout.buffer
sys.stdout = sys.stderr
_YAZ_KILIDI = threading.Lock()


def gunluk(metin: str) -> None:
    try:
        with open(KOK / 'gunluk.txt', 'a', encoding='utf-8') as f:
            f.write(time.strftime('%Y-%m-%d %H:%M:%S ') + metin.rstrip() + '\n')
    except OSError:
        pass


# --- Mesajlaşma ---

def gonder(mesaj: dict) -> None:
    veri = json.dumps(mesaj, ensure_ascii=False).encode('utf-8')
    with _YAZ_KILIDI:
        try:
            _CIKIS.write(struct.pack('<I', len(veri)))
            _CIKIS.write(veri)
            _CIKIS.flush()
        except OSError:
            pass  # eklenti sayfası kapanmış; iş yine de tamamlanır


def oku() -> dict | None:
    bas = sys.stdin.buffer.read(4)
    if len(bas) < 4:
        return None
    (uzunluk,) = struct.unpack('<I', bas)
    veri = sys.stdin.buffer.read(uzunluk)
    if len(veri) < uzunluk:
        return None
    return json.loads(veri.decode('utf-8'))


# --- Ayarlar ve klasörler ---

def ayarlari_oku() -> dict:
    try:
        return json.loads((KOK / 'ayarlar.json').read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return {}


AYAR = ayarlari_oku()


def ffmpeg_bul() -> str | None:
    aday = AYAR.get('ffmpeg')
    if aday and Path(aday).is_file():
        return aday
    return shutil.which('ffmpeg')


FFMPEG = ffmpeg_bul()


def deno_bul() -> str | None:
    """YouTube için yt-dlp'nin ihtiyaç duyduğu JavaScript çalıştırıcısı."""
    aday = AYAR.get('deno')
    if aday and Path(aday).is_file():
        return aday
    return shutil.which('deno')


DENO = deno_bul()
_RENK_KODU = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')


def temiz_hata(metin) -> str:
    return re.sub(r'^ERROR:\s*', '', _RENK_KODU.sub('', str(metin))).strip()


def indirilenler() -> Path:
    """Windows'un 'İndirilenler' klasörü (kullanıcı taşımış olsa bile)."""
    try:
        class GUID(ctypes.Structure):
            _fields_ = [
                ('Data1', ctypes.c_uint32),
                ('Data2', ctypes.c_uint16),
                ('Data3', ctypes.c_uint16),
                ('Data4', ctypes.c_ubyte * 8),
            ]

        kimlik = GUID.from_buffer_copy(uuid.UUID('{374DE290-123F-4565-9164-39C4925E467B}').bytes_le)
        yol = ctypes.c_wchar_p()
        if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(kimlik), 0, None, ctypes.byref(yol)) == 0:
            sonuc = Path(yol.value)
            ctypes.windll.ole32.CoTaskMemFree(yol)
            return sonuc
    except Exception:  # Windows dışı ya da API yok
        pass
    return Path.home() / 'Downloads'


def cikti_klasoru() -> Path:
    ozel = os.environ.get('VIDEOYAKALAMA_KLASOR')
    klasor = Path(ozel) if ozel else indirilenler() / 'VideoYakalama'
    klasor.mkdir(parents=True, exist_ok=True)
    return klasor


_YASAK = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')


def guvenli_ad(ad: str | None) -> str:
    ad = re.sub(r'\s+', ' ', _YASAK.sub(' ', str(ad or ''))).strip()[:120].strip(' .')
    if not ad or re.fullmatch(r'(?i)con|prn|aux|nul|com\d|lpt\d', ad):
        ad = 'video'
    return ad


def benzersiz(klasor: Path, ad: str, uzanti: str) -> Path:
    yol = klasor / f'{ad}.{uzanti}'
    sira = 1
    while yol.exists():
        yol = klasor / f'{ad} ({sira}).{uzanti}'
        sira += 1
    return yol


def ytdlp_surumu(klasor: Path = PAKETLER) -> str | None:
    """Kurulu yt-dlp sürümü; paketi yüklemeden (dosyaları kilitlemeden) okunur."""
    try:
        metin = (klasor / 'yt_dlp' / 'version.py').read_text(encoding='utf-8')
        m = re.search(r"^__version__\s*=\s*['\"]([^'\"]+)", metin, re.M)
        return m.group(1) if m else None
    except OSError:
        return None


def surum_demeti(s: str | None) -> tuple:
    return tuple(int(x) for x in re.findall(r'\d+', s or ''))


def guncelleme_kaydi() -> dict:
    try:
        return json.loads(GUNCELLEME_KAYDI.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def guncelle(zorla: bool = False) -> dict:
    """yt-dlp'nin yeni sürümü var mı bak (günde en çok bir kez); varsa ayrı klasöre kur.
    Kurulum ayrı ve bağımsız bir süreçte sürer; yeni sürüm bir sonraki açılışta devreye girer."""
    mevcut = ytdlp_surumu()
    bekleyen = ytdlp_surumu(YENI_PAKETLER) if (YENI_PAKETLER / '.tamam').exists() else None
    kayit = guncelleme_kaydi()
    if not zorla and time.time() - kayit.get('son_kontrol', 0) < 24 * 3600:
        return {'durum': 'beklemede' if bekleyen else 'guncel', 'surum': mevcut, 'yeni': bekleyen or kayit.get('son_surum')}
    import urllib.request

    istek = urllib.request.Request('https://pypi.org/pypi/yt-dlp/json', headers={'User-Agent': 'VideoYakalama-yardimci'})
    with urllib.request.urlopen(istek, timeout=15) as yanit:
        son = json.loads(yanit.read().decode('utf-8'))['info']['version']
    GUNCELLEME_KAYDI.write_text(json.dumps({'son_kontrol': time.time(), 'son_surum': son}), encoding='utf-8')
    if surum_demeti(son) <= surum_demeti(bekleyen or mevcut):
        return {'durum': 'beklemede' if bekleyen else 'guncel', 'surum': mevcut, 'yeni': bekleyen}
    # Ayrı süreç: önce geçici klasöre kur, başarılıysa 'paketler.yeni' olarak hazırla.
    kod = (
        'import subprocess, sys, shutil, pathlib\n'
        f'kok = pathlib.Path({str(KOK)!r})\n'
        "gecici = kok / 'paketler.indiriliyor'\n"
        'shutil.rmtree(gecici, ignore_errors=True)\n'
        "r = subprocess.run([sys.executable, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check',\n"
        "    '--no-warn-script-location', '--target', str(gecici), 'yt-dlp[default]==' + sys.argv[1]])\n"
        'if r.returncode == 0:\n'
        "    (gecici / '.tamam').write_text(sys.argv[1])\n"
        "    shutil.rmtree(kok / 'paketler.yeni', ignore_errors=True)\n"
        "    gecici.rename(kok / 'paketler.yeni')\n"
        'else:\n'
        '    shutil.rmtree(gecici, ignore_errors=True)\n'
    )
    bayraklar = PENCERESIZ | getattr(subprocess, 'DETACHED_PROCESS', 0) | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
    subprocess.Popen(
        [sys.executable, '-c', kod, son],
        creationflags=bayraklar,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        close_fds=True,
    )
    gunluk(f'yt-dlp güncellemesi indiriliyor: {mevcut} → {son}')
    return {'durum': 'indiriliyor', 'surum': mevcut, 'yeni': son}


# --- Eklentinin indirdiği akışları diske yazma ve birleştirme ---

def gecici_dizin(kimlik: str) -> Path:
    """Her indirmenin yarım dosyaları sabit bir klasörde durur; böylece duraklatılıp sonra sürdürülebilir."""
    return Path(tempfile.gettempdir()) / ('videoyakalama-' + (re.sub(r'[^A-Za-z0-9-]', '', kimlik)[:64] or 'is'))


def eski_yarimlari_temizle(gun: int = 7) -> None:
    """Uzun süredir sürdürülmeyen yarım indirmeleri sil."""
    sinir = time.time() - gun * 86400
    for dizin in Path(tempfile.gettempdir()).glob('videoyakalama-*'):
        try:
            if dizin.is_dir() and dizin.stat().st_mtime < sinir:
                shutil.rmtree(dizin, ignore_errors=True)
        except OSError:
            pass


class AkisIsi:
    """Bir indirme: her iz (görüntü, ses) geçici bir dosyaya yazılır."""

    def __init__(self, kimlik: str, ad: str | None, izler: list[dict], devam: bool = False, ses: str | None = None):
        self.kimlik = kimlik
        self.ad = guvenli_ad(ad)
        self.ses = ses_bicimi(ses)  # 'm4a' / 'mp3': bitince yalnızca ses kaydedilir
        self.dizin = gecici_dizin(kimlik)
        if not devam:
            shutil.rmtree(self.dizin, ignore_errors=True)
        self.dizin.mkdir(parents=True, exist_ok=True)
        self.izler: list[tuple[str, Path]] = []
        self.dosyalar = {}
        try:
            for iz in izler or [{'ad': 'video', 'uzanti': 'ts'}]:
                isim = re.sub(r'[^a-z0-9]', '', str(iz.get('ad', 'video')).lower()) or 'video'
                uzanti = re.sub(r'[^a-z0-9]', '', str(iz.get('uzanti', 'ts')).lower()) or 'ts'
                yol = self.dizin / f'{isim}.{uzanti}'
                self.izler.append((isim, yol))
                if devam:
                    if not yol.exists():
                        raise RuntimeError('Yarım kalan dosya bulunamadı; indirme baştan başlayacak.')
                    f = open(yol, 'r+b')
                    # Eklentinin onayladığı son noktadan sonrasını at (yarım yazılmış parça kalmasın).
                    f.truncate(max(0, int(iz.get('bayt') or 0)))
                    f.seek(0, os.SEEK_END)
                else:
                    f = open(yol, 'wb')
                self.dosyalar[isim] = f
        except Exception:
            self.kapat()
            raise
        os.utime(self.dizin)

    def yaz(self, iz: str, veri: bytes) -> None:
        self.dosyalar[iz].write(veri)

    def kapat(self) -> None:
        for f in self.dosyalar.values():
            f.close()

    def temizle(self) -> None:
        self.kapat()
        shutil.rmtree(self.dizin, ignore_errors=True)


def ffmpeg_ile_yaz(girdiler: list[Path], hedef: Path) -> tuple[bool, str]:
    """Yeniden kodlamadan (-c copy) hedef kaba aktarır. Kalite değişmez."""
    komut = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-nostdin', '-y']
    for g in girdiler:
        komut += ['-i', str(g)]
    if len(girdiler) == 1:
        komut += ['-map', '0:v?', '-map', '0:a?']
    else:
        komut += ['-map', '0:v?', '-map', '1:a?']
    komut += ['-c', 'copy']
    if hedef.suffix == '.mp4':
        # Dizin (moov) dosyanın başına yazılır: ileri sarma anında olur.
        komut += ['-movflags', '+faststart']
    komut.append(str(hedef))
    sonuc = subprocess.run(komut, capture_output=True, creationflags=PENCERESIZ)
    hata = sonuc.stderr.decode('utf-8', 'replace').strip()[-600:]
    return sonuc.returncode == 0 and hedef.exists() and hedef.stat().st_size > 0, hata


def ses_bicimi(deger) -> str | None:
    return deger if deger in ('m4a', 'mp3') else None


def sese_cevir(kaynak: Path, ses: str, ad: str | None = None, sil: bool = True) -> Path:
    """Videodan yalnızca sesi çıkarır. M4A: ses AAC ise yeniden kodlanmadan (kayıpsız) kopyalanır;
    değilse 256 kbps AAC'ye çevrilir. MP3: 320 kbps."""
    if not FFMPEG:
        raise RuntimeError('ffmpeg bulunamadı; ses ayrılamadı.')
    hedef = benzersiz(cikti_klasoru(), guvenli_ad(ad or kaynak.stem), ses)
    secenekler = [['-c:a', 'libmp3lame', '-b:a', '320k']] if ses == 'mp3' else [['-c:a', 'copy'], ['-c:a', 'aac', '-b:a', '256k']]
    hata = ''
    for kodlama in secenekler:
        komut = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', str(kaynak),
                 '-map', '0:a:0', '-vn', '-sn', '-dn', *kodlama, '-metadata', f'title={hedef.stem}']
        if ses == 'm4a':
            komut += ['-movflags', '+faststart']
        komut.append(str(hedef))
        sonuc = subprocess.run(komut, capture_output=True, creationflags=PENCERESIZ)
        if sonuc.returncode == 0 and hedef.exists() and hedef.stat().st_size > 0:
            if sil:
                kaynak.unlink(missing_ok=True)
            return hedef
        hata = sonuc.stderr.decode('utf-8', 'replace').strip()[-300:]
        hedef.unlink(missing_ok=True)
    raise RuntimeError('Ses ayrılamadı: ' + (hata or 'bilinmeyen hata'))


def birlestir(is_: AkisIsi) -> None:
    try:
        is_.kapat()
        girdiler = [yol for _, yol in is_.izler if yol.exists() and yol.stat().st_size > 0]
        if not girdiler:
            raise RuntimeError('Hiç veri gelmedi.')
        if is_.ses:
            # Yalnızca ses: ayrı ses izi varsa ondan, yoksa videodan çıkar.
            izler = dict((isim, yol) for isim, yol in is_.izler)
            kaynak = izler.get('ses') if izler.get('ses') in girdiler else girdiler[0]
            hedef = sese_cevir(kaynak, is_.ses, is_.ad, sil=False)
            gonder({'tur': 'bitti', 'id': is_.kimlik, 'yol': str(hedef), 'boyut': hedef.stat().st_size, 'donusturuldu': True})
            return
        klasor = cikti_klasoru()
        hedef = None
        uyari = ''
        if FFMPEG:
            for uzanti in ('mp4', 'mkv'):
                aday = benzersiz(klasor, is_.ad, uzanti)
                tamam, uyari = ffmpeg_ile_yaz(girdiler, aday)
                if tamam:
                    hedef = aday
                    break
                aday.unlink(missing_ok=True)
                gunluk(f'ffmpeg {uzanti} basarisiz: {uyari}')
        else:
            uyari = 'ffmpeg bulunamadı; dosya dönüştürülmeden kaydedildi.'
        donusturuldu = hedef is not None
        if hedef is None:
            # Dönüştürülemediyse ham izleri olduğu gibi taşı; hiçbir veri kaybolmasın.
            for i, yol in enumerate(girdiler):
                ek = '' if len(girdiler) == 1 else f' - {is_.izler[i][0]}'
                tasinan = benzersiz(klasor, is_.ad + ek, yol.suffix.lstrip('.'))
                shutil.move(str(yol), tasinan)
                hedef = hedef or tasinan
        gonder({
            'tur': 'bitti',
            'id': is_.kimlik,
            'yol': str(hedef),
            'boyut': hedef.stat().st_size,
            'donusturuldu': donusturuldu,
            'uyari': '' if donusturuldu else uyari,
        })
    except Exception as e:
        gunluk('birlestir: ' + traceback.format_exc())
        gonder({'tur': 'hata', 'id': is_.kimlik, 'mesaj': f'Dosya hazırlanamadı: {e}'})
    finally:
        shutil.rmtree(is_.dizin, ignore_errors=True)


# --- yt-dlp ---

def cerez_dosyasi_yaz(cerezler: list[dict] | None) -> str | None:
    if not cerezler:
        return None
    satirlar = ['# Netscape HTTP Cookie File']
    for c in cerezler:
        alan = str(c.get('domain') or '')
        if not alan:
            continue
        alt_alanlar = not c.get('hostOnly')
        if alt_alanlar and not alan.startswith('.'):
            alan = '.' + alan
        satirlar.append('\t'.join([
            ('#HttpOnly_' if c.get('httpOnly') else '') + alan,
            'TRUE' if alt_alanlar else 'FALSE',
            str(c.get('path') or '/'),
            'TRUE' if c.get('secure') else 'FALSE',
            str(int(c.get('expirationDate') or 0)),
            str(c.get('name') or ''),
            str(c.get('value') or ''),
        ]))
    fd, yol = tempfile.mkstemp(prefix='videoyakalama-cerez-', suffix='.txt')
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write('\n'.join(satirlar) + '\n')
    return yol


class _YtdlpGunlugu:
    def __init__(self):
        self.son_hata = ''

    def debug(self, metin):
        pass

    def info(self, metin):
        pass

    def warning(self, metin):
        gunluk('yt-dlp uyari: ' + str(metin))

    def error(self, metin):
        self.son_hata = temiz_hata(metin)
        gunluk('yt-dlp hata: ' + self.son_hata)


def ytdlp_ortak(m: dict, gunlukcu: _YtdlpGunlugu) -> dict:
    """Bilgi alma ve indirme için ortak yt-dlp seçenekleri."""
    secenekler = {
        'http_headers': {k: v for k, v in (m.get('basliklar') or {}).items() if isinstance(v, str) and v},
        # Çözünürlük ve kare hızı her zaman en yüksek; aynı çözünürlükte her oynatıcının açtığı
        # biçimler (H.264/VP9 görüntü, AAC ses) AV1/Opus'a tercih edilir.
        'format_sort': ['res', 'fps', 'vcodec:h264', 'acodec:aac'],
        'logger': gunlukcu,
        'quiet': True,
        'noprogress': True,
        'no_warnings': True,
        'color': {'stdout': 'never', 'stderr': 'never'},
        'noplaylist': True,
    }
    if DENO:
        # YouTube video adreslerini çözmek için gerekli (yt-dlp 2025.11 ve sonrası).
        secenekler['js_runtimes'] = {'deno': {'path': DENO}}
    return secenekler


def kaliteler(bilgi: dict) -> list[dict]:
    """Her çözünürlük için (görüntü + en iyi ses) yaklaşık boyut. yt-dlp biçimleri kötüden iyiye sıralar."""
    sure = bilgi.get('duration') or 0

    def boyut(f):
        if not f:
            return 0
        return f.get('filesize') or f.get('filesize_approx') or int((f.get('tbr') or 0) * 125 * sure)

    bicimler = bilgi.get('formats') or [bilgi]
    sesler = [f for f in bicimler if f.get('vcodec') == 'none' and f.get('acodec') not in (None, 'none')]
    en_iyi_ses = sesler[-1] if sesler else None
    sonuc: dict[int, dict] = {}
    for f in bicimler:
        if f.get('vcodec') in (None, 'none') or not f.get('height'):
            continue
        ses_ayri = f.get('acodec') in (None, 'none')
        sonuc[f['height']] = {
            'yukseklik': f['height'],
            'fps': f.get('fps') or 0,
            'boyut': boyut(f) + (boyut(en_iyi_ses) if ses_ayri else 0),
        }
    return sorted(sonuc.values(), key=lambda k: -k['yukseklik'])


def en_iyi_ses(bilgi: dict) -> dict | None:
    """Yalnızca ses indirmede kullanılacak ses akışı (AAC/M4A öncelikli) ve yaklaşık boyutu."""
    sure = bilgi.get('duration') or 0
    sesler = [f for f in (bilgi.get('formats') or []) if f.get('vcodec') == 'none' and f.get('acodec') not in (None, 'none')]
    if not sesler:
        return None
    m4a = [f for f in sesler if f.get('ext') == 'm4a']
    f = (m4a or sesler)[-1]
    boyut = f.get('filesize') or f.get('filesize_approx') or int((f.get('abr') or f.get('tbr') or 0) * 125 * sure)
    return {'boyut': boyut, 'kodek': (f.get('acodec') or '').split('.')[0], 'kbps': round(f.get('abr') or f.get('tbr') or 0)}


class BilgiIsi(threading.Thread):
    """İndirmeden önce başlık, süre ve kalite/boyut seçeneklerini getirir."""

    def __init__(self, mesaj: dict):
        super().__init__(daemon=True)
        self.mesaj = mesaj
        self.kimlik = str(mesaj.get('id'))

    def run(self) -> None:
        cerez = None
        try:
            try:
                import yt_dlp
            except ImportError:
                raise RuntimeError('yt-dlp kurulu değil. yardimci klasöründeki kur.bat dosyasını çalıştırın.')
            cerez = cerez_dosyasi_yaz(self.mesaj.get('cerezler'))

            def al(cerezli: bool):
                secenekler = {**ytdlp_ortak(self.mesaj, _YtdlpGunlugu()), 'skip_download': True, 'cookiefile': cerez if cerezli else None}
                with yt_dlp.YoutubeDL(secenekler) as ydl:
                    return ydl.extract_info(self.mesaj['url'], download=False)

            try:
                bilgi = al(bool(cerez))
            except Exception:
                if not cerez:
                    raise
                bilgi = al(False)
            if not bilgi:
                raise RuntimeError('Video bilgisi alınamadı.')
            gonder({
                'tur': 'bilgi',
                'id': self.kimlik,
                'baslik': bilgi.get('title') or '',
                'sure': bilgi.get('duration') or 0,
                'kaliteler': kaliteler(bilgi),
                'ses': en_iyi_ses(bilgi),
                'kucukresim': bilgi.get('thumbnail') or '',
            })
        except Exception as e:
            gunluk('bilgi: ' + temiz_hata(e))
            gonder({'tur': 'hata', 'id': self.kimlik, 'mesaj': temiz_hata(e) or 'Video bilgisi alınamadı.'})
        finally:
            if cerez:
                Path(cerez).unlink(missing_ok=True)


def yarimlari_sil(taban: Path) -> None:
    """İptal edilen yt-dlp indirmesinin yarım parçalarını siler (bitmiş dosyalara dokunmaz)."""
    for p in taban.parent.glob(glob.escape(taban.name) + '.*'):
        ad = p.name
        if '.part' in ad or ad.endswith('.ytdl') or '.temp.' in ad or re.search(r'\.f[\w-]+\.\w+$', ad[len(taban.name):]):
            try:
                p.unlink()
            except OSError:
                pass


class YtdlpIsi(threading.Thread):
    def __init__(self, mesaj: dict):
        super().__init__(daemon=True)
        self.mesaj = mesaj
        self.kimlik = str(mesaj.get('id'))
        self.iptal = threading.Event()
        self.duraklat = False  # True: iptal değil duraklatma; yarım dosyalar devam için kalır
        self.taban: Path | None = None

    def run(self) -> None:
        cerez = None
        try:
            try:
                import yt_dlp
            except ImportError:
                raise RuntimeError('yt-dlp kurulu değil. yardimci klasöründeki kur.bat dosyasını çalıştırın.')
            m = self.mesaj
            klasor = cikti_klasoru()
            # Devam ederken aynı dosya adı kullanılır; yt-dlp yarım (.part) dosyaları kaldığı yerden sürdürür.
            onceki = Path(str(m.get('taban') or ''))
            if m.get('taban') and onceki.parent.resolve() == klasor.resolve():
                self.taban = onceki
            else:
                self.taban = benzersiz(klasor, guvenli_ad(m.get('ad') or 'video'), 'mp4').with_suffix('')
            sablon = str(self.taban) + '.%(ext)s'
            gonder({'tur': 'ilerleme', 'id': self.kimlik, 'taban': str(self.taban)})
            cerez = cerez_dosyasi_yaz(m.get('cerezler'))
            son = [0.0]

            def ilerleme(d):
                if self.iptal.is_set():
                    raise yt_dlp.utils.DownloadCancelled('İndirme iptal edildi.')
                if d.get('status') != 'downloading' or time.time() - son[0] < 0.5:
                    return
                son[0] = time.time()
                bilgi = d.get('info_dict') or {}
                gonder({
                    'tur': 'ilerleme',
                    'id': self.kimlik,
                    'iz': 'ses' if bilgi.get('vcodec') == 'none' else 'görüntü',
                    'indirilen': d.get('downloaded_bytes') or 0,
                    'toplam': d.get('total_bytes') or d.get('total_bytes_estimate') or 0,
                    'hiz': d.get('speed') or 0,
                    'kalan': d.get('eta') or 0,
                })

            def islem(d):
                if d.get('status') == 'started':
                    gonder({'tur': 'ilerleme', 'id': self.kimlik, 'asama': 'birlestiriliyor'})

            gunlukcu = _YtdlpGunlugu()
            yukseklik = m.get('yukseklik')
            secenekler = {
                **ytdlp_ortak(m, gunlukcu),
                'outtmpl': sablon,
                # En yüksek görüntü + en yüksek ses (ya da kullanıcının seçtiği çözünürlüğe kadar);
                # kalite düşürülmez, yalnızca kaplar birleştirilir.
                'format': (
                    f'bv*[height<={int(yukseklik)}]+ba/b[height<={int(yukseklik)}]/bv*+ba/b'
                    if isinstance(yukseklik, (int, float)) and yukseklik > 0
                    else 'bv*+ba/b'
                ),
                'merge_output_format': 'mp4',
                'ffmpeg_location': FFMPEG,
                'progress_hooks': [ilerleme],
                'postprocessor_hooks': [islem],
                'windowsfilenames': True,
                'concurrent_fragment_downloads': max(1, min(int(m.get('baglanti') or 4), 16)),
                'retries': 5,
                'fragment_retries': 10,
            }
            ses = ses_bicimi(m.get('ses'))
            if ses:
                # Yalnızca ses akışı indirilir (görüntü hiç inmez). M4A: AAC ise kayıpsız kopya; MP3: 320 kbps.
                secenekler['format'] = 'ba[ext=m4a]/ba/b' if ses == 'm4a' else 'ba/b'
                secenekler.pop('merge_output_format', None)
                secenekler['postprocessors'] = [
                    {'key': 'FFmpegExtractAudio', 'preferredcodec': ses, 'preferredquality': '320' if ses == 'mp3' else '0'}
                ]

            def indir(cerezli: bool):
                with yt_dlp.YoutubeDL({**secenekler, 'cookiefile': cerez if cerezli else None}) as ydl:
                    bilgi = ydl.extract_info(m['url'], download=True)
                    if not bilgi:
                        raise RuntimeError(gunlukcu.son_hata or 'Video bilgisi alınamadı.')
                    indirilen = (bilgi.get('requested_downloads') or [{}])[0]
                    return bilgi, Path(indirilen.get('filepath') or ydl.prepare_filename(bilgi))

            try:
                bilgi, yol = indir(cerezli=bool(cerez))
            except yt_dlp.utils.DownloadCancelled:
                raise
            except Exception as ilk_hata:
                # Oturum çerezleriyle bazı siteler (YouTube) farklı biçimler sunar; olmazsa çerezsiz bir kez dene.
                if not cerez or self.iptal.is_set():
                    raise
                gunluk('ytdlp: çerezle olmadı, çerezsiz deneniyor: ' + temiz_hata(ilk_hata))
                bilgi, yol = indir(cerezli=False)
            if ses and self.taban and Path(f'{self.taban}.{ses}').exists():
                yol = Path(f'{self.taban}.{ses}')  # ses çıkarıldıktan sonraki asıl dosya
            gonder({
                'tur': 'bitti',
                'id': self.kimlik,
                'yol': str(yol),
                'boyut': yol.stat().st_size if yol.exists() else 0,
                'sure': bilgi.get('duration') or 0,
                'baslik': bilgi.get('title') or '',
                'donusturuldu': True,
            })
        except Exception as e:
            iptal = self.iptal.is_set() or type(e).__name__ == 'DownloadCancelled'
            if iptal and self.duraklat:
                gonder({'tur': 'duraklatildi', 'id': self.kimlik, 'taban': str(self.taban or '')})
                return
            if iptal and self.taban:
                yarimlari_sil(self.taban)
            if not iptal:
                gunluk('ytdlp: ' + traceback.format_exc())
            mesaj = 'İndirme iptal edildi.' if iptal else temiz_hata(e) or 'yt-dlp hatası'
            if not iptal and 'JavaScript runtime' in mesaj:
                mesaj += ' (Deno kurulu değil: winget install DenoLand.Deno, sonra kur.bat)'
            gonder({'tur': 'hata', 'id': self.kimlik, 'mesaj': mesaj, 'iptal': iptal})
        finally:
            if cerez:
                Path(cerez).unlink(missing_ok=True)


# --- Çoklu bağlantıyla hızlandırılmış dosya indirme (IDM gibi) ---

def benzersiz_hedef(klasor: Path, ad: str, uzanti: str) -> Path:
    """Ne kendisi ne de yarım (.part) hâli var olan bir dosya adı."""
    sira = 0
    while True:
        yol = klasor / (f'{ad}.{uzanti}' if sira == 0 else f'{ad} ({sira}).{uzanti}')
        if not yol.exists() and not Path(str(yol) + '.part').exists():
            return yol
        sira += 1


def seyrek_yap(dosya) -> None:
    """Dosyayı NTFS'te seyrek (sparse) yap: uzak konumlara yazarken Windows aradaki boşluğu sıfırla doldurmaz."""
    try:
        import msvcrt

        donen = ctypes.c_ulong(0)
        ctypes.windll.kernel32.DeviceIoControl(
            ctypes.c_void_p(msvcrt.get_osfhandle(dosya.fileno())), 0x000900C4, None, 0, None, 0, ctypes.byref(donen), None
        )
    except Exception:
        pass


def hizli_temizle(kimlik: str) -> None:
    """Duraklatılmış bir hızlı indirmenin yarım dosyasını ve durum kaydını siler."""
    try:
        durum = json.loads((gecici_dizin(kimlik) / 'hizli.json').read_text(encoding='utf-8'))
        Path(durum['parca']).unlink(missing_ok=True)
    except (OSError, ValueError, KeyError):
        pass


class _Durdu(Exception):
    pass


class HizliIndirme(threading.Thread):
    """Dosya 8 MB'lık parçalara bölünür; N bağlantı sırayla parça alıp dosyadaki yerine yazar.
    Hızlı bağlantılar daha çok parça alır (dinamik paylaşım). Duraklatılınca biten parçalar
    kaydedilir; devam edilince yalnızca kalanlar indirilir."""

    PARCA = 8 * 1024 * 1024

    def __init__(self, mesaj: dict):
        super().__init__(daemon=True)
        self.m = mesaj
        self.kimlik = str(mesaj.get('id'))
        self.dur = threading.Event()
        self.bitti = threading.Event()
        self.neden = ''  # 'duraklat' ya da 'iptal'
        self.kilit = threading.Lock()
        self.alinan = 0  # bu oturumda alınan bayt
        self.onceki = 0  # önceki oturumlarda tamamlanmış bayt
        self.aktif = 0  # çalışan bağlantı sayısı
        self.hata: Exception | None = None
        self.durum: dict | None = None
        self.durum_yolu = gecici_dizin(self.kimlik) / 'hizli.json'

    def durdur(self, neden: str) -> None:
        self.neden = neden
        self.dur.set()

    def basliklar(self) -> dict:
        izinli = ('referer', 'user-agent', 'origin', 'accept-language')
        b = {k: v for k, v in (self.m.get('basliklar') or {}).items() if isinstance(v, str) and v and k.lower() in izinli}
        cerez = '; '.join(f"{c.get('name')}={c.get('value')}" for c in (self.m.get('cerezler') or []) if c.get('name'))
        if cerez:
            b['Cookie'] = cerez
        b['Accept'] = '*/*'
        b['Accept-Encoding'] = 'identity'  # bayt konumları sıkıştırmayla kaymasın
        return b

    def parca_boyu(self, i: int) -> int:
        return min(self.PARCA, self.durum['toplam'] - i * self.PARCA)

    def kaydet(self) -> None:
        if not self.durum:
            return
        with self.kilit:
            veri = {**self.durum, 'bitenler': sorted(self.durum['bitenler'])}
        self.durum_yolu.parent.mkdir(parents=True, exist_ok=True)
        self.durum_yolu.write_text(json.dumps(veri), encoding='utf-8')

    def temizle(self) -> None:
        if self.durum:
            Path(self.durum['parca']).unlink(missing_ok=True)
        shutil.rmtree(self.durum_yolu.parent, ignore_errors=True)

    def yokla(self, oturum, url: str) -> tuple[int | None, bool]:
        """Toplam boyut ve sunucunun parça (Range) isteğine izin verip vermediği."""
        with oturum.get(url, headers={'Range': 'bytes=0-0'}, stream=True, timeout=(15, 30)) as r:
            if r.status_code == 206:
                m = re.search(r'/(\d+)\s*$', r.headers.get('Content-Range', ''))
                return (int(m.group(1)), True) if m else (None, False)
            if r.status_code == 200:
                return int(r.headers.get('Content-Length') or 0) or None, False
            raise RuntimeError(f'Sunucu yanıtı: HTTP {r.status_code}')

    def raporla(self) -> None:
        baslangic = time.time()
        son_kayit = 0.0
        while not self.bitti.wait(0.5):
            with self.kilit:
                alinan, aktif = self.alinan, self.aktif
            hiz = alinan / max(time.time() - baslangic, 0.001)
            toplam = self.durum.get('toplam') or 0
            indirilen = self.onceki + alinan
            gonder({
                'tur': 'ilerleme',
                'id': self.kimlik,
                'indirilen': indirilen,
                'toplam': toplam,
                'hiz': hiz,
                'kalan': (toplam - indirilen) / hiz if hiz and toplam else 0,
                'baglanti': aktif,
            })
            if self.durum.get('aralik') and time.time() - son_kayit > 2:
                son_kayit = time.time()
                self.kaydet()

    def geri_al(self, n: int) -> None:
        with self.kilit:
            self.alinan -= n

    def parca_al(self, oturum, dosya, url: str, i: int) -> bool:
        """i. parçayı indirir. Tamamlanırsa True; durdurulur ya da kalıcı hata olursa False."""
        bas = i * self.PARCA
        son = bas + self.parca_boyu(i) - 1
        for deneme in range(6):
            konum = bas
            try:
                with oturum.get(url, headers={'Range': f'bytes={bas}-{son}'}, stream=True, timeout=(15, 60)) as r:
                    if r.status_code != 206:
                        raise RuntimeError(f'Sunucu parça isteğini reddetti (HTTP {r.status_code}).')
                    for blok in r.iter_content(256 * 1024):
                        if self.dur.is_set() or self.hata:
                            self.geri_al(konum - bas)
                            return False
                        dosya.seek(konum)
                        dosya.write(blok)
                        konum += len(blok)
                        with self.kilit:
                            self.alinan += len(blok)
                if konum != son + 1:
                    raise RuntimeError('Parça eksik geldi.')
                return True
            except Exception as e:
                self.geri_al(konum - bas)
                if self.dur.is_set():
                    return False
                kalici = 'HTTP 4' in str(e) and 'HTTP 429' not in str(e)
                if kalici or deneme == 5:
                    with self.kilit:
                        self.hata = self.hata or e
                    return False
                time.sleep(min(2**deneme, 15))
        return False

    def cok_baglanti(self, url: str) -> None:
        import requests

        d = self.durum
        n_parca = (d['toplam'] + self.PARCA - 1) // self.PARCA
        kuyruk = collections.deque(i for i in range(n_parca) if i not in d['bitenler'])
        sayi = max(1, min(int(self.m.get('baglanti') or 8), 16, len(kuyruk) or 1))

        def isci():
            oturum = requests.Session()
            oturum.headers.update(self.basliklar())
            with self.kilit:
                self.aktif += 1
            try:
                with open(d['parca'], 'r+b') as dosya:
                    while not self.dur.is_set() and not self.hata:
                        with self.kilit:
                            if not kuyruk:
                                return
                            i = kuyruk.popleft()  # sıradaki parça: yazılar dosyanın başından sona ilerler
                        if not self.parca_al(oturum, dosya, url, i):
                            with self.kilit:
                                kuyruk.appendleft(i)
                            return
                        with self.kilit:
                            d['bitenler'].add(i)
            finally:
                with self.kilit:
                    self.aktif -= 1

        isciler = [threading.Thread(target=isci, daemon=True) for _ in range(sayi)]
        for t in isciler:
            t.start()
        for t in isciler:
            t.join()

    def tek_baglanti(self, oturum, url: str) -> None:
        """Sunucu parça isteğine izin vermiyorsa: tek bağlantı (kaldığı yerden sürdürülemez)."""
        with oturum.get(url, stream=True, timeout=(15, 60)) as r:
            if r.status_code != 200:
                raise RuntimeError(f'Sunucu yanıtı: HTTP {r.status_code}')
            if not self.durum['toplam']:
                self.durum['toplam'] = int(r.headers.get('Content-Length') or 0)
            with open(self.durum['parca'], 'wb') as dosya:
                with self.kilit:
                    self.aktif = 1
                for blok in r.iter_content(256 * 1024):
                    if self.dur.is_set():
                        return
                    dosya.write(blok)
                    with self.kilit:
                        self.alinan += len(blok)

    def run(self) -> None:
        erken = True  # hiç veri alınmadan mı başarısız oldu? (eklenti o zaman Chrome'un indiricisine geçer)
        try:
            import requests

            url = self.m['url']
            oturum = requests.Session()
            oturum.headers.update(self.basliklar())
            try:
                onceki = json.loads(self.durum_yolu.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                onceki = None
            if onceki and onceki.get('url') == url and onceki.get('aralik') and Path(onceki['parca']).exists():
                self.durum = {**onceki, 'bitenler': set(onceki.get('bitenler') or [])}
                erken = False
            else:
                toplam, aralik = self.yokla(oturum, url)
                uzanti = re.sub(r'[^a-z0-9]', '', str(self.m.get('uzanti') or 'mp4').lower()) or 'mp4'
                hedef = benzersiz_hedef(cikti_klasoru(), guvenli_ad(self.m.get('ad')), uzanti)
                parca = str(hedef) + '.part'
                with open(parca, 'wb') as dosya:
                    seyrek_yap(dosya)
                    if toplam and aralik:
                        dosya.truncate(toplam)
                self.durum = {
                    'url': url,
                    'hedef': str(hedef),
                    'parca': parca,
                    'toplam': toplam or 0,
                    'aralik': bool(aralik and toplam),
                    'bitenler': set(),
                }
                self.kaydet()
            d = self.durum
            if d['aralik']:
                self.onceki = sum(self.parca_boyu(i) for i in d['bitenler'])
            raporcu = threading.Thread(target=self.raporla, daemon=True)
            raporcu.start()
            try:
                if d['aralik']:
                    self.cok_baglanti(url)
                else:
                    self.tek_baglanti(oturum, url)
            finally:
                erken = erken and self.alinan == 0
                self.bitti.set()
                raporcu.join(2)
            if self.dur.is_set():
                raise _Durdu()
            if self.hata:
                raise self.hata
            os.replace(d['parca'], d['hedef'])
            shutil.rmtree(self.durum_yolu.parent, ignore_errors=True)
            yol = Path(d['hedef'])
            if ses_bicimi(self.m.get('ses')):
                gonder({'tur': 'ilerleme', 'id': self.kimlik, 'asama': 'ses'})
                yol = sese_cevir(yol, self.m['ses'], self.m.get('ad'))
            gonder({'tur': 'bitti', 'id': self.kimlik, 'yol': str(yol), 'boyut': yol.stat().st_size, 'donusturuldu': True})
        except _Durdu:
            if self.neden == 'iptal':
                self.temizle()
                gonder({'tur': 'hata', 'id': self.kimlik, 'mesaj': 'İndirme iptal edildi.', 'iptal': True})
            else:
                if self.durum and self.durum['aralik']:
                    self.kaydet()
                else:
                    self.temizle()  # tek bağlantıda kalınan yer bilinmez; devamda baştan başlar
                gonder({'tur': 'duraklatildi', 'id': self.kimlik})
        except Exception as e:
            gunluk('hizli: ' + traceback.format_exc())
            if self.durum and self.durum.get('aralik'):
                self.kaydet()
            mesaj = temiz_hata(e)
            if type(e).__module__.startswith('requests'):
                mesaj = 'Bağlantı hatası: ' + mesaj
            gonder({'tur': 'hata', 'id': self.kimlik, 'mesaj': mesaj or 'İndirme başarısız.', 'erken': erken})


# --- Ana döngü ---

def ana() -> None:
    isler: dict[str, AkisIsi] = {}
    ytdlp_isleri: dict[str, YtdlpIsi] = {}
    hizli_isleri: dict[str, HizliIndirme] = {}
    birlestirmeler: list[threading.Thread] = []
    eski_yarimlari_temizle()

    while True:
        try:
            m = oku()
        except ValueError:
            continue
        if m is None:
            break
        tur = m.get('tur')
        kimlik = str(m.get('id', ''))

        def cevap(**alanlar):
            if 'istek' in m:
                alanlar['istek'] = m['istek']
            gonder(alanlar)

        try:
            if tur == 'merhaba':
                cevap(
                    tur='merhaba',
                    surum=SURUM,
                    ffmpeg=bool(FFMPEG),
                    ytdlp=ytdlp_surumu(),
                    bekleyen=ytdlp_surumu(YENI_PAKETLER) if (YENI_PAKETLER / '.tamam').exists() else None,
                    klasor=str(cikti_klasoru()),
                )
            elif tur == 'guncelle':
                cevap(tur='guncelleme', **guncelle(bool(m.get('zorla'))))
            elif tur == 'basla':
                isler[kimlik] = AkisIsi(kimlik, m.get('ad'), m.get('izler'), ses=m.get('ses'))
                cevap(tur='tamam', id=kimlik)
            elif tur == 'devam':
                isler[kimlik] = AkisIsi(kimlik, m.get('ad'), m.get('izler'), devam=True, ses=m.get('ses'))
                cevap(tur='tamam', id=kimlik)
            elif tur == 'duraklat':
                # Dosyalar kapanır ama silinmez; 'devam' ile kaldığı yerden sürer.
                if kimlik in isler:
                    isler.pop(kimlik).kapat()
                if kimlik in ytdlp_isleri:
                    ytdlp_isleri[kimlik].duraklat = True
                    ytdlp_isleri[kimlik].iptal.set()
                if kimlik in hizli_isleri:
                    hizli_isleri[kimlik].durdur('duraklat')
                cevap(tur='tamam', id=kimlik)
            elif tur == 'hizli':
                onceki = hizli_isleri.get(kimlik)
                if onceki and onceki.is_alive():
                    # Az önce duraklatılmış olabilir: kapanmasını bekle (durum dosyası yazılsın).
                    onceki.durdur('duraklat')
                    onceki.join(timeout=8)
                    if onceki.is_alive():
                        raise RuntimeError('Bu indirme hâlâ duruyor; birkaç saniye sonra yeniden deneyin.')
                t = HizliIndirme(m)
                hizli_isleri[kimlik] = t
                t.start()
                cevap(tur='tamam', id=kimlik)
            elif tur == 'veri':
                veri = base64.b64decode(m['b64'])
                isler[kimlik].yaz(str(m.get('iz') or 'video'), veri)
                cevap(tur='alindi', id=kimlik, n=len(veri))
            elif tur == 'bitir':
                is_ = isler.pop(kimlik)
                t = threading.Thread(target=birlestir, args=(is_,), daemon=False)
                t.start()
                birlestirmeler.append(t)
                cevap(tur='tamam', id=kimlik)
            elif tur == 'iptal':
                if kimlik in hizli_isleri and hizli_isleri[kimlik].is_alive():
                    hizli_isleri[kimlik].durdur('iptal')
                elif kimlik in isler:
                    isler.pop(kimlik).temizle()
                elif kimlik:
                    # Daha önce duraklatılmış (başka bir oturumda) indirmenin yarım dosyaları
                    hizli_temizle(kimlik)
                    shutil.rmtree(gecici_dizin(kimlik), ignore_errors=True)
                if kimlik in ytdlp_isleri:
                    ytdlp_isleri[kimlik].iptal.set()
                elif m.get('taban'):
                    taban = Path(str(m['taban']))
                    if taban.parent.resolve() == cikti_klasoru().resolve():
                        yarimlari_sil(taban)
                cevap(tur='tamam', id=kimlik)
            elif tur == 'bilgi':
                BilgiIsi(m).start()
                cevap(tur='tamam', id=kimlik)
            elif tur == 'ytdlp':
                t = YtdlpIsi(m)
                ytdlp_isleri[kimlik] = t
                t.start()
                cevap(tur='tamam', id=kimlik)
            elif tur == 'sese_cevir':
                # Chrome'un indirdiği bir videodan yalnızca sesi çıkar (indirme klasöründeki dosyalar)
                yol = Path(str(m.get('yol') or '')).resolve()
                ses = ses_bicimi(m.get('ses'))
                if not ses or not yol.is_file() or not yol.is_relative_to(cikti_klasoru().resolve()):
                    cevap(tur='hata', mesaj='Dosya bulunamadı.')
                else:
                    hedef = sese_cevir(yol, ses, m.get('ad'))
                    cevap(tur='tamam', yol=str(hedef), boyut=hedef.stat().st_size)
            elif tur == 'klasor':
                os.startfile(str(cikti_klasoru()))
                cevap(tur='tamam')
            elif tur in ('goster', 'ac'):
                # Yalnızca indirme klasöründeki dosyalar: klasörde göster ya da varsayılan oynatıcıyla aç.
                yol = Path(str(m.get('yol') or '')).resolve()
                if not yol.is_file() or not yol.is_relative_to(cikti_klasoru().resolve()):
                    cevap(tur='hata', mesaj='Dosya bulunamadı.')
                elif tur == 'goster':
                    subprocess.Popen(['explorer', f'/select,{yol}'])
                    cevap(tur='tamam')
                else:
                    os.startfile(str(yol))
                    cevap(tur='tamam')
            else:
                cevap(tur='hata', mesaj='Bilinmeyen istek')
        except KeyError:
            cevap(tur='hata', id=kimlik, mesaj='Bu indirme bulunamadı (sayfa yeniden yüklenmiş olabilir).')
        except Exception as e:
            gunluk('ana: ' + traceback.format_exc())
            cevap(tur='hata', id=kimlik, mesaj=str(e))

    # Eklenti bağlantıyı kapattı (indirme penceresi kapandı): yarım işler duraklatılmış sayılır,
    # dosyaları silinmez; indirme yöneticisinden "Devam et" ile sürer. Başlamış dönüştürmeler bitirilir.
    for is_ in isler.values():
        is_.kapat()
    for t in ytdlp_isleri.values():
        t.duraklat = True
        t.iptal.set()
    for t in hizli_isleri.values():
        t.durdur('duraklat')
    for t in [*ytdlp_isleri.values(), *hizli_isleri.values()]:
        t.join(timeout=10)
    for t in birlestirmeler:
        t.join(timeout=1800)


if __name__ == '__main__':
    try:
        ana()
    except Exception:
        gunluk('cokme: ' + traceback.format_exc())
        raise
