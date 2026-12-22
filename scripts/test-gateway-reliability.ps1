# Real, disposable Windows worker and controller processes. Never touches the registered task.
[CmdletBinding()]
param([switch]$Defaults,[switch]$LateBuild,[string]$ChromeProxy = "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome_proxy.exe")
$ErrorActionPreference = 'Stop'
if (![IO.File]::Exists($ChromeProxy)) { throw 'Supply an installed chrome_proxy.exe to model its shortcut.' }
$install = Join-Path $PSScriptRoot 'install-windows-launcher.ps1'
$upgrade = Join-Path $PSScriptRoot 'update-windows-launcher.ps1'
. $install -LoadSupportOnly
Initialize-InstallerPaths
$fixture = [GraphGoblin.Installation.Paths]::CreatePrivateStage((Join-Path $env:TEMP ('gg-watch-' + [guid]::NewGuid().ToString('N'))))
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
    $base.StartupTimeoutSeconds=120
    if($LateBuild){
        # The built API resolves its workspace packages from this checkout, so the fixture links
        # apps\api with a junction, removed in finally. After a killed run, remove that junction on
        # its own before deleting the fixture: a recursive delete that follows it would delete the
        # checkout's apps\api.
        $checkout=Join-Path $fixture.Path 'checkout'
        $web=Join-Path $checkout 'apps\web\dist'
        $null=[IO.Directory]::CreateDirectory($web)
        $api=Join-Path $checkout 'apps\api'
        $null=New-Item -Path $api -ItemType Junction -Target (Join-Path $repository 'apps\api')
        Copy-Item -LiteralPath (Join-Path $repository 'apps\web\dist\assets') -Destination $web -Recurse
        Copy-Item -LiteralPath (Join-Path $repository 'apps\web\dist\index.html') -Destination $web
        $launcherSource=Join-Path $checkout 'apps\windows-launcher'
        $null=[IO.Directory]::CreateDirectory($launcherSource)
        Copy-Item -LiteralPath (Join-Path $repository 'apps\windows-launcher\Launcher.cs') -Destination $launcherSource
        $base.RepoPath=$checkout
    }
    & $install @sandbox @base | Out-Null
    $guard=Join-Path $mockHome 'service\GraphGoblinGuard.exe'
    $controller=Join-Path $PSScriptRoot 'gateway.ps1'
    function Invoke-Guard([string]$Operation) { & $controller -Action $Operation -InstallDir $mockHome }
    function New-GuardProcess { Start-Process -FilePath $guard -ArgumentList 'watch' -WindowStyle Hidden -PassThru }
    function Wait-Healthy([int]$Except = 0) {
        $until=[datetime]::UtcNow.AddSeconds(120)
        do {
            Start-Sleep -Milliseconds 500
            $record=Invoke-Guard Probe
            if ($record.code -in 'ready','busy','dependency' -and $record.pid -gt 0 -and $record.pid -ne $Except) {return $record}
        } while ([datetime]::UtcNow -lt $until)
        throw "Recovery deadline expired with last code $($record.code)."
    }
    function Confirm-Stopped {
        $until=[datetime]::UtcNow.AddSeconds(30)
        do {
            $test=Invoke-Guard Probe
            if ($test.code -eq 'absent') {return}
            Start-Sleep -Seconds 1
        } while ([datetime]::UtcNow -lt $until)
        throw 'The disposable gateway did not release its store.'
    }
    function Stop-FixtureGuard($Process) {
        if ($Process.HasExited) { return }
        Assert-Result ($Process.Path -eq $guard) 'Guard handle mismatch'
        $Process.Kill()
        Assert-Result ($Process.WaitForExit(5000)) 'Fixture guard remained alive'
    }
    function Invoke-FixtureCrash($Record) {
        $observed=Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
        Assert-Result ($observed.DataDir -eq $mockData -and $mockData -eq (Join-Path $fixture.Path 'data') -and $observed.Port -eq $unusedPort) 'Wrong fixture'
        $process=Get-Process -Id $Record.pid
        $null=$process.Handle
        Assert-Result ($process.Path -eq $NodePath -and (Invoke-Guard Probe).pid -eq $Record.pid -and $Record.safe) 'Wrong disposable process'
        $birth=(Get-CimInstance Win32_Process -Filter "ProcessId=$($Record.pid)").CreationDate.ToFileTimeUtc()
        foreach ($name in 'graphgoblin.lock','graphgoblin.db.graphgoblin.lock') {
            $lease=Get-Content -LiteralPath (Join-Path $mockData $name) -Raw|ConvertFrom-Json
            Assert-Result ($lease.pid -eq $process.Id -and $lease.windowsCreationTime -eq [string]$birth) 'Foreign fixture lease'
        }
        $process.Kill()
        Assert-Result ($process.WaitForExit(5000)) 'Fixture process was not reaped'
    }
    $fixtureAdapter=Join-Path $fixture.Path 'adapter.py'
    $stateFile=Join-Path $fixture.Path 'in.txt'
    $receipt=Join-Path $fixture.Path 'out.txt'
    [IO.File]::WriteAllText($fixtureAdapter,@'
import json,sys,pathlib
p=pathlib.Path(__file__).parent
mode=(p/'in.txt').read_text().strip()
if sys.argv[1:]==['--status']:
    ok=mode=='ready'
    print(json.dumps(dict(ok=ok,actionable=not ok,state='Waiting' if ok else 'Blocked',code={'offline':'aidlc-ledger','changed':'aidlc-controller','ready':'aidlc-waiting'}[mode])))
    sys.exit(0 if ok else 1)
data=json.load(sys.stdin)
assert set(data)==set('id code startedAt updatedAt attempts state actionable'.split())
with (p/'out.txt').open('a') as log:log.write(json.dumps(data)+'\n')
print(json.dumps(dict(ok=mode!='offline',action='unavailable' if mode=='offline' else 'resolved' if mode=='ready' else 'updated')))
sys.exit(1 if mode=='offline' else 0)
'@)
    [IO.File]::WriteAllText($stateFile,'ready')
    $report=[ordered]@{disposable=$true;testNotifications=$false;registration=$false}
    $timing=if ($Defaults){@{}}else{@{CheckSeconds=2;Misses=2;BackoffSeconds=@(1,2,4,8);WindowSeconds=90}}
    $report.defaultPolicy=[bool]$Defaults
    $null=& $controller -Action Install -InstallDir $mockHome -NoNotifications -Adapter $fixtureAdapter -Python (Get-Command python.exe).Source @timing
    if ($LateBuild) {
        # Boot a genuine direct gateway before index.html exists. It registers
        # no app routes. Publish a complete build later, without touching source.
        $executable=(Get-Command node.exe).Source
        $psi=[Diagnostics.ProcessStartInfo]::new($executable,'apps/api/dist/main.js')
        $psi.UseShellExecute=$false
        $psi.CreateNoWindow=$true
        $psi.WorkingDirectory=$checkout
        $psi.RedirectStandardOutput=$true
        $psi.RedirectStandardError=$true
        foreach($key in @($psi.EnvironmentVariables.Keys)){if($key -like 'GG_*'){$psi.EnvironmentVariables.Remove($key)}}
        $psi.EnvironmentVariables['GG_DATA_DIR']=$mockData
        $psi.EnvironmentVariables['GG_HOST']='127.0.0.1'
        $psi.EnvironmentVariables['GG_PORT']=[string]$unusedPort
        $psi.EnvironmentVariables['GG_WEB_DIST']=$web
        $psi.EnvironmentVariables['GG_LOG_LEVEL']='warn'
        [IO.File]::Delete((Join-Path $web 'index.html'))
        $direct=[Diagnostics.Process]::Start($psi)
        $null=$direct.StandardOutput.ReadToEndAsync()
        $null=$direct.StandardError.ReadToEndAsync()
        $until=[datetime]::UtcNow.AddSeconds(65)
        do {
            Start-Sleep -Milliseconds 700
            $unhealthy=Invoke-Guard Probe
            if($direct.HasExited){throw 'Direct fixture exited early.'}
        }while(!$unhealthy.safe -and [datetime]::UtcNow -lt $until)
        Assert-Result ($unhealthy.pid -eq $direct.Id -and $unhealthy.code -eq 'web-unavailable' -and $unhealthy.safe) "Missing app caused wrong state $($unhealthy.code)"
        $watcher=New-GuardProcess
        Start-Sleep -Seconds 8
        $missing=Invoke-Guard Status
        Assert-Result (!$direct.HasExited -and $missing.record.attempts.Count -eq 0) 'A missing build caused a drain'
        Copy-Item -LiteralPath (Join-Path $repository 'apps\web\dist\index.html') -Destination $web
        Assert-Result ($direct.WaitForExit(50000) -and $direct.ExitCode -eq 0) 'Expected conditional graceful drain did not complete'
        $replacement=Wait-Healthy $direct.Id
        Start-Sleep -Seconds 6
        $after=Invoke-Guard Status
        Assert-Result ($after.record.attempts.Count -eq 2 -and $after.record.history.Count -eq 1 -and $after.live.pid -eq $replacement.pid) 'More than one repair or restart'
        $verified=& $upgrade @sandbox -Action Verify
        Assert-Result ($verified.Assets.Count -ge 3) 'Expected verified HTML, JavaScript and stylesheet'
        $report.noBuildNoDrain=$true
        $report.repairedLateBuild=$true
        $report.gracefulExit=$direct.ExitCode
        $report.drains=1
        $report.launches=1
        $report.assetCount=$verified.Assets.Count
        $report|ConvertTo-Json
        return
    }
    $clock=[diagnostics.stopwatch]::StartNew()
    $concurrent=1..4|ForEach-Object {Start-Process -FilePath $exePath -ArgumentList '--ensure-gateway' -WindowStyle Hidden -PassThru}
    foreach ($child in $concurrent){Assert-Result ($child.WaitForExit(120000) -and $child.ExitCode -eq 0) 'Concurrent start failed'}
    $first=Wait-Healthy
    $report.coldSeconds=[math]::Round($clock.Elapsed.TotalSeconds,2)
    $report.concurrent=4
    $report.firstObservation=$first.code
    # A corrupt status record must not keep the watcher from starting.
    $healthFile=Join-Path $mockHome 'service\health.json'
    [IO.File]::WriteAllText($healthFile,'{"version":')
    $watcher=New-GuardProcess
    Start-Sleep -Seconds 4
    Assert-Result (!$watcher.HasExited -and [IO.File]::Exists("$healthFile.invalid") -and ([IO.File]::ReadAllText($healthFile)|ConvertFrom-Json).version -eq 1) 'A corrupt status record stopped the watcher'
    $watchLog=[IO.File]::ReadAllText((Join-Path $mockHome 'service\watcher.log'))
    Assert-Result ($watchLog -match 'health-replaced' -and $watchLog -match 'watch-start') 'The replaced record was not logged'
    $report.corruptRecordReplaced=$true
    $other=New-GuardProcess
    Assert-Result ($other.WaitForExit(7000) -and !$watcher.HasExited) 'A second watcher remained active'
    $report.singleWatcher=$true
    $clock.Restart()
    Invoke-FixtureCrash $first
    $next=Wait-Healthy $first.pid
    $report.recoverySeconds=[math]::Round($clock.Elapsed.TotalSeconds,2)
    $report.staleLocksRecovered=$true
    Assert-Result ($report.recoverySeconds -lt 120) "Recovery exceeded the ordinary crash target"
    if ($Defaults) {Start-Sleep -Seconds 18} else {Start-Sleep -Seconds 4}
    $current=Invoke-Guard Status
    Assert-Result ($current.record.attempts.Count -eq 1 -and $current.record.history.Count -eq 1) 'Incorrect incident history'
    $report.historyCount=$current.record.history.Count
    Stop-FixtureGuard $watcher
    $watcher=New-GuardProcess
    Start-Sleep -Seconds 5
    Assert-Result ((Invoke-Guard Probe).pid -eq $next.pid) 'Watcher restart replaced the gateway'
    $report.watcherCrashSurvived=$true
    Stop-FixtureGuard $watcher
    # The adapter runs once four checks or one minute have passed, whichever is shorter. A Blocked
    # result opens or changes an incident only after the configured misses, all observed by the
    # running watcher.
    $period=if ($Defaults) {60} else {8}
    foreach($status in 'offline','changed','ready') {
        [IO.File]::WriteAllText($stateFile,$status)
        $written=if ([IO.File]::Exists($receipt)) {@([IO.File]::ReadAllLines($receipt)).Count} else {0}
        $watcher=New-GuardProcess
        Start-Sleep -Seconds 5
        if ($status -ne 'ready') {
            $initial=Invoke-Guard Status
            $count=if ([IO.File]::Exists($receipt)) {@([IO.File]::ReadAllLines($receipt)).Count} else {0}
            Assert-Result ($count -eq $written -and ($status -ne 'offline' -or !$initial.record.external)) "The first check after a watcher start acted on $status"
        }
        $until=[datetime]::UtcNow.AddSeconds($period*4+30)
        do {
            $seen=Invoke-Guard Status
            $done=switch ($status) {
                'offline' {$seen.record.external.fallback -and $seen.record.external.delivery -eq 'pending'}
                'changed' {$seen.record.external.delivery -eq 'primary'}
                'ready' {!$seen.record.external -and !$seen.record.closures.Count}
            }
            if (!$done) {Start-Sleep -Seconds 1}
        } until ($done -or [datetime]::UtcNow -ge $until)
        Assert-Result $done "Adapter state $status was not reconciled"
        Stop-FixtureGuard $watcher
    }
    $report.firstCheckObservedOnly=$true
    $events=@(Get-Content $receipt|ForEach-Object {$_|ConvertFrom-Json})
    Assert-Result ($events.Count -eq 3 -and @($events.id|Select-Object -Unique).Count -eq 1 -and
        $events[0].code -eq 'aidlc-ledger' -and $events[1].code -eq 'aidlc-controller' -and $events[2].state -eq 'Healthy') 'Duplicate or incorrect adapter writes'
    $report.adapterProcessEvents=$events.Count
    $report.singleEpisode=$true
    $watcher=New-GuardProcess
    Invoke-Guard Stop
    Confirm-Stopped
    Stop-FixtureGuard $watcher
    $watcher=New-GuardProcess
    Start-Sleep -Seconds 6
    $hold=Invoke-Guard Status
    Assert-Result ($hold.hold -eq 'stopped' -and $hold.live.code -eq 'absent') 'A deliberate stop was lost'
    $report.stopAcrossWatcher=$true
    Invoke-Guard Disable
    Invoke-Guard Start
    $manual=Wait-Healthy
    Assert-Result ((Invoke-Guard Status).hold -eq 'disabled') 'Manual start enabled automatic startup'
    Invoke-Guard Drain
    Confirm-Stopped
    Stop-FixtureGuard $watcher
    # An update retires the watcher for its swap and removes only the marker it wrote.
    $retireFile=Join-Path $mockHome 'service\retire'
    Invoke-Guard Retire
    $null=Invoke-Guard Install
    Assert-Result ([IO.File]::Exists($retireFile)) 'An update removed the operator''s retire marker'
    [IO.File]::Delete($retireFile)
    $null=Invoke-Guard Install
    Assert-Result (![IO.File]::Exists($retireFile)) 'An update left its own retire marker'
    $report.retireAcrossUpdate=$true
    $watcher=New-GuardProcess
    Start-Sleep -Seconds 5
    $disabled=Invoke-Guard Status
    Assert-Result ($disabled.hold -eq 'disabled' -and $disabled.live.code -eq 'absent') 'Disable was lost during upgrade'
    $report.disableAcrossUpdate=$true
    Invoke-Guard Maintenance
    Invoke-Guard Enable
    $refused=Invoke-InstallerProcess $exePath @('--ensure-gateway') 15
    Assert-Result ($refused.Code -ne 0 -and (Invoke-Guard Status).hold -eq 'maintenance') 'Maintenance leaked a startup'
    $report.maintenanceFenced=$true
    $testFile=Join-Path $mockData 'graphgoblin.lock'
    $owner=Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
    $row=@{pid=$PID;startedAt=[datetime]::UtcNow.ToString('o');windowsCreationTime=$owner.CreationDate.ToFileTimeUtc().ToString();token=[guid]::NewGuid().ToString()}
    [io.file]::WriteAllText($testFile,($row|ConvertTo-Json -Compress))
    Assert-Result ((Invoke-Guard Probe).code -eq 'store-held') 'Same-store live PID not held'
    $row.windowsCreationTime=([long]$row.windowsCreationTime-10000000).ToString()
    [io.file]::WriteAllText($testFile,($row|ConvertTo-Json -Compress))
    Assert-Result ((Invoke-Guard Probe).code -eq 'absent') 'Recycled PID stayed held'
    $report.activeAndRecycledPid=$true
    Invoke-Guard Resume
    $new=Wait-Healthy
    Assert-Result ($new.safe) 'New instance remained busy'
    $report.manualStartAndMaintenanceRecovery=$true
    Invoke-Guard Stop
    Confirm-Stopped
    $foreign=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$unusedPort)
    $foreign.Start()
    try {
        $task=$foreign.AcceptTcpClientAsync()
        $probe=Start-Process -FilePath $guard -ArgumentList 'probe' -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $fixture.Path 'probe.txt')
        Assert-Result ($task.Wait(5000)) 'Foreign port was not observed'
        $foreignPeer=$task.Result
        $payload=[Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK"+[char]13+[char]10+"Content-Length: 2"+[char]13+[char]10+[char]13+[char]10+"{}")
        $foreignPeer.GetStream().Write($payload,0,$payload.Length)
        Assert-Result ($probe.WaitForExit(5000)) 'Foreign port probe did not return'
        $foreignPeer.Close()
        Assert-Result ((Get-Content (Join-Path $fixture.Path 'probe.txt') -Raw|ConvertFrom-Json).code -eq 'foreign-listener') 'Foreign listener mistaken for local gateway'
        Assert-Result ((Invoke-Guard Probe).code -eq 'hung') 'Silent listener mistaken for absence'
        $report.foreignAndHung=$true
    } finally {$foreign.Stop()}
    $report|ConvertTo-Json -Depth 4
} finally {
    if ($watcher -and !$watcher.HasExited) {
        Invoke-Guard Retire
        $null=$watcher.WaitForExit(7000)
    }
    if ($guard -and (Test-Path -LiteralPath $guard)) {
        $last=Invoke-Guard Probe
        if ($last.safe -and $last.pid -gt 0) {Invoke-Guard Stop}
    }
    if($LateBuild -and $api -and [IO.Directory]::Exists($api) -and (Get-Item -LiteralPath $api).LinkType -eq 'Junction' -and
        $api -eq (Join-Path $fixture.Path 'checkout\apps\api')){[IO.Directory]::Delete($api,$false)}
    # Preserve only this disposable fixture for failure analysis in the user's temp area.
}
