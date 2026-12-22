# Run with Windows PowerShell: .\benchmark.ps1
# Cold WebView2 profile; window detection measures neither first paint nor usability.
param([string]$ExePath = "$PSScriptRoot/target/release/workset.exe", [ValidateRange(15,7200)][int]$Duration = 15, [switch]$Minimized)
$ErrorActionPreference = 'Stop'
$exe = (Get-Item -LiteralPath $ExePath).FullName
$profileDir = Join-Path ([IO.Path]::GetTempPath()) ('workset-bench-' + [guid]::NewGuid())
$start = [Diagnostics.ProcessStartInfo]::new($exe)
$start.UseShellExecute = $false
$start.WorkingDirectory = $PSScriptRoot
$start.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] = $profileDir
$start.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--disable-background-networking --host-resolver-rules="MAP * ~NOTFOUND"'

function Get-TreeSample($app) {
    $rows = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$($app.Id) OR Name='msedgewebview2.exe'" `
        -Property ProcessId, ParentProcessId, CreationDate, WorkingSetSize, PrivatePageCount, KernelModeTime, UserModeTime
    $root = $rows | Where-Object ProcessId -eq $app.Id
    if ($app.HasExited -or !$root) { throw 'Benchmark host exited during sampling.' }
    $tree = @{$root.ProcessId = $root}
    do {
        $before = $tree.Count
        foreach ($row in $rows) {
            $parent = $tree[$row.ParentProcessId]
            if ($parent -and $row.CreationDate -ge $parent.CreationDate) { $tree[$row.ProcessId] = $row }
        }
    } until ($tree.Count -eq $before)
    $tree.Values
}

$app = $null
try {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $app = [Diagnostics.Process]::Start($start)
    while ($app.MainWindowHandle -eq [IntPtr]::Zero) {
        if ($app.HasExited -or $clock.Elapsed.TotalSeconds -gt 20) { throw 'No benchmark window.' }
        Start-Sleep -Milliseconds 20
        $app.Refresh()
    }
    $windowMs = $clock.ElapsedMilliseconds
    Start-Sleep -Seconds 2
    if ($Minimized) {
        Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
        $deadline = (Get-Date).AddSeconds(20)
        $window = $null
        do {
            $app.Refresh()
            if ($app.HasExited) { throw 'Benchmark exited before minimizing.' }
            if ($app.MainWindowHandle -ne [IntPtr]::Zero -and $app.MainWindowTitle -eq 'Workset') {
                $element = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
                if ($element.TryGetCurrentPattern([Windows.Automation.WindowPattern]::Pattern, [ref]$window)) { break }
            }
            Start-Sleep -Milliseconds 250
        } until ((Get-Date) -gt $deadline)
        if (!$window) { throw 'Workset window does not support minimizing.' }
        $window.SetWindowVisualState([Windows.Automation.WindowVisualState]::Minimized)
        Start-Sleep -Seconds 2
    }
    $cores = [Environment]::ProcessorCount
    $last = @{}
    $cpuTicks = $ws = $private = $samples = 0L
    do {
        if ($samples) { Start-Sleep -Milliseconds 1000 }
        $tree = @(Get-TreeSample $app)
        if ($tree.Count -lt 2) { throw 'No descendant WebView2 processes; refusing host-only result.' }
        if (!$samples) { $clock.Restart() }
        $seconds = $clock.Elapsed.TotalSeconds
        foreach ($p in $tree) {
            # ponytail: sampling misses CPU between last sighting and exit; use ETW for churn.
            $key = "$($p.ProcessId):$($p.CreationDate.Ticks)"
            $ticks = [long]$p.KernelModeTime + [long]$p.UserModeTime
            if ($samples) { $cpuTicks += $ticks - $last[$key] }
            $last[$key] = $ticks
            $ws += [long]$p.WorkingSetSize
            $private += [long]$p.PrivatePageCount
        }
        if ($Minimized -and $window.Current.WindowVisualState -ne [Windows.Automation.WindowVisualState]::Minimized) { throw 'Test window was restored during measurement.' }
        $currentPrivate = ($tree | Measure-Object -Property PrivatePageCount -Sum).Sum
        if (!$samples) { $firstPrivate = $currentPrivate }
        $samples++
    } until ($seconds -ge $Duration)
    [pscustomobject]@{
        Minimized = $Minimized.IsPresent
        PrivateChangeMiB = [math]::Round(($currentPrivate - $firstPrivate) / 1MB, 2)
        WindowMs = $windowMs
        Seconds = [math]::Round($seconds, 3)
        Samples = $samples
        LogicalProcessors = $cores
        WebView2Count = $tree.Count - 1
        CpuPercent = [math]::Round(100 * $cpuTicks / [TimeSpan]::TicksPerSecond / $seconds / $cores, 3)
        MeanWorkingSetMiB = [math]::Round($ws / $samples / 1MB, 2)
        MeanPrivateMiB = [math]::Round($private / $samples / 1MB, 2)
        Note = 'Summed working sets can double-count shared pages. Private bytes measure commit, not resident RAM.'
    }
} finally {
    if ($app -and !$app.HasExited) {
        # MainWindowHandle can name Tao's hidden event window while minimized; restore first.
        if ($window) { $window.SetWindowVisualState([Windows.Automation.WindowVisualState]::Normal); Start-Sleep -Seconds 1 }
        $app.Refresh()
        if (!$app.CloseMainWindow() -or !$app.WaitForExit(5000)) { throw 'Benchmark window did not close gracefully.' }
    }
    if ($app) { $app.Dispose() }
    # The private browser process may release its cache slightly after the host exits.
    for ($i = 0; [IO.Directory]::Exists($profileDir); $i++) {
        try { [IO.Directory]::Delete($profileDir, $true) }
        catch [IO.IOException], [UnauthorizedAccessException] {
            if ($i -ge 20) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}
