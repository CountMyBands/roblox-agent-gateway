# Compatibility launcher for the old tray command. The tray and dashboard are
# now both provided by Electron.
param([switch]$StartHidden)
$root = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electron)) {
    throw "Electron is not installed. Run 'npm install' in $root first."
}
$arguments = @($root)
if ($StartHidden) { $arguments += '--hidden' }
Start-Process -FilePath $electron -ArgumentList $arguments -WorkingDirectory $root -WindowStyle Hidden
