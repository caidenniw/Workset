# Inspect a locally built package read-only. Never invoke msiexec or launch its payload.
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Package,
    [string]$Version = '0.3.0'
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $Package -PathType Leaf)) { throw 'Expected an MSI package' }
$msi = Get-Item -LiteralPath $Package
$installer = New-Object -ComObject WindowsInstaller.Installer

function Query($sql) {
    $view = $db.OpenView($sql)
    try {
        [void]$view.Execute()
        $view.Fetch()
    } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view) }
}
function Expect($sql, $expected) {
    $row = Query $sql
    if (!$row -or $row.StringData(1) -cne $expected) { throw "Expected $expected from $sql" }
}
function Hash($path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $inputFile = (Get-Item -LiteralPath $path).OpenRead()
    try { [Convert]::ToBase64String($sha.ComputeHash($inputFile)) } finally { $inputFile.Dispose(); $sha.Dispose() }
}

$summary = $stream = $temp = $null
$db = $installer.OpenDatabase($msi.FullName, 0)
try {
    $summary = $db.SummaryInformation(0)
    if ($summary.Property(7) -ne 'x64;1033' -or ($summary.Property(15) -band 10) -ne 10) {
        throw 'Expected compressed x64 package without elevation requirement'
    }
    Expect "SELECT ``Value`` FROM ``Property`` WHERE ``Property``='ProductVersion'" $Version
    if (Query "SELECT ``Value`` FROM ``Property`` WHERE ``Property``='ALLUSERS' OR ``Property``='ARPNOREMOVE'") {
        throw 'Expected per-user installation with uninstall enabled'
    }
    Expect "SELECT ``DefaultDir`` FROM ``Directory`` WHERE ``Directory``='Programs' AND ``Directory_Parent``='LocalAppDataFolder'" 'Programs'
    Expect "SELECT ``DefaultDir`` FROM ``Directory`` WHERE ``Directory``='INSTALLDIR' AND ``Directory_Parent``='Programs'" 'Workset'
    Expect "SELECT ``Directory_`` FROM ``Component`` WHERE ``Component``='App' AND ``KeyPath``='UserKey'" 'INSTALLDIR'
    Expect "SELECT ``Root`` FROM ``Registry`` WHERE ``Registry``='UserKey' AND ``Component_``='App'" '1'
    Expect "SELECT ``Level`` FROM ``Feature`` WHERE ``Feature``='Main'" '1'
    Expect "SELECT ``Component_`` FROM ``FeatureComponents`` WHERE ``Feature_``='Main'" 'App'
    Expect "SELECT ``FileName`` FROM ``File`` WHERE ``File``='workset.exe' AND ``Component_``='App'" 'workset.exe'
    Expect "SELECT ``Version`` FROM ``File`` WHERE ``File``='workset.exe'" "$Version.0"
    Expect "SELECT ``InstallMode`` FROM ``RemoveFile`` WHERE ``DirProperty``='INSTALLDIR' AND ``Component_``='App'" '2'
    # Removes %LOCALAPPDATA%\Programs only when the install created it and it is empty (ICE64).
    Expect "SELECT ``InstallMode`` FROM ``RemoveFile`` WHERE ``DirProperty``='Programs' AND ``Component_``='App'" '2'
    Expect "SELECT ``Target`` FROM ``Shortcut`` WHERE ``Directory_``='ProgramMenuFolder' AND ``Name``='Workset' AND ``Component_``='App'" '[#workset.exe]'
    foreach ($action in 'InstallFiles','CreateShortcuts','RegisterProduct','PublishProduct','RemoveShortcuts','RemoveFiles','RemoveRegistryValues','InstallFinalize') {
        if (!(Query "SELECT ``Sequence`` FROM ``InstallExecuteSequence`` WHERE ``Action``='$action' AND ``Sequence``>0")) { throw "Missing $action" }
    }

    Expect 'SELECT `Cabinet` FROM `Media` WHERE `DiskId`=1' '#payload.cab'
    $stream = Query "SELECT ``Data`` FROM ``_Streams`` WHERE ``Name``='payload.cab'"
    $temp = [IO.Directory]::CreateDirectory((Join-Path $msi.DirectoryName ([guid]::NewGuid())))
    $cab = Join-Path $temp.FullName 'payload.cab'
    $file = [IO.File]::Open($cab, 'CreateNew', 'Write')
    try {
        # msiReadStreamBytes returns one character per byte, including embedded zeros.
        for ($left = $stream.DataSize(1); $left -gt 0; $left -= $bytes.Length) {
            $bytes = [byte[]]$stream.ReadStream(1, [Math]::Min($left, 65536), 1).ToCharArray()
            if (!$bytes.Length) { throw 'Truncated embedded cabinet' }
            $file.Write($bytes, 0, $bytes.Length)
        }
    } finally { $file.Dispose() }
    $payload = Join-Path $temp.FullName 'workset.exe'
    & "$env:SystemRoot\System32\expand.exe" $cab '-F:workset.exe' $payload | Out-Null
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $payload)) { throw 'Could not expand embedded cabinet' }
    if ((Hash $payload) -cne (Hash $Exe)) { throw 'Wrong MSI payload' }
    Write-Output "Verified Workset $Version x64 MSI tables and embedded executable SHA-256"
} finally {
    foreach ($obj in $stream, $summary, $db) {
        if ($obj) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($obj) }
    }
    if ($temp) { Remove-Item -LiteralPath $temp.FullName -Recurse -Force }
}
