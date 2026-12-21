# Read-only UI Automation smoke check. Close only the Workset instance created here.
param([string]$ExePath = "$PSScriptRoot/target/release/workset.exe", [switch]$Diagnose)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$p = Start-Process -FilePath (Resolve-Path -LiteralPath $ExePath) -PassThru
try {
    $deadline = (Get-Date).AddSeconds(25)
    do {
        Start-Sleep -Milliseconds 500
        $p.Refresh()
        if ($p.HasExited) { throw 'Workset exited early' }
        if ($p.MainWindowHandle -eq 0) { continue }
        $win = [Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
        $names = $win.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }
        $ram = @($names -match 'GiB / ')
        $cpu = @($names -match '^\d+\.\d+%$')
        $rows = @($names -match 'PID [0-9]+')
        $ok = $ram.Count -and $cpu.Count -and $rows.Count -and ($names -contains 'Review plan') -and ($names -match '^Diagnose') -and ($names -match '^Commit [0-9]')
    } until ($ok -or (Get-Date) -gt $deadline)
    if (!$ok) { throw 'Expected real RAM, CPU, PID entries and Review plan in Workset' }
    "Live WebView: $($ram[0]), CPU $($cpu[0]), $($rows.Count) accessible PID labels"
    if ($Diagnose) {
        $scope = [Windows.Automation.TreeScope]::Descendants
        $buttons = $win.FindAll($scope, [Windows.Automation.Condition]::TrueCondition)
        $run = $buttons | Where-Object { $_.Current.Name -match '^Diagnose . 60s$' } | Select-Object -First 1
        if (!$run) { throw 'Diagnosis control missing' }
        $run.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $until = (Get-Date).AddSeconds(85)
        do {
            Start-Sleep -Seconds 3
            $result = @($win.FindAll($scope, [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Where-Object { $_ -match '^\d+ samples . Average CPU' })
        } until ($result.Count -or (Get-Date) -gt $until)
        if (!$result.Count) { throw 'No continuous diagnosis result' }
        $result[0]
    }
} finally {
    if (!$p.HasExited) {
        [void]$p.CloseMainWindow()
        if (!$p.WaitForExit(5000)) { throw 'Workset did not exit normally' }
    }
}
