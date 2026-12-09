# Capture Android crash logs for iConnect Plus Employee Portal.
# Usage (PowerShell):
#   1. USB debugging ON, phone plugged in, "Allow this computer" accepted
#   2. .\scripts\capture-android-crash.ps1
#   3. When prompted, open the app and unlock with fingerprint until it crashes
#   4. Press Enter — log file path is printed

$ErrorActionPreference = "Stop"
$pkg = "com.iconnectplusin.employeeportal"
$outDir = Join-Path $PSScriptRoot "..\crash-logs"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$outFile = Join-Path $outDir "android-crash-$stamp.txt"

function Find-Adb {
  $candidates = @(
    (Get-Command adb -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
    "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe",
    "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe\platform-tools\adb.exe",
    "$env:ANDROID_HOME\platform-tools\adb.exe",
    "$env:ANDROID_SDK_ROOT\platform-tools\adb.exe"
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { return $c }
  }
  # WinGet may nest version folders — search once.
  $wingetRoot = "$env:LOCALAPPDATA\Microsoft\WinGet\Packages"
  if (Test-Path $wingetRoot) {
    $hit = Get-ChildItem -Path $wingetRoot -Recurse -Filter adb.exe -ErrorAction SilentlyContinue |
      Select-Object -First 1 -ExpandProperty FullName
    if ($hit) { return $hit }
  }
  return $null
}

$adb = Find-Adb
if (-not $adb) {
  Write-Host "adb not found. Install with:" -ForegroundColor Red
  Write-Host '  winget install --id Google.PlatformTools -e'
  exit 1
}

Write-Host "Using adb: $adb"
& $adb start-server | Out-Null
$devices = & $adb devices | Select-Object -Skip 1 | Where-Object { $_ -match "device$" }
if (-not $devices) {
  Write-Host "No device in 'device' state. Plug in the phone, enable USB debugging, accept the RSA prompt." -ForegroundColor Red
  & $adb devices -l
  exit 1
}

Write-Host "Clearing log buffer..."
& $adb logcat -c

Write-Host ""
Write-Host "Now on the phone:" -ForegroundColor Cyan
Write-Host "  1) Force-close Employee Portal"
Write-Host "  2) Open it"
Write-Host "  3) Unlock with fingerprint until it crashes"
Write-Host ""
Read-Host "Press Enter AFTER the crash"

Write-Host "Dumping logs to $outFile ..."
$raw = & $adb logcat -d -v time
$filtered = $raw | Where-Object {
  $_ -match "AndroidRuntime|FATAL EXCEPTION|ReactNative|Expo|ExpoUpdates|employeeportal|iconnectplus|JSApplication|SoLoader|libc|DEBUG|crash|Error|Exception"
}

@(
  "=== iConnect Plus Android crash capture ==="
  "captured_at=$stamp"
  "package=$pkg"
  "adb=$adb"
  "devices:"
  (& $adb devices -l)
  ""
  "=== FILTERED ==="
  $filtered
  ""
  "=== FULL (last 4000 lines) ==="
  ($raw | Select-Object -Last 4000)
) | Set-Content -Path $outFile -Encoding UTF8

Write-Host ""
Write-Host "Saved: $outFile" -ForegroundColor Green
Write-Host "Share that file (or paste the FILTERED section) here."
explorer.exe /select,$outFile
