# Standalone SHA-256 verified installer for tsb on Windows x64.
param(
  [string]$Version = "0.1.0",
  [string]$Root = "$env:LOCALAPPDATA\Programs\tsb",
  [string]$Repo = "anomalyco/tsb"
)

$ErrorActionPreference = "Stop"
$Archive = "tsb-windows-x64.zip"
$BaseUrl = "https://github.com/$Repo/releases/download/v$Version"
$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("tsb-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $Tmp -Force | Out-Null

try {
  $ArchivePath = Join-Path $Tmp $Archive
  $SumsPath = Join-Path $Tmp "SHA256SUMS.txt"
  Write-Host "Downloading $Archive..."
  Invoke-WebRequest -Uri "$BaseUrl/$Archive" -OutFile $ArchivePath
  Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath

  $ExpectedLine = Get-Content $SumsPath | Where-Object { $_ -match "\s+$([regex]::Escape($Archive))$" } | Select-Object -First 1
  if (-not $ExpectedLine) { throw "SHA256SUMS.txt does not contain entry for $Archive" }
  $ExpectedHash = ($ExpectedLine -split '\s+')[0].ToLower()
  $ActualHash = (Get-FileHash $ArchivePath -Algorithm SHA256).Hash.ToLower()
  if ($ActualHash -ne $ExpectedHash) {
    throw "SHA-256 mismatch for $Archive (expected $ExpectedHash, got $ActualHash)"
  }

  $Stage = Join-Path $Tmp "stage"
  Expand-Archive -Path $ArchivePath -DestinationPath $Stage -Force
  New-Item -ItemType Directory -Path (Join-Path $Root "bin") -Force | Out-Null
  Copy-Item -Path (Join-Path $Stage "tsb.exe") -Destination (Join-Path $Root "bin\tsb.exe") -Force
  Write-Host "Installed tsb $Version to $Root"
  Write-Host "Add $(Join-Path $Root 'bin') to your PATH."
  & (Join-Path $Root "bin\tsb.exe") --version
} finally {
  Remove-Item -Path $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}
