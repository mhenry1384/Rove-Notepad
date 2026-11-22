# Adds a Start menu shortcut for the release build and registers it as a
# handler for .txt files, for the current user only (no admin needed).
# Run after `pnpm exec tauri build --no-bundle`. Pass -Unregister to undo.
param([switch]$Unregister)

$ErrorActionPreference = "Stop"
$exe = (Resolve-Path "$PSScriptRoot\..\src-tauri\target\release\rove-notepad.exe" -ErrorAction SilentlyContinue).Path
$shortcut = Join-Path ([Environment]::GetFolderPath("Programs")) "Rove Notepad.lnk"
$classes = "HKCU:\Software\Classes"
$progId = "RoveNotepad.txt"

if ($Unregister) {
    Remove-Item $shortcut -ErrorAction SilentlyContinue
    Remove-Item "$classes\$progId", "$classes\Applications\rove-notepad.exe", "HKCU:\Software\RoveNotepad" -Recurse -ErrorAction SilentlyContinue
    Remove-ItemProperty "$classes\.txt\OpenWithProgids" -Name $progId -ErrorAction SilentlyContinue
    Remove-ItemProperty "HKCU:\Software\RegisteredApplications" -Name "Rove Notepad" -ErrorAction SilentlyContinue
    Write-Output "Unregistered Rove Notepad."
    return
}

if (-not $exe) { throw "Release build not found. Run 'pnpm exec tauri build --no-bundle' first." }

$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcut)
$link.TargetPath = $exe
$link.WorkingDirectory = Split-Path $exe
$link.IconLocation = "$exe,0"
$link.Description = "Rove Notepad"
$link.Save()

function Set-Key($path, [hashtable]$values) {
    New-Item $path -Force | Out-Null
    foreach ($name in $values.Keys) {
        Set-ItemProperty $path -Name $name -Value $values[$name]
    }
}

$command = "`"$exe`" `"%1`""
Set-Key "$classes\$progId" @{ "(default)" = "Text Document" }
Set-Key "$classes\$progId\DefaultIcon" @{ "(default)" = "$exe,0" }
Set-Key "$classes\$progId\shell\open\command" @{ "(default)" = $command }

New-Item "$classes\.txt\OpenWithProgids" -Force | Out-Null
New-ItemProperty "$classes\.txt\OpenWithProgids" -Name $progId -PropertyType None -Value ([byte[]]@()) -Force | Out-Null

Set-Key "$classes\Applications\rove-notepad.exe" @{ "FriendlyAppName" = "Rove Notepad" }
Set-Key "$classes\Applications\rove-notepad.exe\SupportedTypes" @{ ".txt" = "" }
Set-Key "$classes\Applications\rove-notepad.exe\shell\open\command" @{ "(default)" = $command }

# Lets Rove Notepad appear in Settings > Apps > Default apps.
Set-Key "HKCU:\Software\RoveNotepad\Capabilities" @{
    "ApplicationName" = "Rove Notepad"
    "ApplicationDescription" = "A plain-text notepad"
}
Set-Key "HKCU:\Software\RoveNotepad\Capabilities\FileAssociations" @{ ".txt" = $progId }
Set-Key "HKCU:\Software\RegisteredApplications" @{ "Rove Notepad" = "Software\RoveNotepad\Capabilities" }

# Tell Explorer that file associations changed.
Add-Type -Namespace Win32 -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);'
[Win32.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Output "Shortcut: $shortcut"
Write-Output "Registered $exe for .txt files."
