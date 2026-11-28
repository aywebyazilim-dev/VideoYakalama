@echo off
rem Video Yakalama yardimci programinin Chrome/Edge kaydini siler. Dosyalari silmez.
reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.videoyakalama.yardimci" /f
reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.videoyakalama.yardimci" /f
echo Kayit silindi.
pause
