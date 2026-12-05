param(
    [Parameter(Mandatory)][string]$NodeRuntime,
    [Parameter(Mandatory)][string]$RepoRoot,
    [string]$ScriptName = 'lightweight-controls.mjs'
)
$ErrorActionPreference = 'Stop'
$qaRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$privateHome = Join-Path $qaRoot 'private-home'
$privateTemp = Join-Path $qaRoot 'private-temp'
New-Item -ItemType Directory -Force -Path $privateHome,$privateTemp | Out-Null
$info = [Diagnostics.ProcessStartInfo]::new()
$info.FileName = Join-Path $NodeRuntime 'node.exe'
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$info.WorkingDirectory = $qaRoot
$info.Environment.Clear()
$allowed = @{
    SystemRoot = 'C:\Windows'
    WINDIR = 'C:\Windows'
    ComSpec = 'C:\Windows\System32\cmd.exe'
    OS = 'Windows_NT'
    SystemDrive = 'C:'
    PATH = "$NodeRuntime;C:\nvm4w\nodejs;C:\Program Files\Git\cmd;C:\Windows\System32;C:\Windows;C:\Windows\System32\WindowsPowerShell\v1.0"
    PATHEXT = '.COM;.EXE;.BAT;.CMD'
    USERPROFILE = $privateHome
    HOME = $privateHome
    APPDATA = (Join-Path $privateHome 'AppData/Roaming')
    LOCALAPPDATA = (Join-Path $privateHome 'AppData/Local')
    TEMP = $privateTemp
    TMP = $privateTemp
    PROCESSOR_ARCHITECTURE = 'AMD64'
    NUMBER_OF_PROCESSORS = '1'
}
New-Item -ItemType Directory -Force -Path $allowed.APPDATA,$allowed.LOCALAPPDATA | Out-Null
foreach ($entry in $allowed.GetEnumerator()) { $info.Environment[$entry.Key] = $entry.Value.Replace('/', '\') }
$info.ArgumentList.Add((Join-Path $qaRoot $ScriptName))
$info.ArgumentList.Add($RepoRoot)
$process = [Diagnostics.Process]::Start($info)
$stdout = $process.StandardOutput.ReadToEndAsync()
$stderr = $process.StandardError.ReadToEndAsync()
$process.WaitForExit()
Write-Output $stdout.Result
if ($stderr.Result) { Write-Output $stderr.Result }
exit $process.ExitCode
