$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$shortcutPath = Join-Path $startup 'Studio MCP Gateway.lnk'
$packaged = Join-Path $root 'dist\win-unpacked\Studio MCP Gateway.exe'
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'

if (Test-Path -LiteralPath $packaged) {
    $target = $packaged
    $arguments = '--hidden'
} elseif (Test-Path -LiteralPath $electron) {
    $target = $electron
    $arguments = '"' + $root + '" --hidden'
} else {
    throw "Electron is not installed. Run 'npm install' in $root first."
}

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $target
$shortcut.Arguments = $arguments
$shortcut.WorkingDirectory = $root
$shortcut.Description = 'Studio MCP Gateway desktop application'
$shortcut.Save()
Write-Output "Installed login startup shortcut: $shortcutPath"
