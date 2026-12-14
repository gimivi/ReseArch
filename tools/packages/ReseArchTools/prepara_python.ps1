# ReseArch Tools: prepara il Python portable nella sottocartella "python" (chiamato da ReseArchTools.cmd).
# Python "embeddable" ufficiale di python.org + pip + i moduli del gestore (requirements-gestore.txt).
$ErrorActionPreference = 'Stop'
$Versione = '3.12.10'
$base = $PSScriptRoot
$py   = Join-Path $base 'python'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

try {
  if (Test-Path $py) { Remove-Item $py -Recurse -Force }
  New-Item -ItemType Directory -Path $py | Out-Null

  $zip = Join-Path $env:TEMP "python-$Versione-embed-amd64.zip"
  Write-Host "Scarico Python $Versione..."
  Invoke-WebRequest -UseBasicParsing -Uri "https://www.python.org/ftp/python/$Versione/python-$Versione-embed-amd64.zip" -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $py -Force
  Remove-Item $zip -Force

  # il Python embeddable ignora site-packages finché nel file ._pth non si attiva "import site"
  $pth = Get-ChildItem $py -Filter 'python*._pth' | Select-Object -First 1
  (Get-Content $pth.FullName) -replace '^#\s*import site', 'import site' | Set-Content $pth.FullName -Encoding ascii

  Write-Host 'Installo pip...'
  $getpip = Join-Path $env:TEMP 'get-pip.py'
  Invoke-WebRequest -UseBasicParsing -Uri 'https://bootstrap.pypa.io/get-pip.py' -OutFile $getpip
  & (Join-Path $py 'python.exe') $getpip --no-warn-script-location
  if ($LASTEXITCODE -ne 0) { throw 'pip non installato' }
  Remove-Item $getpip -Force

  Write-Host 'Installo i moduli del gestore...'
  & (Join-Path $py 'python.exe') -m pip install --no-warn-script-location -r (Join-Path $base 'requirements-gestore.txt')
  if ($LASTEXITCODE -ne 0) { throw 'moduli non installati' }
  Write-Host 'Pronto.'
  exit 0
}
catch {
  Write-Host "ERRORE: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
