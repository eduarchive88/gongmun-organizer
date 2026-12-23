@echo off
set "GM_SELF=%~f0"
powershell -NoProfile -STA -Command "$t=[IO.File]::ReadAllText($env:GM_SELF,[Text.Encoding]::UTF8); iex ($t -split '#PS_BEGIN')[-1]"
exit /b
#PS_BEGIN
# 공문 정리함 - 폴더 바로 열기
# 하는 일: 저장할 폴더의 위치를 기억하고, 공문 정리함에서 누른 공문 폴더를 탐색기로 연다.
# 하지 않는 일: 인터넷 연결, 파일 읽기·수정·실행. 관리자 권한도 필요 없다.
Add-Type -AssemblyName System.Windows.Forms
$ErrorActionPreference = 'Stop'
$title = '공문 정리함'
$app = Join-Path $env:LOCALAPPDATA 'GongmunFolderOpener'
$key = 'HKCU:\Software\Classes\gongmun'
function Show-Note($text, $buttons = 'OK') { [System.Windows.Forms.MessageBox]::Show($text, $title, $buttons) }
try {
  # 이미 켜져 있으면 지울 수 있게 묻는다
  if (Test-Path $key) {
    $a = Show-Note "이미 켜져 있습니다.`n`n[예] 폴더 다시 고르기`n[아니요] 이 기능 지우기" 'YesNoCancel'
    if ($a -eq 'Cancel') { return }
    if ($a -eq 'No') {
      Remove-Item -LiteralPath $key -Recurse -Force
      foreach ($f in 'root.txt', 'open.ps1') { Remove-Item -LiteralPath (Join-Path $app $f) -Force -ErrorAction SilentlyContinue }
      Show-Note '지웠습니다. 공문 파일은 그대로 있습니다.' | Out-Null
      return
    }
  }
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = "공문 정리함에서 고른 '저장할 폴더'를 고르세요."
  if ($d.ShowDialog() -ne 'OK') { return }
  if (-not (Test-Path -LiteralPath (Join-Path $d.SelectedPath '공문목록.json'))) {
    if ((Show-Note "이 폴더에는 정리된 공문이 없습니다.`n그래도 이 폴더로 할까요?" 'YesNo') -ne 'Yes') { return }
  }
  New-Item -ItemType Directory -Force $app | Out-Null
  Set-Content -LiteralPath (Join-Path $app 'root.txt') -Value $d.SelectedPath -Encoding UTF8
  $open = @'
param([string]$Url)
try {
  # 저장할 폴더와 그 바로 안의 폴더만 연다
  if (-not ($Url -match '^gongmun://open/([^/?#]*)/?$')) { exit 1 }
  $name = [Uri]::UnescapeDataString($Matches[1])
  if ($name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $name -match '^\.+$') { exit 1 }
  $path = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'root.txt'), [Text.Encoding]::UTF8).Trim()
  if ($name) {
    $sub = Join-Path $path $name
    if (Test-Path -LiteralPath $sub -PathType Container) { $path = $sub }
  }
  if (Test-Path -LiteralPath $path -PathType Container) { Invoke-Item -LiteralPath $path }
} catch { exit 1 }
'@
  $ps1 = Join-Path $app 'open.ps1'
  Set-Content -LiteralPath $ps1 -Value $open -Encoding UTF8
  New-Item -Force "$key\shell\open\command" | Out-Null
  Set-ItemProperty -LiteralPath $key -Name '(default)' -Value 'URL:Gongmun Folder Opener'
  Set-ItemProperty -LiteralPath $key -Name 'URL Protocol' -Value ''
  Set-ItemProperty -LiteralPath "$key\shell\open\command" -Name '(default)' -Value ('powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "' + $ps1 + '" "%1"')
  Show-Note '켰습니다. 공문 정리함에서 [열어 보기]를 누르세요.' | Out-Null
} catch { Show-Note ("켜지 못했습니다.`n" + $_.Exception.Message) | Out-Null }
