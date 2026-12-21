# Windows PowerShell 5.1. Build and inspect an offline package without running it.
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Output,
    [ValidatePattern('\A[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,5}\z')][string]$Version = '0.3.0'
)
$ErrorActionPreference = 'Stop'
$ver = [version]$Version
if ($ver.Major -gt 255 -or $ver.Minor -gt 255 -or $ver.Build -gt 65535 -or $ver.ToString() -ne $Version) {
    throw 'MSI version must be a canonical major.minor.build, at most 255.255.65535'
}
$app = Get-Item -LiteralPath $Exe
if ($app.Extension -ne '.exe' -or $app.VersionInfo.FileVersion -notin $Version, "$Version.0") {
    throw "Expected a Workset executable with FileVersion $Version"
}
$reader = [IO.BinaryReader]::new($app.OpenRead())
try {
    $reader.BaseStream.Position = 60
    $reader.BaseStream.Position = $reader.ReadInt32()
    if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { throw 'Expected x64 PE' }
} finally { $reader.Dispose() }
$dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if ([IO.Path]::GetExtension($dest) -ne '.msi' -or (Test-Path -LiteralPath $dest)) { throw 'Specify a new .msi path' }
$stage = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetDirectoryName($dest)) ([guid]::NewGuid())))
$package = Join-Path $stage.FullName 'Workset.msi'
$installer = New-Object -ComObject WindowsInstaller.Installer

# MSI text archives: column names, types, primary key(s), then rows. Uppercase types are nullable.
function Table($name, $rows) {
    $filename = "$name.idt"
    $text = $rows.TrimEnd().Replace('|', "`t") -replace '\r?\n', "`r`n"
    [IO.File]::WriteAllText((Join-Path $stage.FullName $filename), "$text`r`n", [Text.Encoding]::ASCII)
    $db.Import($stage.FullName, $filename)
}
function New-Code { [guid]::NewGuid().ToString('B').ToUpperInvariant() }

