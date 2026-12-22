# Installs the Yukla helper for the current user. No admin rights needed. "-Remove" undoes it.
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$name = 'uz.yukla.helper'
$exe = Join-Path $here 'yukla-helper.exe'
$lang = @{ uz = 0; ru = 2 }[(Get-UICulture).TwoLetterISOLanguageName]
if ($null -eq $lang) { $lang = 1 }
function Say($uz, $en, $ru) { ($uz, $en, $ru)[$lang] }
$browsers = 'Google\Chrome', 'Google\Chrome for Testing', 'Chromium', 'Microsoft\Edge', 'BraveSoftware\Brave-Browser', 'Vivaldi', 'Opera Software'

if ($Remove) {
    foreach ($b in $browsers) { Remove-Item "HKCU:\Software\$b\NativeMessagingHosts\$name" -ErrorAction SilentlyContinue }
    Write-Host (Say "Yordamchi o'chirildi. Endi extensionni brauzerdan olib tashlang." 'The helper is removed. Now remove the extension from the browser.' 'Помощник удалён. Теперь удалите расширение из браузера.')
    return
}

# winget changes PATH for new processes only, so read it again from the registry.
function Find-Tool($cmd, $package) {
    $env:PATH = [Environment]::GetEnvironmentVariable('PATH', 'User') + ';' + [Environment]::GetEnvironmentVariable('PATH', 'Machine')
    $found = Get-Command "$cmd.exe" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found -or -not $package) { return $found.Source }
    Write-Host (Say "$cmd o'rnatilmoqda..." "Installing $cmd..." "Устанавливаем $cmd...")
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw (Say "winget topilmadi. Microsoft Store'dan App Installer'ni o'rnating va qayta urining." 'winget was not found. Install App Installer from the Microsoft Store and try again.' 'winget не найден. Установите App Installer из Microsoft Store и повторите.') }
    winget install --id $package -e --source winget --accept-source-agreements --accept-package-agreements | Out-Host
    return Find-Tool $cmd
}

Write-Host (Say '1/3  Kerakli dasturlar tekshirilmoqda' '1/3  Checking the programs it needs' '1/3  Проверяем нужные программы')
$ytdlp = Find-Tool 'yt-dlp' 'yt-dlp.yt-dlp'
$ffmpeg = Find-Tool 'ffmpeg' 'Gyan.FFmpeg'
if (-not $ytdlp -or -not $ffmpeg) { throw (Say "yt-dlp yoki ffmpeg o'rnatilmadi. Internetni tekshirib, qayta ishga tushiring." 'yt-dlp or ffmpeg was not installed. Check the internet and run this again.' 'yt-dlp или ffmpeg не установлены. Проверьте интернет и запустите ещё раз.') }
$deno = Find-Tool 'deno'
$node = Find-Tool 'node'
if (-not $deno -and -not $node) { $deno = Find-Tool 'deno' 'DenoLand.Deno' }
$js = if ($deno) { "deno:$deno" } else { "node:$node" }
[IO.File]::WriteAllLines((Join-Path $here 'tools.ini'), [string[]]("ytdlp=$ytdlp", "ffmpeg=$ffmpeg", "js=$js"))

Write-Host (Say '2/3  Yordamchi yig''ilmoqda' '2/3  Building the helper' '2/3  Собираем помощника')
Get-Process yukla-helper -ErrorAction SilentlyContinue | Where-Object Path -eq $exe | Stop-Process -Force
Start-Sleep -Milliseconds 300
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize /target:exe "/out:$exe" /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll (Join-Path $here 'Helper.cs')
if ($LASTEXITCODE) { throw (Say "Yordamchini yig'ib bo'lmadi" 'The helper could not be built' 'Не удалось собрать помощника') }
& $exe --selftest
if ($LASTEXITCODE) { throw (Say 'Yordamchi tekshiruvdan otmadi' 'The helper failed its self-test' 'Помощник не прошёл проверку') }

Write-Host (Say '3/3  Brauzerlarga ulanmoqda' '3/3  Connecting to the browsers' '3/3  Подключаем к браузерам')
$id = (Get-Content (Join-Path $here 'extension-id.txt') -Raw).Trim()
$manifest = Join-Path $here "$name.json"
$json = [ordered]@{ name = $name; description = 'Yukla helper'; path = $exe; type = 'stdio'; allowed_origins = @("chrome-extension://$id/") } | ConvertTo-Json
[IO.File]::WriteAllText($manifest, $json)
foreach ($b in $browsers) {
    $key = "HKCU:\Software\$b\NativeMessagingHosts\$name"
    New-Item $key -Force | Out-Null
    Set-Item $key $manifest
}

$ext = Join-Path (Split-Path $here) 'extension'
Write-Host ''
Write-Host (Say 'Yordamchi tayyor. Oxirgi qadam brauzerda:' 'The helper is ready. The last step is in the browser:' 'Помощник готов. Последний шаг в браузере:') -ForegroundColor Green
Write-Host (Say '  1. chrome://extensions sahifasini oching (Edge: edge://extensions)' '  1. Open chrome://extensions (Edge: edge://extensions)' '  1. Откройте chrome://extensions (Edge: edge://extensions)')
Write-Host (Say '  2. "Developer mode" ni yoqing' '  2. Turn on "Developer mode"' '  2. Включите «Режим разработчика» (Developer mode)')
Write-Host (Say '  3. "Load unpacked" ni bosib, shu papkani tanlang:' '  3. Press "Load unpacked" and choose this folder:' '  3. Нажмите «Загрузить распакованное» (Load unpacked) и выберите папку:')
Write-Host "     $ext" -ForegroundColor Yellow
