[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$BuiltCheckout,
 [Parameter(Mandatory)][string]$NodeExecutable,
 [Parameter(Mandatory)][string]$FixtureRoot,
 [ValidateRange(14,20)][int]$InvocationCap=14
)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($FixtureRoot)
$work=[IO.Path]::GetFullPath($BuiltCheckout)
$node=[IO.Path]::GetFullPath($NodeExecutable)
if($PSVersionTable.PSVersion.Major-lt 7){throw 'PowerShell 7 required'}
if(Test-Path -LiteralPath $root){throw 'Use a fresh disposable fixture root'}
if($root-eq[IO.Path]::GetPathRoot($root)-or$work.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)-or$root.StartsWith($work+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Fixture and built checkout must be separate'}
foreach($builder in @('codex','claude')){
 if(-not(Test-Path -LiteralPath (Join-Path $work "apps/plugin-$builder/dist/cli.js"))){throw 'Build the normal checkout first'}
}
New-Item -ItemType Directory -Path $root | Out-Null
New-Item -ItemType Directory -Path (Join-Path $root 'temp') | Out-Null
$env:TEMP=Join-Path $root 'temp';$env:TMP=$env:TEMP
$episode=Join-Path $root 'episode'
New-Item -ItemType Directory -Path $episode | Out-Null
$source=@{source='CALLER-SUPPLIED BUILT CHECKOUT; caller verifies expected fb649233953263cc9894b21752debba63fbf40dc';inputFiles=@()}
# Public reproduction derivative. Historical QA used a separate bound copy/build.
$calls=0;$commands=[Collections.Generic.List[object]]::new();$cases=[Collections.Generic.List[object]]::new()

$timer=[Diagnostics.Stopwatch]::StartNew()

function Save($name,$value){$value|ConvertTo-Json -Depth 30|Set-Content -LiteralPath $name -Encoding utf8NoBOM}

function Require($value,$message){if(-not $value){throw $message}}

function Owned($path){$p=[IO.Path]::GetFullPath($path);Require ($p.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) 'Foreign path';return $p}

function Tree($path){

 @(Get-ChildItem -LiteralPath $path -Force -Recurse|Sort-Object FullName|ForEach-Object{

  Require (-not ($_.Attributes-band[IO.FileAttributes]::ReparsePoint)) 'Unexpected link'

  if($_.PSIsContainer){@{path=[IO.Path]::GetRelativePath($path,$_.FullName);kind='directory'}}

  else{@{path=[IO.Path]::GetRelativePath($path,$_.FullName);kind='file';sha256=(Get-FileHash -LiteralPath $_.FullName).Hash;bytes=$_.Length}}

 })

}

function EqualTree($a,$b){return (($a|ConvertTo-Json -Depth 8 -Compress)-ceq($b|ConvertTo-Json -Depth 8 -Compress))}

function VerifyOutput($out,$mcp){

 $all=@(Get-ChildItem -LiteralPath $out -Force -Recurse -File)

 $marker=Get-Content -LiteralPath (Join-Path $out '.graphgoblin-plugin-output.json') -Raw|ConvertFrom-Json

 Require ($marker.format-eq 1) 'Bad ownership marker'

 Require ($all.Count-eq (@($marker.files.PSObject.Properties).Count+1)) 'Marker inventory incomplete'

 foreach($entry in $marker.files.PSObject.Properties){Require (((Get-FileHash -LiteralPath (Join-Path $out $entry.Name)).Hash.ToLowerInvariant())-ceq $entry.Value) 'Marker digest mismatch'}

 $configs=@($all|Where-Object Name -eq '.mcp.json');Require ($configs.Count-eq 1) 'Missing single MCP configuration'

 $config=Get-Content -Raw -LiteralPath $configs[0].FullName|ConvertFrom-Json

 Require (@($config.mcpServers.graphgoblin.args|Where-Object { $_.Replace('\','/')-ceq $mcp.Replace('\','/') }).Count-eq 1) 'MCP path not published'

}

Add-Type -TypeDefinition @'

using System;

using System.Runtime.InteropServices;

public static class QaJob {

 [DllImport("kernel32.dll",SetLastError=true)] public static extern IntPtr CreateJobObject(IntPtr a,string n);

 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool AssignProcessToJobObject(IntPtr j,IntPtr p);

 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool QueryInformationJobObject(IntPtr j,int c,IntPtr b,uint l,IntPtr r);

 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);

 public static uint[] Counts(IntPtr j){IntPtr b=Marshal.AllocHGlobal(48);try{if(!QueryInformationJobObject(j,1,b,48,IntPtr.Zero))throw new System.ComponentModel.Win32Exception();return new uint[]{(uint)Marshal.ReadInt32(b,36),(uint)Marshal.ReadInt32(b,40)};}finally{Marshal.FreeHGlobal(b);}}

}

'@

function Run($builder,$out,$mcp,$tag,$stage=''){

 $script:calls++;Require ($script:calls-le $InvocationCap) 'Public reproduction invocation cap exceeded'

 $log=Join-Path $episode ($tag+'.json')

 $args=@((Join-Path $work "apps/plugin-$builder/dist/cli.js"),'--out',$out,'--mcp-entry',$mcp)

 $launch=@{executable=$node;arguments=$args;cwd=$work;publicCall=$script:calls;cap=$InvocationCap;deadlineSeconds=45;closureDeadlineSeconds=5}

 Save ($log+'.launch') $launch

 $psi=[Diagnostics.ProcessStartInfo]::new();$psi.FileName=$node;$psi.WorkingDirectory=$work;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true

 foreach($arg in $args){$psi.ArgumentList.Add($arg)}

 foreach($name in @('NODE_OPTIONS','NODE_PATH','NODE_COMPILE_CACHE')){Require ([string]::IsNullOrEmpty($psi.Environment[$name])) 'Ambient Node override'}

 foreach($name in @('TEMP','TMP','TMPDIR')){$psi.Environment[$name]=Join-Path $root 'temp'}

 $p=[Diagnostics.Process]::new();$p.StartInfo=$psi

 $watch=[Diagnostics.Stopwatch]::StartNew();$hold=$null;$stageReceipt=$null;$job=[QaJob]::CreateJobObject([IntPtr]::Zero,$null);$jobClosed=$false;$processDisposed=$false;$row=$null

 Require ($job-ne[IntPtr]::Zero) 'Cannot create owned Job'

 try{

  Require ($p.Start()) 'Start failed';$ownedPid=$p.Id

  Require ([QaJob]::AssignProcessToJobObject($job,$p.Handle)) 'Cannot assign exact owned root to Job'

  $assignedAt=$watch.Elapsed.TotalSeconds

  $stdout=$p.StandardOutput.ReadToEndAsync();$stderr=$p.StandardError.ReadToEndAsync()

  while(-not $p.HasExited){

   if($watch.Elapsed.TotalSeconds-gt 45){$p.Kill($true);throw 'Public call deadline expired'}

   if($stage-and -not $hold-and[IO.File]::Exists($stage)){

    $hold=[IO.FileStream]::new($stage,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)

    $stageReceipt=@{path=$stage;acquiredSeconds=$watch.Elapsed.TotalSeconds;deleteSharing=$false;heldUntilRootExit=$true}

   }

   Start-Sleep -Milliseconds 1

  }

  Require ($p.WaitForExit(5000)) 'Owned root did not signal'

  $outText=$stdout.GetAwaiter().GetResult();$errText=$stderr.GetAwaiter().GetResult()

  $counts=[QaJob]::Counts($job);$initialCounts=@($counts);$drain=[Diagnostics.Stopwatch]::StartNew()

  while($counts[1]-gt 0-and$drain.Elapsed.TotalSeconds-lt 5){Start-Sleep -Milliseconds 5;$counts=[QaJob]::Counts($job)}

  $row=@{tag=$tag;builder=$builder;pid=$ownedPid;exitCode=$p.ExitCode;stdout=$outText;stderr=$errText;elapsedSeconds=$watch.Elapsed.TotalSeconds;rootExited=$p.HasExited;jobAssignedAtSeconds=$assignedAt;jobTotalDiagnosticOnly=$counts[0];activeJobProcesses=$counts[1];jobCountsAtRootExit=$initialCounts;closureDrainSeconds=$drain.Elapsed.TotalSeconds;stagedHandle=$stageReceipt;timedOut=$false}

  Save $log $row

  Require ($counts[1]-eq 0) 'Owned Job has remaining activity'

  return $row

 }finally{

  if($hold){$hold.Dispose()}

  if(-not $p.HasExited){$p.Kill($true);$p.WaitForExit(5000)|Out-Null}

  $p.Dispose();$processDisposed=$true

  $jobClosed=[QaJob]::CloseHandle($job)

  Save ($log+'.closure') @{jobHandleClosed=$jobClosed;processObjectDisposed=$processDisposed;stagedHandleClosed=$true;rootPid=if($row){$row.pid}else{$ownedPid}}

 }

}

$status='FAIL';$failure=$null

try{

 foreach($builder in @('codex','claude')){

  $seedRoot=Owned (Join-Path $episode "$builder-seed");New-Item -ItemType Directory -Path $seedRoot|Out-Null

  $seed=Join-Path $seedRoot 'output';$mcpA=Join-Path $seedRoot 'seed.js';[IO.File]::WriteAllText($mcpA,'// inert native QA seed; never executed')

  $r=Run $builder $seed $mcpA "$builder-seed";$commands.Add($r);Require ($r.exitCode-eq 0) 'Seed failed';VerifyOutput $seed $mcpA

  foreach($mode in @('lock','denied-create','combined')){

   $caseRoot=Owned (Join-Path $episode "$builder-$mode");New-Item -ItemType Directory -Path $caseRoot|Out-Null

   $parent=$caseRoot;if($mode-eq 'denied-create'){$parent=Join-Path $caseRoot 'denied-parent';New-Item -ItemType Directory -Path $parent|Out-Null}

   $out=Join-Path $parent 'output';$staging=Join-Path $parent '.output.graphgoblin-build'

   if($mode-ne 'denied-create'){Copy-Item -LiteralPath $seed -Destination $out -Recurse}

   $before=if(Test-Path -LiteralPath $out){Tree $out}else{@()}

   $sentinel=Join-Path $caseRoot 'unrelated.txt';[IO.File]::WriteAllText($sentinel,"independent sentinel $builder $mode");$sentinelHash=(Get-FileHash -LiteralPath $sentinel).Hash

   $request=Join-Path $caseRoot 'requested.js';$recovery=Join-Path $caseRoot 'recovery.js'

   [IO.File]::WriteAllText($request,'// inert requested path; never executed');[IO.File]::WriteAllText($recovery,'// inert recovery path; never executed')

   $first=if($builder-eq 'codex'){'.agents/plugins/marketplace.json'}else{'.claude-plugin/plugin.json'}

   $incumbent=Join-Path $out $first;$staged=Join-Path $staging "next/$first"

   Save (Join-Path $caseRoot 'before.json') @{output=$before;sentinelSha256=$sentinelHash;mode=$mode}

   $handle=$null;$permissionRecord=$null

   try{

    if($mode-ne 'denied-create'){$handle=[IO.FileStream]::new($incumbent,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)}

    else{

     Require (@(Get-ChildItem -LiteralPath $parent -Force).Count-eq 0) 'Permission target not new empty leaf'

     $permissionRecord=Join-Path $caseRoot 'permission.json';$created=(Get-Acl -LiteralPath $parent).Sddl

     Save $permissionRecord @{target=$parent;preparedSddl=$created;asCreatedSddl=$created;empty=$true}

     $sddls=@();foreach($i in @(1,2)){$acl=Get-Acl -LiteralPath $parent;Set-Acl -LiteralPath $parent -AclObject $acl;$sddls+=(Get-Acl -LiteralPath $parent).Sddl}

     Require ($sddls[0]-ceq$sddls[1]) 'Prepared descriptor unstable'

     Save $permissionRecord @{target=$parent;preparedSddl=$sddls[1];asCreatedSddl=$created;preparationSddls=$sddls;empty=$true}

     $acl=Get-Acl -LiteralPath $parent;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User

     $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::CreateFiles,[Security.AccessControl.InheritanceFlags]::ContainerInherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Deny))

     Set-Acl -LiteralPath $parent -AclObject $acl

     Save (Join-Path $caseRoot 'restricted-descriptor.json') @{sddl=(Get-Acl -LiteralPath $parent).Sddl;target=$parent}

    }

    $r=if($mode-eq 'combined'){Run $builder $out $request "$builder-$mode-refusal" $staged}else{Run $builder $out $request "$builder-$mode-refusal"};$commands.Add($r)

    Require ($r.exitCode-eq 1) 'Failure reported exit zero';Require ($r.stderr-match 'EPERM|EACCES|EBUSY') 'Native refusal code missing';Require ($r.stderr-notmatch 'Assembled') 'Failure diagnostic claimed success'

    if($mode-eq 'denied-create'){

     Require ($r.stderr-match 'open '-and$r.stderr.Contains($staged)) 'Denial did not reach exact staged open'

     Require (-not(Test-Path -LiteralPath $out)) 'Denied-create output exists';Require (-not(Test-Path -LiteralPath $staging)) 'Denied-create staging retained'

    }else{

     Require ($r.stderr.Contains("rename '")-and$r.stderr.Contains($out)-and$r.stderr.Contains((Join-Path $staging 'previous'))) 'Primary rename not observed'

     Require (EqualTree $before (Tree $out)) 'Incumbent changed';VerifyOutput $out $mcpA

     if($mode-eq 'combined'){

      Require ($null-ne$r.stagedHandle) 'Second real lock not acquired';Require ($r.stderr-match 'Cleanup also failed: EBUSY:.*unlink') 'Cleanup unlink failure missing'

      Require ($r.stderr.IndexOf('rename ')-lt$r.stderr.IndexOf('Cleanup also failed:')) 'Primary not first';Require ($r.stderr-match 'unpublished new output remains') 'Retained unpublished output not explained'

      Require ((Test-Path -LiteralPath (Join-Path $staging 'next'))-and -not(Test-Path -LiteralPath (Join-Path $staging 'previous'))) 'Wrong retained layout'

     }else{Require (-not(Test-Path -LiteralPath $staging)) 'Simple-lock staging retained'}

    }

    Require (((Get-FileHash -LiteralPath $sentinel).Hash)-ceq$sentinelHash) 'Sentinel changed'

    Save (Join-Path $caseRoot 'after-refusal.json') @{output=if(Test-Path -LiteralPath $out){Tree $out}else{@()};staging=if(Test-Path -LiteralPath $staging){Tree $staging}else{@()};diagnostic=$r.stderr}

   }finally{

    if($handle){$handle.Dispose();$handle=$null}

    if($permissionRecord){& (Join-Path $PSScriptRoot 'restore-owned-leaf.ps1') -Record $permissionRecord -FixtureRoot $root}

    Save (Join-Path $caseRoot 'restriction-release.json') @{incumbentHandleClosed=($null-eq$handle);permissionRestored=if($permissionRecord){(Get-Content -LiteralPath (Join-Path $caseRoot 'restored.json') -Raw|ConvertFrom-Json).fullPreparedSddlEqual}else{$true}}

   }

   if(Test-Path -LiteralPath $staging){$saved=Owned (Join-Path $caseRoot 'retained-staging');Owned $staging|Out-Null;Move-Item -LiteralPath $staging -Destination $saved}

   $rr=Run $builder $out $recovery "$builder-$mode-recovery";$commands.Add($rr);Require ($rr.exitCode-eq 0) 'Recovery failed'

   VerifyOutput $out $recovery;Require (-not(Test-Path -LiteralPath $staging)) 'Recovery staging retained';Require (((Get-FileHash -LiteralPath $sentinel).Hash)-ceq$sentinelHash) 'Recovery changed sentinel'

   $case=@{builder=$builder;mode=$mode;status='PASS';nativeDiagnostic=$r.stderr;existingOutputPreserved=($mode-ne 'denied-create');missingOutputStayedMissing=($mode-eq 'denied-create');sentinelPreserved=$true;restrictionReleased=$true;changedMcpRecovery=$true;recoveryExit=$rr.exitCode}

   $cases.Add($case);Save (Join-Path $caseRoot 'result.json') $case

  }

 }

 Require ($calls-eq 14) 'Unexpected suite invocation count'

 # The caller supplies a normally built checkout; this derivative does not attest its full input closure.

 $status='PASS'

}catch{$failure=@{message=$_.Exception.Message;stack=$_.ScriptStackTrace};Save (Join-Path $episode 'failure.json') $failure}

finally{

 $result=@{status=$status;source=$source.source;role='public-reproduction';publicCalls=$calls;publicCallCap=$InvocationCap;historicalAuthorBudget='35/36 frozen';historicalIndependentBudget='19/20 frozen';elapsedSeconds=$timer.Elapsed.TotalSeconds;cases=$cases.ToArray();commands=$commands.ToArray();failure=$failure;D02Resumed=$false;permissionTargetsOnlyNewEmptyOwnedLeaves=$true;noExternalAccess=$true}

 Save (Join-Path $episode 'result.json') $result

 [pscustomobject]$result|Select-Object status,publicCalls,publicCallCap,elapsedSeconds,failure|ConvertTo-Json -Depth 8

}

if($status-ne 'PASS'){exit 1}

