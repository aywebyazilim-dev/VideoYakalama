# Video Yakalama yardımcı programının kurulumu (yalnızca bu Windows kullanıcısı için).
# kur.bat dosyasına çift tıklayarak çalıştırın. Tekrar çalıştırmak zararsızdır (yt-dlp'yi de günceller).
# Python, ffmpeg ya da Deno eksikse sorar ve winget ile kurar: yeni bir bilgisayarda tek tıkla kurulum.
param([switch]$KayitYok)

$ErrorActionPreference = 'Stop'
$kok = $PSScriptRoot
$ad = 'com.videoyakalama.yardimci'
$eklentiKimligi = 'mmgfnhjigdiehpgaaobdbebhcbcnangg'
$utf8 = New-Object System.Text.UTF8Encoding $false

function Yaz($metin, $renk = 'Gray') { Write-Host $metin -ForegroundColor $renk }

function Bul-Python {
  $adaylar = @(Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$env:ProgramFiles\Python3*\python.exe" -ErrorAction SilentlyContinue |
      Sort-Object { [int]($_.Directory.Name -replace '\D', '') } -Descending)
  if ($adaylar.Count -gt 0) { return $adaylar[0].FullName }
  if (Get-Command py -ErrorAction SilentlyContinue) {
    $yol = & py -3 -c "import sys; print(sys.executable)"
    if ($LASTEXITCODE -eq 0 -and $yol) { return "$yol".Trim() }
  }
  return (Get-Command python -All -ErrorAction SilentlyContinue |
      Where-Object { $_.Source -notlike '*WindowsApps*' } | Select-Object -First 1 -ExpandProperty Source)
}

function Bul-Ffmpeg {
  $yol = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
  if ($yol) { return $yol }
  return (Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\*FFmpeg*\*\bin\ffmpeg.exe" -ErrorAction SilentlyContinue |
      Select-Object -First 1 -ExpandProperty FullName)
}

function Bul-Deno {
  $yol = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\DenoLand.Deno*\deno.exe", "$env:USERPROFILE\.deno\bin\deno.exe" -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty FullName
  if ($yol) { return $yol }
  return (Get-Command deno -ErrorAction SilentlyContinue).Source
}

Yaz "Video Yakalama yardımcı programı kuruluyor..." Cyan

# 1) Gerekli programlar: Python (zorunlu), ffmpeg (MP4'e çevirme), Deno (YouTube)
$python = Bul-Python
$ffmpeg = Bul-Ffmpeg
$deno = Bul-Deno

$eksik = @()
if (-not $python) { $eksik += [pscustomobject]@{ ad = 'Python'; kimlik = 'Python.Python.3.13'; neden = 'zorunlu' } }
if (-not $ffmpeg) { $eksik += [pscustomobject]@{ ad = 'ffmpeg'; kimlik = 'Gyan.FFmpeg'; neden = "videoları MP4'e çevirmek için" } }
if (-not $deno) { $eksik += [pscustomobject]@{ ad = 'Deno'; kimlik = 'DenoLand.Deno'; neden = 'YouTube indirmeleri için' } }

if ($eksik.Count -gt 0) {
  Yaz ""
  Yaz "Bu bilgisayarda eksik olanlar:" Yellow
  foreach ($e in $eksik) { Yaz ("  - {0} ({1})" -f $e.ad, $e.neden) Yellow }
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    $cevap = ''
    try { $cevap = Read-Host "Bunlar winget ile şimdi kurulsun mu? Paketlerin lisans koşulları kabul edilir. (E/H)" } catch { }
    if ($cevap -match '^\s*[EeYy]') {
      foreach ($e in $eksik) {
        Yaz "$($e.ad) kuruluyor..." Cyan
        $argumanlar = @('install', '--id', $e.kimlik, '--exact', '--source', 'winget', '--silent',
          '--accept-package-agreements', '--accept-source-agreements')
        & winget @argumanlar --scope user
        # Paketin kullanıcıya özel kurulumu yoksa varsayılan kapsamla dene (Windows onay isteyebilir)
        if ($LASTEXITCODE -ne 0) { & winget @argumanlar }
        if ($LASTEXITCODE -ne 0) { Yaz "$($e.ad) kurulamadı (winget çıkış kodu $LASTEXITCODE)." Red }
      }
      $python = Bul-Python
      $ffmpeg = Bul-Ffmpeg
      $deno = Bul-Deno
    }
  }
  else {
    Yaz "winget bulunamadı. Microsoft Store'dan 'Uygulama Yükleyicisi'ni (App Installer) kurup kur.bat'ı yeniden açın." Yellow
  }
  Yaz ""
}

if (-not $python) {
  Yaz "Python bulunamadı. Önce şu komutu çalıştırın, sonra kur.bat'ı tekrar açın:" Red
  Yaz "  winget install Python.Python.3.13" Yellow
  exit 1
}
Yaz "Python: $python"

# 2) yt-dlp (bu klasörün içine; sistem geneline dokunmaz)
Yaz "yt-dlp kuruluyor / güncelleniyor..."
# [default]: YouTube'un şifre çözme betikleri (yt-dlp-ejs) ve yt-dlp'nin önerdiği diğer ekler
& $python -m pip install --upgrade --disable-pip-version-check --no-warn-script-location --quiet --target "$kok\paketler" "yt-dlp[default]"
if ($LASTEXITCODE -ne 0) { Yaz "yt-dlp kurulamadı (internet bağlantısını kontrol edin)." Red; exit 1 }

# 3) ffmpeg ve Deno
if ($ffmpeg) { Yaz "ffmpeg: $ffmpeg" }
else { Yaz "ffmpeg bulunamadı: videolar MP4'e çevrilemez. Kurmak için: winget install Gyan.FFmpeg" Yellow }
if ($deno) { Yaz "Deno: $deno" }
else { Yaz "Deno bulunamadı: YouTube indirmeleri çalışmaz. Kurmak için: winget install DenoLand.Deno" Yellow }

# 4) Ayarlar ve başlatıcı
$ayarlar = [ordered]@{ python = $python; ffmpeg = $ffmpeg; deno = $deno } | ConvertTo-Json
[IO.File]::WriteAllText("$kok\ayarlar.json", $ayarlar, $utf8)
[IO.File]::WriteAllText("$kok\yardimci.bat", "@echo off`r`n`"$python`" -u `"%~dp0yardimci.py`" %*`r`n", [Text.Encoding]::Default)

# 5) Chrome'a tanıtım dosyası
$manifestYolu = "$kok\$ad.json"
$manifest = [ordered]@{
  name            = $ad
  description     = 'Video Yakalama yardımcı programı'
  path            = "$kok\yardimci.bat"
  type            = 'stdio'
  allowed_origins = @("chrome-extension://$eklentiKimligi/")
} | ConvertTo-Json
[IO.File]::WriteAllText($manifestYolu, $manifest, $utf8)

# 6) Kayıt defteri (yalnızca bu kullanıcı: HKCU)
if (-not $KayitYok) {
  foreach ($anahtar in 'HKCU:\Software\Google\Chrome\NativeMessagingHosts', 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts') {
    New-Item -Path "$anahtar\$ad" -Value $manifestYolu -Force | Out-Null
  }
  Yaz "Chrome ve Edge'e tanıtıldı."
}

# 7) Deneme
$deneme = & $python -c "import sys; sys.path.insert(0, r'$kok\paketler'); import yt_dlp.version as v; print(v.__version__)"
Yaz "yt-dlp sürümü: $deneme"
Yaz ""
Yaz "Kurulum tamamlandı. chrome://extensions sayfasında Video Yakalama'yı yenileyin." Green