function Write-Tables {
    $summary.Property(2) = 'Installation Database'
    $summary.Property(3) = 'Workset'
    $summary.Property(4) = 'Workset contributors'
    $summary.Property(7) = 'x64;1033'
    $summary.Property(9) = New-Code
    $summary.Property(14) = 500
    $summary.Property(15) = 10 # compressed source (2), no elevated privileges required (8)
    $summary.Property(18) = 'Windows Installer'
    $summary.Persist()

    # Keep UpgradeCode and ComponentId stable across releases. Omit ALLUSERS for per-user scope.
    $upgrade = '{905DD90A-FDF5-4BFC-B1DB-4EDF8E28E0E3}'
    Table Property @"
Property|Value
s72|l0
Property|Property
ProductName|Workset
ProductCode|$(New-Code)
ProductVersion|$Version
ProductLanguage|1033
Manufacturer|Workset contributors
UpgradeCode|$upgrade
SecureCustomProperties|OLDER;SAMEORNEWER
ARPNOMODIFY|1
MSIRESTARTMANAGERCONTROL|Disable
"@
    Table Upgrade @"
UpgradeCode|VersionMin|VersionMax|Language|Attributes|Remove|ActionProperty
s38|S20|S20|S255|i4|S255|s72
Upgrade|UpgradeCode|VersionMin|VersionMax|Language|Attributes
$upgrade||$Version||0||OLDER
$upgrade|$Version|||258||SAMEORNEWER
"@
    Table LaunchCondition @'
Condition|Description
s255|l255
LaunchCondition|Condition
NOT ALLUSERS|Install Workset only for the current user.
Installed OR NOT SAMEORNEWER|This version of Workset or a newer one is already installed.
'@
    Table Directory @'
Directory|Directory_Parent|DefaultDir
s72|S72|l255
Directory|Directory
TARGETDIR||SourceDir
LocalAppDataFolder|TARGETDIR|.
Programs|LocalAppDataFolder|Programs
INSTALLDIR|Programs|Workset
ProgramMenuFolder|TARGETDIR|.
'@
    Table Component @'
Component|ComponentId|Directory_|Attributes|Condition|KeyPath
s72|S38|s72|i2|S255|S72
Component|Component
App|{593A1A79-466A-4653-86A3-425748E1A680}|INSTALLDIR|260||UserKey
'@
    Table Registry @"
Registry|Root|Key|Name|Value|Component_
s72|i2|l255|L255|L0|s72
Registry|Registry
UserKey|1|Software\Workset|InstalledVersion|$Version|App
"@
    Table Feature @'
Feature|Feature_Parent|Title|Description|Display|Level|Directory_|Attributes
s38|S38|L64|L255|I2|i2|S72|i2
Feature|Feature
Main||Workset||1|1|INSTALLDIR|8
'@
    Table FeatureComponents @'
Feature_|Component_
s38|s72
FeatureComponents|Feature_|Component_
Main|App
'@
    Table File @"
File|Component_|FileName|FileSize|Version|Language|Attributes|Sequence
s72|s72|l255|i4|S72|S20|I2|i2
File|File
workset.exe|App|workset.exe|$($app.Length)|$Version.0||512|1
"@
    Table Media @'
DiskId|LastSequence|DiskPrompt|Cabinet|VolumeLabel|Source
i2|i2|L64|S255|S32|S72
Media|DiskId
1|1||#payload.cab||
'@
    Table Shortcut @'
Shortcut|Directory_|Name|Component_|Target|Arguments|Description|Hotkey|Icon_|IconIndex|ShowCmd|WkDir
s72|s72|l128|s72|s72|S255|L255|I2|S72|I2|I2|S72
Shortcut|Shortcut
Workset|ProgramMenuFolder|Workset|App|[#workset.exe]||Workset||||1|INSTALLDIR
'@
    Table RemoveFile @'
FileKey|Component_|FileName|DirProperty|InstallMode
s72|s72|L255|s72|i2
RemoveFile|FileKey
EmptyFolder|App||INSTALLDIR|2
ProgramsFolder|App||Programs|2
'@
    Table InstallExecuteSequence @'
Action|Condition|Sequence
s72|S255|I2
InstallExecuteSequence|Action
FindRelatedProducts||25
LaunchConditions||100
CostInitialize||800
FileCost||900
CostFinalize||1000
InstallValidate||1400
InstallInitialize||1500
RemoveExistingProducts|OLDER|1550
ProcessComponents||1600
UnpublishFeatures||1800
RemoveRegistryValues||2600
RemoveShortcuts||3200
RemoveFiles||3500
InstallFiles||4000
CreateShortcuts||4500
WriteRegistryValues||5000
RegisterUser||6000
RegisterProduct||6100
PublishFeatures||6300
PublishProduct||6400
InstallFinalize||6600
'@
}

try {
    $source = Join-Path $stage.FullName 'workset.exe'
    $cab = Join-Path $stage.FullName 'payload.cab'
    Copy-Item -LiteralPath $app.FullName -Destination $source
    & "$env:SystemRoot\System32\makecab.exe" $source $cab | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'makecab failed' }
    $view = $record = $summary = $null
    $db = $installer.OpenDatabase($package, 3) # msiOpenDatabaseModeCreate
    try {
        $summary = $db.SummaryInformation(10)
        Write-Tables
        $view = $db.OpenView('INSERT INTO `_Streams` (`Name`, `Data`) VALUES (?, ?)')
        $record = $installer.CreateRecord(2)
        $record.StringData(1) = 'payload.cab'
        $record.SetStream(2, $cab)
        $view.Execute($record)
        $view.Close()
        $db.Commit()
    } finally {
        foreach ($obj in $view, $record, $summary, $db) {
            if ($obj) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($obj) }
        }
    }
    & "$PSScriptRoot\test-msi.ps1" -Exe $app.FullName -Package $package -Version $Version
    [IO.File]::Move($package, $dest)
} finally {
    Remove-Item -LiteralPath $stage.FullName -Recurse -Force
}
