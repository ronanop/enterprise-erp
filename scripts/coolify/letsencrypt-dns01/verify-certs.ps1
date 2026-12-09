# Verify Let's Encrypt is serving erp/api/ess.iconnectplus.in (run from LAN).
$ErrorActionPreference = "Continue"
$hosts = @(
  "erp.iconnectplus.in",
  "api.iconnectplus.in",
  "ess.iconnectplus.in"
)

function Get-Issuer([string]$HostName) {
  $tcp = New-Object System.Net.Sockets.TcpClient
  $iar = $tcp.BeginConnect($HostName, 443, $null, $null)
  if (-not $iar.AsyncWaitHandle.WaitOne(8000, $false)) {
    $tcp.Close()
    throw "connect timeout"
  }
  $tcp.EndConnect($iar)
  $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false, ({ $true }))
  $ssl.AuthenticateAsClient($HostName)
  $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
  $ssl.Close()
  $tcp.Close()
  return $cert
}

$failed = 0
foreach ($h in $hosts) {
  Write-Host "==== $h ===="
  try {
    $cert = Get-Issuer $h
    Write-Host ("Subject: " + $cert.Subject)
    Write-Host ("Issuer:  " + $cert.Issuer)
    $ok = $cert.Issuer -match "Let's Encrypt|R3|R10|R11|E1|E5|ISRG"
    $self = $cert.Subject -eq $cert.Issuer
    if ($self) {
      Write-Host "FAIL: still self-signed (LAN cert still winning or ACME not attached)" -ForegroundColor Red
      $failed++
    } elseif (-not $ok) {
      Write-Host "WARN: not self-signed, but issuer is not Let's Encrypt — check manually" -ForegroundColor Yellow
    } else {
      Write-Host "OK: Let's Encrypt (or ISRG) issuer" -ForegroundColor Green
    }
  } catch {
    Write-Host ("FAIL: " + $_.Exception.Message) -ForegroundColor Red
    $failed++
  }
  Write-Host ""
}

if ($failed -gt 0) {
  Write-Host "Verification failed for $failed host(s)." -ForegroundColor Red
  exit 1
}
Write-Host "All hosts look good." -ForegroundColor Green
exit 0
