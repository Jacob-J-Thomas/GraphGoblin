$ErrorActionPreference='Stop'
$exe=Join-Path $env:TEMP ('gg-policy-'+[guid]::NewGuid().ToString('N')+'.exe')
$src=Join-Path $PSScriptRoot '..\apps\windows-launcher'
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$list=@('/nologo','/platform:x64','/main:GraphGoblin.Desktop.SupervisorTests','/r:System.Management.dll',
    '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll',"/out:$exe",
    (Join-Path $src 'Launcher.cs'),(Join-Path $src 'Supervisor.cs'),(Join-Path $src 'SupervisorTests.cs'))
try {
    & $compiler @list
    if($LASTEXITCODE -ne 0){throw 'Policy fixture compilation failed.'}
    & $exe
    if($LASTEXITCODE -ne 0){throw 'Policy checks failed.'}
    # Windows validates the task definition under a separate name. Nothing is read or registered.
    $validation=& (Join-Path $PSScriptRoot 'gateway.ps1') -Action ValidateTask -InstallDir (Join-Path $env:TEMP 'gg-policy-task')
    $lines=@($validation.policy)
    if(!$validation.validated -or $lines.Count -ne 3 -or $lines -notcontains '1|PT1M||True|True' -or $lines -notcontains '9|||True|True' -or
        $lines -notcontains 'settings|PT0S|2|PT1M|999|True|False|True|False|5'){throw "The task does not relaunch the watcher every minute at normal priority: $($lines -join '; ')"}
    [pscustomobject]@{taskValidated=$true;triggers=2}|ConvertTo-Json -Compress
} finally {
    if([IO.File]::Exists($exe)){[IO.File]::Delete($exe)}
}
