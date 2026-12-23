@echo off
set "GM_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -STA -Command "$t=[IO.File]::ReadAllText($env:GM_SELF,[Text.Encoding]::UTF8); iex ($t -split '#PS_BEGIN')[-1]"
exit /b
#PS_BEGIN
# 공문 정리함 폴더 열기 도우미 설치
# - 현재 사용자 계정에만 gongmun:// 링크를 등록한다. 관리자 권한이 필요 없다.
# - 링크로는 아래에서 고른 정리 폴더 바로 안의 폴더만 열 수 있다. 파일 실행은 하지 않는다.
Add-Type -AssemblyName System.Windows.Forms
$ErrorActionPreference = 'Stop'
try {
  $root = $env:GONGMUN_ROOT
  if (-not $root) {
    $d = New-Object System.Windows.Forms.FolderBrowserDialog
    $d.Description = '공문 정리함에서 고른 것과 같은 정리 폴더를 고르세요.'
    if ($d.ShowDialog() -ne 'OK') { return }
    $root = $d.SelectedPath
  }
  $app = Join-Path $env:LOCALAPPDATA 'GongmunFolderOpener'
  New-Item -ItemType Directory -Force $app | Out-Null
  Set-Content -LiteralPath (Join-Path $app 'root.txt') -Value $root -Encoding UTF8
  $open = @'
param([string]$Url)
try {
  if ($Url -notmatch '^gongmun://open/([^/?#]+)/?$') { exit 1 }
  $name = [Uri]::UnescapeDataString($Matches[1])
  if ($name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $name -match '^\.+$') { exit 1 }
  $root = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'root.txt'), [Text.Encoding]::UTF8).Trim()
  $path = Join-Path $root $name
  if (-not (Test-Path -LiteralPath $path -PathType Container)) { $path = $root }
  if ($env:GONGMUN_DRYRUN) { $path; exit 0 }
  Start-Process explorer.exe -ArgumentList ('"' + $path + '"')
} catch { exit 1 }
'@
  $ps1 = Join-Path $app 'open.ps1'
  Set-Content -LiteralPath $ps1 -Value $open -Encoding UTF8
  $key = 'HKCU:\Software\Classes\gongmun'
  New-Item -Force "$key\shell\open\command" | Out-Null
  Set-ItemProperty -LiteralPath $key -Name '(default)' -Value 'URL:Gongmun Folder Opener'
  Set-ItemProperty -LiteralPath $key -Name 'URL Protocol' -Value ''
  Set-ItemProperty -LiteralPath "$key\shell\open\command" -Name '(default)' -Value ('powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ps1 + '" "%1"')
  if (-not $env:GONGMUN_ROOT) { [System.Windows.Forms.MessageBox]::Show("설치했습니다. 공문 정리함 설정에서 '도우미를 설치했습니다'를 켜세요.", '공문 정리함') | Out-Null }
} catch { [System.Windows.Forms.MessageBox]::Show("설치하지 못했습니다.`n" + $_.Exception.Message, '공문 정리함') | Out-Null }
