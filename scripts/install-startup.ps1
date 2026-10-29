$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$shortcutPath = Join-Path $startup 'Roblox Agent Gateway.lnk'
$packaged = Join-Path $root 'dist\win-unpacked\Roblox Agent Gateway.exe'

# Only the packaged exe is registered. The dev node_modules\electron\dist\electron.exe
# identifies itself as "Electron", so Task Manager and Startup apps would list
# the gateway under that name.
if (-not (Test-Path -LiteralPath $packaged)) {
    throw "The packaged app is missing. Run 'npm run pack' (or 'npm run update') in $root first."
}

# Before the rename to Roblox Agent Gateway the shortcut had the old name and
# pointed at an exe that no longer exists.
$legacy = Join-Path $startup 'Studio MCP Gateway.lnk'
if (Test-Path -LiteralPath $legacy) { Remove-Item -LiteralPath $legacy }

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $packaged
$shortcut.Arguments = '--hidden'
$shortcut.WorkingDirectory = $root
$shortcut.Description = 'RAG - Roblox Agent Gateway'
$shortcut.Save()
Write-Output "Installed login startup shortcut: $shortcutPath"
