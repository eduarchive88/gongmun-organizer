@echo off
set "GM_SELF=%~f0"
powershell -NoProfile -STA -Command "$t=[IO.File]::ReadAllText($env:GM_SELF,[Text.Encoding]::UTF8); iex ($t -split '#PS_BEGIN')[-1]"
exit /b
#PS_BEGIN
# 공문 정리함 - 폴더·첨부 바로 열기
# 하는 일: 저장할 폴더의 위치를 기억하고, 공문 정리함에서 누른 공문 폴더와 문서를 PC에서 연다.
#          문서는 더블클릭한 것처럼 원래 쓰던 프로그램(한글, 엑셀 등)으로 열린다.
# 하지 않는 일: 인터넷 연결, 문서 내용 읽기·수정, 실행 파일(exe, bat 등) 열기. 관리자 권한도 필요 없다.
Add-Type -AssemblyName System.Windows.Forms
$ErrorActionPreference = 'Stop'
$title = '공문 정리함'
$app = Join-Path $env:LOCALAPPDATA 'GongmunFolderOpener'
$key = 'HKCU:\Software\Classes\gongmun'
function Show-Note($text, $buttons = 'OK') { [System.Windows.Forms.MessageBox]::Show($text, $title, $buttons) }
try {
  # 이미 켜져 있으면 지울 수 있게 묻는다
  if (Test-Path $key) {
    $a = Show-Note "이미 켜져 있습니다.`n`n[예] 새로 켜기 (폴더 다시 고르기)`n[아니요] 이 기능 지우기" 'YesNoCancel'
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
  # 저장할 폴더, 그 바로 안의 공문 폴더, 공문 폴더 안의 문서 파일만 연다
  if (-not ($Url -match '^gongmun://(?:open/([^/?#]*)/?|file/([^/?#]+)/([^/?#]+))$')) { exit 1 }
  $isFile = [bool]$Matches[3]
  $names = @(if ($isFile) { $Matches[2], $Matches[3] } elseif ($Matches[1]) { $Matches[1] }) | ForEach-Object { [Uri]::UnescapeDataString($_) }
  foreach ($n in $names) { if ($n.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $n -match '^\.+$|[. ]$') { exit 1 } }
  $path = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'root.txt'), [Text.Encoding]::UTF8).Trim()
  $sub = if ($names) { Join-Path $path @($names)[0] }
  if ($sub -and (Test-Path -LiteralPath $sub -PathType Container)) {
    $path = $sub
    if ($isFile) {
      # 실행 파일은 열지 않는다. 문서가 아니거나 없으면 공문 폴더를 연다
      $file = Join-Path $sub @($names)[1]
      if ($file -match '\.(?:hwp|hwpx|hml|cell|show|xls|xlsx|csv|doc|docx|ppt|pptx|rtf|txt|pdf|html|htm|zip|png|jpg|jpeg|gif|bmp|webp|mp4|avi|mov|wmv|mp3|wav|m4a)$' -and (Test-Path -LiteralPath $file -PathType Leaf)) { $path = $file }
    }
  }
  if (Test-Path -LiteralPath $path) { Invoke-Item -LiteralPath $path }
} catch { exit 1 }
'@
  $ps1 = Join-Path $app 'open.ps1'
  Set-Content -LiteralPath $ps1 -Value $open -Encoding UTF8
  New-Item -Force "$key\shell\open\command" | Out-Null
  Set-ItemProperty -LiteralPath $key -Name '(default)' -Value 'URL:Gongmun Folder Opener'
  Set-ItemProperty -LiteralPath $key -Name 'URL Protocol' -Value ''
  Set-ItemProperty -LiteralPath "$key\shell\open\command" -Name '(default)' -Value ('powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "' + $ps1 + '" "%1"')
  Show-Note "켰습니다. 이제 공문 폴더와 첨부파일(PDF, 한글, 엑셀 등)을 바로 열 수 있습니다.`n`n공문 정리함으로 돌아가 [열어 보기]를 누르세요." | Out-Null
} catch { Show-Note ("켜지 못했습니다.`n" + $_.Exception.Message) | Out-Null }
