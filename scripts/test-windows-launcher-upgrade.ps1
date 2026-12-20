# Disposable enrollment and rollback. Never invoke the Chrome PWA or a gateway.
[CmdletBinding()]
param([string]$ChromeProxy = "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome_proxy.exe")
$ErrorActionPreference = 'Stop'
if (![IO.File]::Exists($ChromeProxy)) { throw 'Supply an installed chrome_proxy.exe to model its shortcut.' }
$install = Join-Path $PSScriptRoot 'install-windows-launcher.ps1'
$upgrade = Join-Path $PSScriptRoot 'update-windows-launcher.ps1'
. $install -LoadSupportOnly
Initialize-InstallerPaths
$fixture = [GraphGoblin.Installation.Paths]::CreatePrivateStage((Join-Path $env:TEMP ('gg-up-' + [guid]::NewGuid().ToString('N'))))
$mockHome = Join-Path $fixture.Path 'launcher'
$mockData = Join-Path $fixture.Path 'data'
$source = Join-Path $fixture.Path 'source.lnk'
$newBinary = Join-Path $fixture.Path 'stamp.exe'
$exePath = Join-Path $mockHome 'GraphGoblin.exe'
$settingsFile = "$exePath.json"
$repository = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
function Assert-Result($Value,[string]$Reason) {
    if (!$Value) { throw "Failed update test. $Reason" }
}
function Assert-Refusal([scriptblock]$Block,[string]$Message) {
    try { & $Block | Out-Null }
    catch { if ($_.Exception.Message -notmatch $Message) { throw }; return }
    throw "An invalid transition succeeded ($Message)."
}
try {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $unusedPort = $listener.LocalEndpoint.Port
    $listener.Stop()
    $null = [IO.Directory]::CreateDirectory($mockData)
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $built = Invoke-InstallerProcess $compiler @('/nologo','/target:winexe','/optimize+','/platform:x64','/reference:System.Windows.Forms.dll','/reference:System.Web.Extensions.dll',"/out:$newBinary",(Join-Path $repository 'apps\windows-launcher\Launcher.cs')) 30
    Assert-Result ($built.Code -eq 0) 'Disposable launcher failed compilation.'
    $app = (Invoke-InstallerProcess $newBinary @('--expected-app-id',[string]$unusedPort) 15).Stdout.Trim()
    $stamp = @{ Repo = $repository; DataDir=$mockData; Port=$unusedPort; Node=$NodePath; ChromeProxy=$ChromeProxy
        ChromeProfile='Default'; ChromeAppId=$app; PwaAppUserModelId='Chrome.Mock'; LauncherAppUserModelId='GraphGoblin.Test'
        StartupTimeoutSeconds=60; WindowTimeoutSeconds=30; Environment=@{} }
    [IO.File]::WriteAllText("$newBinary.json",($stamp|ConvertTo-Json))
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($source)
    $link.TargetPath = $ChromeProxy
    $link.Arguments = "--profile-directory=Default --app-id=$app"
    $link.Save()
    $stamped = Invoke-InstallerProcess $newBinary @('--stamp-shortcut',$source,'--ensure-gateway') 10
    Assert-Result ($stamped.Code -eq 0) 'Mock profile could not be stamped.'
    $hash = Get-InstallerDigest $source
    $sandbox = @{InstallDir=$mockHome;PwaShortcut=$source}
    $base = @{NoShortcuts=$true;RepoPath=$repository;NodePath=$NodePath;Port=$unusedPort;DataDir=$mockData;WindowTimeoutSeconds=19;Environment=@{GG_LOG_LEVEL='warn'}}
    & $install @sandbox @base | Out-Null
    $enrolled = [IO.File]::ReadAllText($settingsFile)
    $legacy = $enrolled | ConvertFrom-Json
    $legacy.Enrollment.Version = 1
    $legacy.Enrollment.Launch = 'v1:' + ('a'*64)
    [IO.File]::WriteAllText($settingsFile,($legacy|ConvertTo-Json -Depth 6))
    $refused = Invoke-InstallerProcess $exePath @('--ensure-gateway') 15
    Assert-Result ($refused.Code -ne 0 -and $refused.Stderr.Contains('upgrade required')) 'v1 was not refused with upgrade guidance.'
    # An older enrollment is refused, never converted. The installer re-enrolls it deliberately.
    Assert-Refusal { & $upgrade @sandbox -Action Inspect } 'Unsupported launcher settings'
    [IO.File]::WriteAllText($settingsFile,$enrolled)
    $inspect = & $upgrade @sandbox -Action Inspect
    Assert-Result (!$inspect.UpgradeRequired -and !$inspect.Running -and $inspect.Version -eq 2) 'Incorrect current enrollment report.'
    Assert-Refusal { & $upgrade @sandbox -Action Apply } 'managed drain'
    # Simulate a previous launcher that has already refused and stays open in
    # this directory. The only process we start is this headless fixture.
    $stub=Join-Path $fixture.Path 'resident.cs'
    [IO.File]::WriteAllText($stub,@'
using System;
using System.IO;
using System.Threading;
class Waiting {
    static void Main() {
        File.WriteAllText("fixture-ready","ok");
        for(int i=0;i<1200&&!File.Exists("fixture-end");i++)Thread.Sleep(100);
    }
}
'@)
    $made=Invoke-InstallerProcess $compiler @('/nologo','/target:winexe',"/out:$exePath",$stub) 30
    Assert-Result ($made.Code -eq 0) 'Could not compile resident fixture'
    $oldHash=Get-InstallerDigest $exePath
    $resident=Start-Process -WindowStyle Hidden -FilePath $exePath -WorkingDirectory $mockHome -PassThru
    try {
        Start-Sleep -Seconds 1
        Assert-Result (Test-Path (Join-Path $mockHome 'fixture-ready')) 'Resident fixture did not start'
        Assert-Refusal { & $upgrade @sandbox -Action Apply -Offline } 'Finish the current launcher'
        $evt=@{outcome='refused';pid=$resident.Id;stage='gateway';time=[datetime]::UtcNow.ToString('o');code='helper-invalid';config=$settingsFile}
        # An elevated runner's launcher leaves launcher.log owned by the Administrators group, which
        # the installer never adopts (#687). Model the owner's unelevated launcher: a private log
        # owned by the current user, truncated in place for the resident's refusal record.
        $launcherLog=Join-Path $mockHome 'launcher.log'
        if ([IO.File]::Exists($launcherLog)) { [IO.File]::Delete($launcherLog) }
        $null=[GraphGoblin.Installation.Paths]::CreatePrivateFile($launcherLog)
        [IO.File]::WriteAllText($launcherLog,($evt|ConvertTo-Json -Compress))
        Start-Sleep -Seconds 11
        $first = & $upgrade @sandbox -Action Apply -Offline -StartupTimeoutSeconds 120
        $archive=Join-Path $mockHome "upgrade-$($first.Snapshot)\resident-image.previous"
        Assert-Result ($first.TerminalRefusal -and !$resident.HasExited -and (Get-InstallerDigest $archive) -ceq $oldHash) 'Mapped image was not preserved'
    } finally {
        [IO.File]::WriteAllText((Join-Path $mockHome 'fixture-end'),'ok')
        Assert-Result ($resident.WaitForExit(8000)) 'Fixture did not exit'
    }
    Assert-Result ($first.EnrollmentMatches -and $first.PreviousVersion -eq 2 -and $first.Version -eq 2) 'Deliberate update failed.'
    $second = & $upgrade @sandbox -Action Apply -Offline
    Assert-Result ($second.StartupTimeoutSeconds -eq 120) 'Update changed the custom startup allowance.'
    $rollback = & $upgrade @sandbox -Action Rollback -Offline -Snapshot $second.Snapshot
    Assert-Result (($rollback.PairSHA256 -join '/') -ceq ($first.PairSHA256 -join '/')) 'Rollback did not restore exact prior v2 pair.'
    $verified = & $upgrade @sandbox -Action Verify -Offline
    Assert-Result (!$verified.UpgradeRequired -and $verified.StoreUnchanged) 'Rollback verification failed.'
    $final = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
    Assert-Result ($final.Environment.GG_LOG_LEVEL -ceq 'warn' -and $final.WindowTimeoutSeconds -eq 19) 'User settings changed.'
    Assert-Result ((Get-InstallerDigest $source) -ceq $hash) 'Chrome PWA shortcut was modified.'
    $fault = {param($phase, $pair) if ($phase -eq 'published') { throw 'Disposable update postcondition failed.' }}
    Assert-Refusal { & $install @sandbox @base -VerifyUpgrade $fault } 'previous files were restored'
    $pair = & $upgrade @sandbox -Action Verify -Offline
    Assert-Result (($pair.PairSHA256 -join '/') -ceq ($first.PairSHA256 -join '/')) 'Interrupted update did not restore the pair.'
    Assert-Result (@(Get-ChildItem -LiteralPath $mockData -Force).Count -eq 0) 'A gateway or helper wrote to the disposable store.'
    [pscustomobject]@{residentRefusalArchived=$true;v1Refused=$true;v1UpdateRefused=$true;deliberateV2=$true;settingsPreserved=$true;shortcutsPreserved=$true
        startupTimeoutSeconds=$verified.StartupTimeoutSeconds;rollbackExact=$true;failedUpgradeRestored=$true;storeWrites=0}
} finally {
    $check = Get-InstallerPath $fixture.Path
    $tempRoot = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
    if ($check.Id -ceq $fixture.Id -and !$check.IsLink -and [IO.Path]::GetDirectoryName($check.Path) -ieq $tempRoot -and
        [IO.Path]::GetFileName($check.Path) -match '^gg-up-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $check.Path -Recurse -Force
    }
}
