# Controls are per-user, no password or elevated token. All actions are headless.
[CmdletBinding()]
param(
    [ValidateSet('Install','Register','ValidateTask','Inspect','Status','Start','Stop','Disable','Enable','Maintenance','Drain','Resume','Retire','Rollback','Probe')]
    [string]$Action='Status',
    [string]$InstallDir=(Join-Path $env:LOCALAPPDATA 'GraphGoblin\Launcher'),
    [string]$Adapter,
    [string]$Python,
    [switch]$NoNotifications,
    [ValidateRange(1,300)][int]$CheckSeconds=15,
    [ValidateRange(1,20)][int]$Misses=3,
    [ValidateRange(1,10)][int]$Limit=5,
    [ValidateRange(30,86400)][int]$WindowSeconds=900,
    [int[]]$BackoffSeconds=@(5,15,30,60,120)
)
$ErrorActionPreference='Stop'
$homeDir=[IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
$folder=Join-Path $homeDir 'service'
$launcher=Join-Path $homeDir 'GraphGoblin.exe'
$binary=Join-Path $folder 'GraphGoblinGuard.exe'
$configuration=Join-Path $folder 'settings.json'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$taskName='GraphGoblin Gateway '+$identity.User.Value
if ($env:OS -ne 'Windows_NT') { throw 'The Windows launcher is required.' }
if ($Action -in 'Register','ValidateTask','Inspect' -and $homeDir -ne (Join-Path $env:LOCALAPPDATA 'GraphGoblin\Launcher')) {
    throw 'Only the enrolled user installation may register a task.'
}
function Assert-ControlPath([string]$Path) {
    if ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Refusing a redirected management path.'
    }
}
function Test-LocalPrincipal([string]$Id) {
    if ($Id -eq $identity.User.Value) {return $true}
    try {return [Security.Principal.NTAccount]::new($Id).Translate([Security.Principal.SecurityIdentifier]).Value -eq $identity.User.Value}
    catch {return $false}
}
function Read-Task {
    $service=New-Object -ComObject Schedule.Service
    $service.Connect()
    $tasks=$service.GetFolder('\').GetTasks(1)
    $found=@($tasks|Where-Object {$_.Name -eq $taskName})
    if ($found.Count -eq 0) {return}
    if ($found.Count -ne 1) {throw 'More than one task occupies the expected slot.'}
    $def=$found[0].Definition
    if ($def.Actions.Count -ne 1 -or $def.Actions.Item(1).Path -ne $binary -or $def.Actions.Item(1).Arguments -ne 'watch' -or
        $def.Actions.Item(1).WorkingDirectory -ne $folder -or !(Test-LocalPrincipal $def.Principal.UserId) -or
        $def.Principal.LogonType -ne 3 -or $def.Principal.RunLevel -ne 0 -or $def.Triggers.Count -ne 1 -or
        $def.Triggers.Item(1).Type -ne 9 -or !(Test-LocalPrincipal $def.Triggers.Item(1).UserId)) {throw 'A different task owns this name.'}
    return $found[0]
}
function Invoke-Control([string]$Command) {
    foreach ($p in $folder,$binary,$configuration) {Assert-ControlPath $p}
    $info=[Diagnostics.ProcessStartInfo]::new($binary,$Command)
    $info.UseShellExecute=$false
    $info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true
    $info.RedirectStandardError=$true
    $info.WorkingDirectory=$folder
    $child=[Diagnostics.Process]::Start($info)
    try {
        $read=$child.StandardOutput.ReadToEndAsync()
        if (!$child.WaitForExit(600000)) {throw 'Controller still running. Inspect status before retrying.'}
        $value=$read.GetAwaiter().GetResult()
        if ($value) {$value|ConvertFrom-Json}
        if ($child.ExitCode -ne 0) {throw 'Controller refused the request. Verify ownership, active work and service settings.'}
    } finally {$child.Dispose()}
}
function Publish-File([string]$Source,[string]$Target) {
    if ([IO.File]::Exists($Target)) {
        Assert-ControlPath $Target
        [IO.File]::Replace($Source,$Target,($Target+'.previous'))
    } else {[IO.File]::Move($Source,$Target)}
}
function Wait-Retired {
    if ([IO.File]::Exists($binary)) {
        $null=Invoke-Control 'retire'
        $until=[datetime]::UtcNow.AddSeconds(130)
        while (Get-Process -Name GraphGoblinGuard -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $binary}) {
            if ([datetime]::UtcNow -ge $until) {throw 'Supervisor has not retired. No process was terminated.'}
            Start-Sleep -Milliseconds 500
        }
    }
}
function Install-Guard {
    $cfg=Get-Content -LiteralPath "$launcher.json" -Raw | ConvertFrom-Json
    if ($cfg.Enrollment.Version -ne 2 -or $cfg.Enrollment.Launch -cnotmatch '^v2:[0-9a-f]{64}$') {throw 'Launcher upgrade required before supervision.'}
    if ($BackoffSeconds.Count -lt 1 -or @($BackoffSeconds|Where-Object {$_ -lt 1 -or $_ -gt 900}).Count) {throw 'Invalid backoff.'}
    if ($Adapter -and (!($Python) -or ![IO.File]::Exists($Python) -or ![IO.File]::Exists($Adapter))) {throw 'A health adapter needs an installed script and interpreter.'}
    Assert-ControlPath $homeDir
    $acl=Get-Acl -LiteralPath $homeDir
    if (!$acl.AreAccessRulesProtected) {throw 'Run the Windows launcher installer to prepare a private root.'}
    foreach($rule in $acl.Access){
        if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($identity.User.Value,'S-1-5-18','S-1-5-32-544')){
            throw 'Unexpected access to supervisor installation.'
        }
    }
    $null=[IO.Directory]::CreateDirectory($folder)
    Assert-ControlPath $folder
    $candidate=Join-Path $folder ('stage-'+[guid]::NewGuid().ToString('N'))
    $null=[IO.Directory]::CreateDirectory($candidate)
    $src=Join-Path $PSScriptRoot '..\apps\windows-launcher'
    $file=Join-Path $candidate 'GraphGoblinGuard.exe'
    $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $argsList=@('/nologo','/optimize+','/platform:x64','/target:winexe','/main:GraphGoblin.Desktop.Guard',
        '/r:System.Management.dll','/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll',
        "/out:$file",(Join-Path $src 'Launcher.cs'),(Join-Path $src 'Supervisor.cs'))
    & $compiler @argsList
    if ($LASTEXITCODE -ne 0) {throw 'Guard compilation failed before publication.'}
    $candidateConfig=Join-Path $candidate 'settings.json'
    $opts=[ordered]@{launcher=$launcher;python=$Python;adapter=$Adapter;notify=!$NoNotifications;interval=$CheckSeconds;misses=$Misses;startup=$cfg.StartupTimeoutSeconds;limit=$Limit;window=$WindowSeconds;delays=$BackoffSeconds;timeout=4}
    if (Test-Path -LiteralPath $configuration) {
        $prior=Get-Content -LiteralPath $configuration -Raw|ConvertFrom-Json
        foreach($pair in @(@('CheckSeconds','interval'),@('Misses','misses'),@('Limit','limit'),@('WindowSeconds','window'),@('BackoffSeconds','delays'),@('NoNotifications','notify'),@('Adapter','adapter'),@('Python','python'))) {
            if (!$script:PSBoundParameters.ContainsKey($pair[0])) {$opts[$pair[1]]=$prior.($pair[1])}
        }
    }
    [IO.File]::WriteAllText($candidateConfig,($opts|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
    $old=[IO.File]::Exists($binary)
    Wait-Retired
    $installed=@()
    try {
        Publish-File $file $binary
        $installed+=$binary
        Publish-File $candidateConfig $configuration
        $installed+=$configuration
        $result=Invoke-Control 'probe'
        if (!$result.code) {throw 'Supervisor verification failed.'}
        $result
    } catch {
        foreach ($name in $installed) {
            if ($old) {[IO.File]::Replace(($name+'.previous'),$name,($name+'.rejected'))}
            else {[IO.File]::Move($name,($name+'.rejected'))}
        }
        throw
    } finally {
        if ($old) {[IO.File]::Delete((Join-Path $folder 'retire'))}
        if ([IO.Directory]::GetFileSystemEntries($candidate).Count -eq 0) {[IO.Directory]::Delete($candidate)}
    }
}
function Register-Guard([bool]$ValidateOnly=$false) {
    $existing=Read-Task
    if ($existing -and !$ValidateOnly) {
        if (!$existing.Enabled) {throw 'Task disabled by the operator. No automatic change was made.'}
        if ($existing.State -eq 3) {$null=$existing.Run($null)}
        return
    }
    if (!$ValidateOnly) {
        $report=Invoke-Control 'status'
        if ($report.live.code -notin 'ready','busy','dependency' -or $report.hold) {throw 'Verify the installed gateway and resume the launcher before registering.'}
    }
    $service=New-Object -ComObject Schedule.Service
    $service.Connect()
    $task=$service.NewTask(0)
    $task.RegistrationInfo.Description='Keep this user enrolled GraphGoblin gateway available and observe System Health.'
    $task.Principal.UserId=$identity.User.Value
    $task.Principal.LogonType=3
    $task.Principal.RunLevel=0
    $settings=$task.Settings
    $settings.Enabled=$true
    $settings.Hidden=$true
    $settings.ExecutionTimeLimit='PT0S'
    $settings.MultipleInstances=2
    $settings.RestartInterval='PT1M'
    $settings.RestartCount=999
    $settings.DisallowStartIfOnBatteries=$false
    $settings.StopIfGoingOnBatteries=$false
    $settings.StartWhenAvailable=$true
    $settings.WakeToRun=$false
    $settings.AllowHardTerminate=$false
    $trigger=$task.Triggers.Create(9)
    $trigger.UserId=$identity.User.Value
    $trigger.Repetition.Interval='PT1M'
    $trigger.Repetition.StopAtDurationEnd=$false
    $exec=$task.Actions.Create(0)
    $exec.Path=$binary
    $exec.Arguments='watch'
    $exec.WorkingDirectory=$folder
    if ($ValidateOnly) {
        # TASK_VALIDATE_ONLY validates the exact definition without registration.
        $null=$service.GetFolder('\').RegisterTaskDefinition($taskName,$task,1,$identity.User.Value,$null,3,$null)
        return [pscustomobject]@{validated=$true;registered=[bool]$existing}
    }
    $registered=$service.GetFolder('\').RegisterTaskDefinition($taskName,$task,2,$identity.User.Value,$null,3,$null)
    $null=$registered.Run($null)
}
switch ($Action) {
    'Install' {Install-Guard}
    'Register' {Register-Guard}
    'ValidateTask' {Register-Guard $true}
    'Inspect' {
        $entry=Read-Task
        if (!$entry) {throw 'Missing registered supervisor.'}
        $t=$entry.Definition
        $policy=$t.Settings
        [pscustomobject]@{userBound=(Test-LocalPrincipal $t.Principal.UserId);interactive=$t.Principal.LogonType -eq 3;
            limited=$t.Principal.RunLevel -eq 0; atLogon=$t.Triggers.Item(1).Type -eq 9; retry=$policy.RestartInterval; retries=$policy.RestartCount;
            repeat=$t.Triggers.Item(1).Repetition.Interval; hidden=$policy.Hidden; timeLimit=$policy.ExecutionTimeLimit;ignoreNew=$policy.MultipleInstances -eq 2;
            stopOnBattery=$policy.StopIfGoingOnBatteries;wake=$policy.WakeToRun;hardStop=$policy.AllowHardTerminate;running=$entry.State -eq 4;
            launchers=$t.Actions.Count;tasks=1}
    }
    'Rollback' {
        foreach($name in $binary,$configuration) {Assert-ControlPath ($name+'.previous')}
        Wait-Retired
        foreach($name in $binary,$configuration) {[IO.File]::Replace(($name+'.previous'),$name,($name+'.replaced'))}
        [IO.File]::Delete((Join-Path $folder 'retire'))
        Invoke-Control 'probe'
    }
    default {Invoke-Control $Action.ToLowerInvariant()}
}
