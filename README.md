<div align="center">

<img src="docs/img/banner.png" alt="Video Yakalama" width="100%">

<br>

![Sürüm](https://img.shields.io/badge/s%C3%BCr%C3%BCm-0.12.0-6b5cf6?style=for-the-badge)
![Chrome ve Edge](https://img.shields.io/badge/Chrome%20%7C%20Edge-Manifest%20V3-a497ff?style=for-the-badge&logo=googlechrome&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-yard%C4%B1mc%C4%B1%20program-1b1a21?style=for-the-badge&logo=windows&logoColor=white)
![Lisans](https://img.shields.io/badge/lisans-MIT-1f7a4d?style=for-the-badge)

**Tarayıcıda oynattığınız videoyu link aramadan yakalayıp indiren Chrome / Edge eklentisi.**
MP4, HLS (.m3u8), DASH ve YouTube. Çoklu bağlantı, duraklat/devam, yalnızca ses.

[Kurulum](#kurulum) · [Kullanım](#kullanım) · [Desteklenenler](#desteklenen-video-türleri) · [Gizlilik](#izinler-ve-gizlilik) · [SSS](#sık-sorulanlar) · [English](README.en.md)

</div>

---

## Neden?

Bir videoyu indirmek için sayfa kaynağında link aramak, `.m3u8` listesi kopyalayıp başka programa yapıştırmak, "bu video neden inmiyor" diye uğraşmak gerekmemeli. **Videoyu oynatın, eklenti onu kendisi yakalasın, tek tuşla indirin.**

<p align="center">
  <img src="docs/img/01-youtube-oynatici-dugme.png" alt="Oynatıcı üstündeki İndir düğmesi" width="85%">
  <br><sub>Fareyi oynatıcının üstüne getirince sağ üstte İndir düğmesi çıkar. Tam ekranda da çalışır.</sub>
</p>

## Öne çıkanlar

| | |
| --- | --- |
| **Oynatıcıda İndir düğmesi** | Basınca en yüksek kalite seçilir, siz izlemeye devam edersiniz. |
| **Yalnızca oynayan video** | Reklamlar ve önizleme videoları "Diğer videolar" altında kapalı durur. |
| **IDM tarzı bilgi penceresi** | Dosya adı, kalite, süre ve boyutu görüp onaylarsınız. "Daha sonra" ile listeye de eklenir. |
| **Çoklu bağlantı** | Tek parça dosyalar 8 MB'lık parçalara bölünüp aynı anda 8 bağlantıyla iner (1 / 4 / 8 / 16). |
| **Duraklat ve devam et** | Yardımcı programla inen videolar kaldığı yerden sürer; bilgisayar yeniden başlasa bile. |
| **HLS → MP4** | Parçalar diske yazılır, ffmpeg ile **yeniden kodlamadan** MP4'e çevrilir. AES-128 şifresi çözülür, ayrı ses birleştirilir. |
| **YouTube** | yt-dlp ile çözünürlük ve kare hızı en yüksek olacak şekilde MP4. |
| **Yalnızca ses** | M4A (AAC ise yeniden kodlanmadan) ya da MP3 320 kbps. |
| **Kendini güncelleyen yt-dlp** | Günde en çok bir kez yeni sürüme bakar, arka planda kurar. |
| **Gizli mod** | Ayrı çalışır; gizli indirmeler diske yazılmaz, yalnızca tarayıcı açıkken listede tutulur. |

## Ekran görüntüleri

<table>
  <tr>
    <td width="50%"><img src="docs/img/02-dosya-bilgisi-youtube.png" alt="Dosya bilgisi penceresi"><br><sub><b>Dosya bilgisi</b>: kalite, süre ve boyutu görüp onaylayın.</sub></td>
    <td width="50%"><img src="docs/img/03-eklenti-penceresi-video.png" alt="Eklenti penceresi"><br><sub><b>Eklenti penceresi</b>: oynattığınız video, boyutu, İndir / ses / bağlantıyı kopyala.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/img/04-youtube-karti.png" alt="YouTube kartı"><br><sub><b>YouTube</b>: "En yüksek kalite · MP4" tek tuşla.</sub></td>
    <td><img src="docs/img/05-eklenti-ayarlar.png" alt="Ayarlar paneli"><br><sub><b>Ayarlar</b>: oynatıcı düğmesi, küçük dosyalar, yardımcı program durumu.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/img/06-indirme-ilerleme.png" alt="İndirme durumu"><br><sub><b>İndirme durumu</b>: miktar, hız, kalan süre, 8 bağlantı.</sub></td>
    <td><img src="docs/img/07-indirme-tamam.png" alt="İndirme tamamlandı"><br><sub><b>Tamamlandı</b>: Aç ve Klasörü aç.</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/img/08-indirme-yoneticisi.png" alt="İndirme yöneticisi" width="80%">
  <br><sub><b>İndirme yöneticisi</b>: devam eden, bekleyen, tamamlanan ve başarısız indirmeler tek listede.</sub>
</p>

> [!NOTE]
> `01` ve `02` numaralı görseller gerçek kullanımdan alınmıştır; diğerleri eklentinin gerçek arayüzünün örnek verilerle alınmış görünümüdür. Örnek video: *Big Buck Bunny* (© Blender Foundation, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)).

## Desteklenen video türleri

| Video türü | Yardımcı programla | Yardımcı olmadan |
| --- | --- | --- |
| Tek parça dosya (`.mp4`, `.webm`…) | ✅ Chrome indiricisi / çoklu bağlantı | ✅ Chrome indiricisi |
| HLS akışı (`.m3u8`) | ✅ Doğrudan diske, **MP4** | ✅ Tarayıcı belleğinde toplanır, `.ts` ya da `.mp4` |
| HLS, AES-128 şifreli | ✅ Şifresi çözülür, MP4 | ✅ Şifresi çözülür |
| HLS, ses ayrı gelen | ✅ Görüntü ve ses tek MP4'te | ❌ |
| DASH (`.mpd`) | ✅ yt-dlp ile MP4 | ❌ |
| YouTube | ✅ yt-dlp ile en yüksek kalite MP4 | ❌ |
| Başka siteler (liste görünmüyorsa) | ✅ "Sayfa adresiyle dene (yt-dlp)" | ❌ |
| Canlı yayın | ⏳ Henüz yok | ⏳ Henüz yok |
| DRM korumalı (Netflix, Disney+ vb.) | ❌ Desteklenmez | ❌ Desteklenmez |

Yardımcı program olmadan 1 saati aşan büyük videolar tarayıcı belleğini zorlayabilir; yardımcıyla parçalar doğrudan diske yazılır.

## Kurulum

Kurulum iki parçadır: **tarayıcı eklentisi** ve (önerilen) **yardımcı program**. Eklenti Chrome Web Store'da değildir, klasörden yüklenir. Gereksinim: Chrome 116 veya üzeri (ya da Edge), yardımcı program için Windows.

### 1. Dosyaları alın

[**Releases**](../../releases/latest) sayfasından `VideoYakalama-<sürüm>.zip` dosyasını indirin ve **kalıcı bir klasöre** çıkarın (örneğin `C:\VideoYakalama`). Chrome eklentiyi bu klasörden çalıştırır; klasörü silerseniz eklenti de gider.

Ya da depoyu klonlayın:

```powershell
git clone https://github.com/aywebyazilim-dev/VideoYakalama.git C:\VideoYakalama
```

### 2. Eklentiyi yükleyin

1. Adres çubuğuna `chrome://extensions` yazın (Edge: `edge://extensions`).
2. Sağ üstteki **Geliştirici modu** anahtarını açın.
3. **Paketlenmemiş öğe yükle** düğmesine basın ve **`eklenti`** klasörünü seçin.
4. Araç çubuğundaki yapboz simgesinden **Video Yakalama**'yı sabitleyin.

Eklentinin kimliği sabittir (`manifest.json` içindeki `key`); yardımcı program bu kimliği kendiliğinden tanır.

### 3. Yardımcı programı kurun (önerilir)

YouTube, DASH, MP4'e çevirme, ses ayırma ve duraklat/devam için gerekir.

`yardimci\kur.bat` dosyasına çift tıklayın. Kurulum:

- yt-dlp'yi `yardimci\paketler` klasörüne kurar ya da günceller,
- ffmpeg'i bulur,
- yardımcıyı Chrome ve Edge'e tanıtır (yalnızca sizin Windows hesabınızda, `HKCU` kayıt defteri).

Python (zorunlu), ffmpeg (MP4'e çevirme) ve Deno (YouTube) gerekir. Biri eksikse `kur.bat` listeler ve "winget ile şimdi kurulsun mu? (E/H)" diye sorar; **E** derseniz kendisi kurar. Elle kurmak isterseniz:

```powershell
winget install Python.Python.3.13
winget install Gyan.FFmpeg
winget install DenoLand.Deno
```

Tekrar çalıştırmak zararsızdır. Windows "bilgisayarınızı korudu" derse **Ek bilgi → Yine de çalıştır**. Kurulum bitince eklenti penceresinde "Video Yakalama" yazısının yanında yeşil bir nokta görünür.

> Klasörü sonradan taşırsanız `kur.bat`'ı yeniden çalıştırın. Kaydı silmek için `yardimci\kaldir.bat` (dosyaları silmez).

<details>
<summary><b>Gizli modda kullanmak</b></summary>

1. `chrome://extensions` sayfasında Video Yakalama kartında **Ayrıntılar**'a basın.
2. **Gizli modda izin ver** anahtarını açın.
3. Gizli pencereyi kapatıp yeniden açın.

Eklenti gizli pencerede ayrı çalışır: o pencerenin oturum çerezlerini kullanır ve indirmeler gizli oturumun indirme listesinde kalır.
</details>

## Kullanım

1. Videonun olduğu sayfayı açın ve videoyu **oynatın**.
2. Eklenti simgesinde **1** rozeti çıkar: video yakalandı.
3. Simgeye tıklayıp **İndir**'e basın. Daha kısa yol: oynatıcının sağ üstündeki **İndir** düğmesi.
4. Açılan pencerede boyutu görün ve **İndirmeyi başlat**'a basın (Enter de olur, Esc vazgeçer).
5. Bitince **Aç** ya da **Klasörü aç**.

Dosyalar **İndirilenler\VideoYakalama** klasörüne sayfa başlığıyla kaydedilir.

## Nasıl çalışıyor

```mermaid
flowchart LR
    A["Sayfa / oynatıcı"] -- ağ istekleri --> B["background.js<br/>video ve akış yakalama"]
    B --> C["Eklenti penceresi<br/>Oynatıcı düğmesi"]
    C --> D["İndirme penceresi"]
    D -- Native Messaging --> E["yardimci.py"]
    E --> F["ffmpeg<br/>-c copy → MP4"]
    E --> G["yt-dlp<br/>YouTube · DASH"]
    D -- yardımcısız --> H["Chrome indiricisi"]
```

| Dosya | Görev |
| --- | --- |
| `eklenti/background.js` | Sekmelerin ağ isteklerini dinler; video dosyalarını ve akış listelerini sekme başına toplar, hangi videonun oynatıldığını izler. |
| `eklenti/sayfa-dinleyici.js`, `kopru.js` | Sayfanın içinde oynatıcının aldığı listeleri içeriğinden tanır. |
| `eklenti/dugme.js` | Oynatıcının üzerindeki İndir düğmesi (kapalı Shadow DOM). |
| `eklenti/popup.*`, `indir.*`, `yonetici.*` | Eklenti penceresi, indirme penceresi ve indirme yöneticisi. |
| `eklenti/lib/` | Tür tanıma (`medya.js`), HLS ayrıştırıcı (`hls.js`), parça indirici (`indirici.js`), Referer kuralları (`kurallar.js`), yardımcıyla bağlantı (`yardimci.js`). |
| `yardimci/yardimci.py` | Chrome'un Native Messaging ile başlattığı program: parçaları diske yazar, ffmpeg ile MP4 yapar, ayrı ses ve görüntüyü birleştirir, yt-dlp'yi çalıştırır. Hataları `yardimci\gunluk.txt` dosyasına yazar. |
| `yardimci/kur.ps1` | Kurulum betiği (`kur.bat` çağırır). Eksikleri winget ile kurar, ayar dosyalarını ve kayıt defteri kaydını üretir. |

## İzinler ve gizlilik

Geniş izin isteyen bir eklentide ne yaptığını bilmek istersiniz, o yüzden açıkça yazıyoruz:

- **Tüm sitelerde çalışır** (`webRequest`, `<all_urls>`): videoyu hangi sitede oynatırsanız oynatın yakalayabilmesi için.
- **Kendi sunucusuna veri göndermez.** Kodda böyle bir adres yoktur; eklenti kaynağıyla birlikte klasörden yüklendiği için okunabilir.
- **`cookies` izni:** yt-dlp ile indirirken sayfanın oturum çerezleri geçici bir dosyaya yazılıp yt-dlp'ye verilir (bazı siteler oturum açık kullanıcıya farklı biçimler sunar). Dosya indirme bitince silinir; çerezle olmazsa çerezsiz bir kez daha denenir.
- **`nativeMessaging` izni:** eklenti yalnızca yerel yardımcı programla konuşur. Yardımcının kaydı yalnızca eklentinin sabit kimliğine izin verir.
- Yardımcı program, videonun kendi sunucusuyla ve yt-dlp'nin yeni sürümüne bakmak için pypi.org ile konuşur. Kurulumda Python, ffmpeg ve Deno için winget, yt-dlp için pip kullanılır.

## Sık sorulanlar

<details>
<summary><b>Neden MP4?</b></summary>

`.ts` dosyalarında dizin olmadığı için oynatıcı ileri sararken yeri arayarak bulur, kasma buradan gelir. MP4'te dizin dosyanın başındadır, ileri sarma anında olur. Eklenti dönüşümü kaliteye dokunmadan yapar. Daha önce indirdiğiniz `.ts` dosyalarını çevirmek için:

```powershell
ffmpeg -i "video.ts" -c copy -movflags +faststart "video.mp4"
```
</details>

<details>
<summary><b>Yardımcı program olmadan çalışır mı?</b></summary>

Tek parça dosyalar ve temel HLS akışları çalışır. YouTube, DASH, ses ayrı gelen akışlar, ses ayırma ve kaldığı yerden devam için yardımcı gerekir.
</details>

<details>
<summary><b>Video yakalanmıyor, ne yapmalıyım?</b></summary>

Videoyu **oynatın** (sayfayı açmak yetmez). Oynatıcı `blob:` adresi gösterse, liste `.txt`/resim gibi gizlense, base64 ile kodlansa ya da JSON içinde gelse de eklenti arkadaki akışı bulmaya çalışır; hls.js, JW Player ve Video.js oynatıcılarının kaynağını doğrudan okur. Olmazsa sayfayı yenileyip videoyu yeniden başlatın, sonra **Sayfa adresiyle dene (yt-dlp)** düğmesini deneyin. Hâlâ olmazsa eklenti penceresindeki **Tanılama** düğmesi yakalanan bilgileri panoya kopyalar; [sorun bildirirken](../../issues/new/choose) ekleyin.
</details>

<details>
<summary><b>Nasıl kaldırırım?</b></summary>

Eklentiyi `chrome://extensions` sayfasından kaldırın, `yardimci\kaldir.bat` ile kaydı silin, sonra klasörü silebilirsiniz.
</details>

## Sorumluluk

> [!WARNING]
> Eklentiyi yalnızca **kendi videolarınız** ya da **indirilmesine izin verilen içerikler** için kullanın. Telif hakkı ve sitelerin kullanım koşulları kullanıcının sorumluluğundadır. DRM korumalı içerikler desteklenmez.

## Katkı ve geri bildirim

Hata ve istekler için [Issues](../../issues/new/choose) sayfasını kullanın. Hata bildirirken tarayıcı sürümünüzü, videonun türünü (MP4 / HLS / YouTube) ve varsa Tanılama çıktısını ekleyin.

## Teşekkür

[yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/) ve [Deno](https://deno.com/) olmadan yardımcı program bu kadar iş yapamazdı. Bu projeler kendi lisanslarıyla ayrıca kurulur, bu depoda yer almaz.

## Lisans

[MIT](LICENSE)
