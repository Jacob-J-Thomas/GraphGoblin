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
} finally {
    if([IO.File]::Exists($exe)){[IO.File]::Delete($exe)}
}
