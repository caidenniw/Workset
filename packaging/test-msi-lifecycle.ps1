# Disposable GitHub-hosted Windows VM only. Never launch the installed app.
param(
    [Parameter(Mandatory)][string]$Older,
    [Parameter(Mandatory)][string]$Current,
    [Parameter(Mandatory)][string]$CurrentExe,
    [Parameter(Mandatory)][version]$CurrentVersion
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:HOSTED_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'MSI lifecycle requires a GitHub-hosted Windows runner'
}
if ($CurrentVersion -le [version]'0.2.0') { throw 'Upgrade fixture must be older than candidate' }
$candidateHash = (Get-FileHash -LiteralPath $CurrentExe -Algorithm SHA256).Hash
$installer = New-Object -ComObject WindowsInstaller.Installer
$upgrade = '{905DD90A-FDF5-4BFC-B1DB-4EDF8E28E0E3}'
$folder = Join-Path $env:LOCALAPPDATA 'Programs\Workset'
$exe = Join-Path $folder 'workset.exe'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'Workset.lnk'
$key = 'HKCU:\Software\Workset'

function Assert-Clean {
    if (@($installer.RelatedProducts($upgrade)).Count -or (Test-Path -LiteralPath $folder,$link,$key) -contains $true) {
        throw 'Found Workset registration, folder, shortcut or registry key'
    }
}
function Assert-Installed([string]$version) {
    $products = @($installer.RelatedProducts($upgrade))
    if ($products.Count -ne 1 -or $installer.ProductInfo($products[0], 'VersionString') -ne $version -or
        (Get-ItemPropertyValue -LiteralPath $key -Name InstalledVersion) -ne $version -or
        (Get-Item -LiteralPath $exe).VersionInfo.FileVersion -notin $version, "$version.0" -or
        ($version -eq $CurrentVersion.ToString() -and (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $candidateHash) -or
        (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath -ne $exe) {
        throw "Expected only Workset $version with matching files, shortcut and registry"
    }
}
function Invoke-Msi($step, $package, $operation = '/i', $expected = 0) {
    $path = (Get-Item -LiteralPath $package).FullName
    $log = Join-Path $env:RUNNER_TEMP "$step.log"
    $process = Start-Process "$env:SystemRoot\System32\msiexec.exe" -Wait -PassThru -ArgumentList @(
        $operation, "`"$path`"", '/quiet', '/norestart', '/L*v', "`"$log`""
    )
    if ($process.ExitCode -ne $expected) { throw "$step returned $($process.ExitCode), expected $expected" }
    if ($expected -eq 1603 -and !(Select-String -LiteralPath $log -SimpleMatch -Quiet 'This version of Workset or a newer one is already installed.')) {
        throw 'Downgrade failed for an unexpected reason'
    }
}

Assert-Clean
Invoke-Msi install $Older
Assert-Installed '0.2.0'
Invoke-Msi upgrade $Current
Assert-Installed $CurrentVersion
Invoke-Msi downgrade $Older '/i' 1603
Assert-Installed $CurrentVersion
Invoke-Msi uninstall $Current '/x'
Assert-Clean
