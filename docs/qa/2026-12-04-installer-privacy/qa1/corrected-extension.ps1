# Loaded by native-probes.ps1 after its baseline native cases. No installer top-level.
$script:NativeProcesses = [Collections.Generic.List[object]]::new()

function Assert-RecoveryRefusal([scriptblock]$Action) {
    $type = ''
    try { & $Action | Out-Null }
    catch {
        $errorObject = $_.Exception
        while ($errorObject.InnerException) { $errorObject = $errorObject.InnerException }
        $type = $errorObject.GetType().Name
    }
    Assert-True ($type -ceq 'InstallerPrivacyRecovery') 'The pending recovery state did not receive a typed recovery refusal.'
}

function New-BroadLeafFixture([string]$Name, [string[]]$Names = @('launcher.log')) {
    $root = New-FixtureDirectory ($Name + '/install')
    Set-FixtureAcl $root $true $true
    foreach ($name in $Names) {
        $path = Join-Path $root $name
        Write-FixtureFile $path ('SYNTHETIC_PRIVATE_CANARY_' + $name)
        Set-FixtureAcl $path $false $true
    }
    $root
}

function Assert-NoRecoveryFiles([string]$Root) {
    Assert-True (@(Get-ChildItem -LiteralPath $Root -Force | Where-Object { $_.Name -like 'gg-launcher-private-*' }).Count -eq 0) 'Unexpected recovery files remain after a successful or fully rolled back operation.'
}

function Snapshot-Directory([string]$Root) {
    $snapshot = @{ root = Get-FixtureState $Root; files = @{} }
    foreach ($file in Get-ChildItem -LiteralPath $Root -File -Force) { $snapshot.files[$file.Name] = Get-FixtureState $file.FullName }
    $snapshot
}

function Assert-DirectoryUnchanged($Snapshot, [string]$Root) {
    Assert-StateUnchanged $Snapshot.root $Root
    Assert-True (@(Get-ChildItem -LiteralPath $Root -File -Force).Count -eq $Snapshot.files.Count) 'Retry changed the recovery file set.'
    foreach ($name in $Snapshot.files.Keys) { Assert-StateUnchanged $Snapshot.files[$name] (Join-Path $Root $name) }
}

Invoke-Probe 'late aliases of all six originals retain identity bytes ACL and metadata' {
    $root = New-BroadLeafFixture 'late-alias' $script:ManagedNames
    $aliasRoot = New-FixtureDirectory 'late-alias/aliases'
    $before = @{}
    foreach ($name in $script:ManagedNames) { $before[$name] = Get-FixtureState (Join-Path $root $name) }
    $insert = [Action[string]]{
        param($phase)
        if ($phase -ceq 'copied') {
            foreach ($name in $script:ManagedNames) { [void](New-Item -ItemType HardLink -Path (Join-Path $aliasRoot $name) -Target (Join-Path $root $name)) }
        }
    }
    [void](Prepare-Checkpoint $root (Get-FixtureIdentity $root) $insert)
    foreach ($name in $script:ManagedNames) {
        $alias = Join-Path $aliasRoot $name
        Assert-StateUnchanged $before[$name] $alias
        $aliasAfter = Get-FixtureState $alias
        Assert-True ($aliasAfter.creationTicks -eq $before[$name].creationTicks -and $aliasAfter.writeTicks -eq $before[$name].writeTicks -and $aliasAfter.attributes -eq $before[$name].attributes) 'A late alias lost basic metadata.'
        $canonical = Join-Path $root $name
        Assert-PrivateAcl $canonical
        Assert-True ((Get-FixtureIdentity $canonical) -cne $before[$name].identity) 'A canonical name still uses the original aliased inode.'
        Assert-True ((Get-FixtureState $canonical).digest -ceq $before[$name].digest) 'A private replacement changed the original bytes.'
    }
    Assert-NoRecoveryFiles $root
    Assert-NativeAdmission $root
}

Invoke-Probe 'mixed exact-private and unprivate leaves keep correct identities' {
    $root = New-BroadLeafFixture 'mixed-private' $script:ManagedNames
    $before = @{}
    foreach ($name in $script:ManagedNames) {
        if ($name -in @('GraphGoblin.exe', 'launcher.log.1')) { Set-FixtureAcl (Join-Path $root $name) $false }
        $before[$name] = Get-FixtureState (Join-Path $root $name)
    }
    [void](Prepare-Root $root (Get-FixtureIdentity $root))
    foreach ($name in $script:ManagedNames) {
        $after = Get-FixtureState (Join-Path $root $name)
        $shouldMatch = $name -in @('GraphGoblin.exe', 'launcher.log.1')
        Assert-True (($after.identity -ceq $before[$name].identity) -eq $shouldMatch) 'Private/unprivate identity policy was not followed.'
        Assert-True ($after.digest -ceq $before[$name].digest) 'Mixed preparation changed bytes.'
        Assert-PrivateAcl (Join-Path $root $name)
    }
}

foreach ($phaseToThrow in @('preflight', 'copied', 'original-moved')) {
    Invoke-Probe ("throwing at $phaseToThrow restores all original leaf identities bytes and ACLs") {
        $root = New-BroadLeafFixture ('throw-' + $phaseToThrow) $script:ManagedNames
        $before = @{}
        foreach ($name in $script:ManagedNames) { $before[$name] = Get-FixtureState (Join-Path $root $name) }
        $rootBefore = Get-FixtureState $root
        $stop = [Action[string]]{ param($phase) if ($phase -ceq $phaseToThrow) { throw [IO.IOException]::new('SYNTHETIC_CHECKPOINT_STOP') } }
        Assert-Refuses { Prepare-Checkpoint $root (Get-FixtureIdentity $root) $stop }
        foreach ($name in $script:ManagedNames) { Assert-StateUnchanged $before[$name] (Join-Path $root $name) }
        if ($phaseToThrow -ceq 'preflight') { Assert-StateUnchanged $rootBefore $root }
        Assert-NoRecoveryFiles $root
        [void](Prepare-Root $root (Get-FixtureIdentity $root))
        Assert-NativeAdmission $root
    }
}

Invoke-Probe 'unexpected canonical entry during rollback is preserved with exact originals retained' {
    $root = New-BroadLeafFixture 'unexpected-rollback'
    $leaf = Join-Path $root 'launcher.log'
    $original = Get-FixtureState $leaf
    $script:UnexpectedState = $null
    $inject = [Action[string]]{
        param($phase)
        if ($phase -ceq 'original-moved') {
            Write-FixtureFile $leaf 'SYNTHETIC_UNEXPECTED_CANONICAL'
            $script:UnexpectedState = Get-FixtureState $leaf
            throw [IO.IOException]::new('SYNTHETIC_CHECKPOINT_STOP')
        }
    }
    Assert-RecoveryRefusal { Prepare-Checkpoint $root (Get-FixtureIdentity $root) $inject }
    Assert-StateUnchanged $script:UnexpectedState $leaf
    $previous = @(Get-ChildItem -LiteralPath $root -File -Filter 'gg-launcher-private-*.previous')
    $fresh = @(Get-ChildItem -LiteralPath $root -File -Filter 'gg-launcher-private-*.new')
    Assert-True ($previous.Count -eq 1 -and $fresh.Count -eq 1) 'Ambiguous rollback did not retain original and private copy.'
    Assert-StateUnchanged $original $previous[0].FullName
    Assert-PrivateAcl $fresh[0].FullName
    $snapshot = Snapshot-Directory $root
    Assert-RecoveryRefusal { Prepare-Root $root (Get-FixtureIdentity $root) }
    Assert-DirectoryUnchanged $snapshot $root
    $script:RecoveryRoot = $root
}

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class IndependentMetadataFixture {
    [StructLayout(LayoutKind.Sequential)] struct IoStatus { public IntPtr Status; public UIntPtr Information; }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
    [DllImport("ntdll.dll")] static extern int NtSetEaFile(SafeFileHandle file,out IoStatus status,byte[] data,uint length);
    [DllImport("ntdll.dll")] static extern int NtQueryEaFile(SafeFileHandle file,out IoStatus status,byte[] data,uint length,byte single,IntPtr list,uint listLength,IntPtr index,byte restart);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle file,uint code,IntPtr input,uint inputLength,IntPtr output,uint outputLength,out uint returned,IntPtr overlapped);
    public static int SetEa(string path) {
        using(var file=CreateFile(path,0x10,7,IntPtr.Zero,3,0,IntPtr.Zero)) {
            if(file.IsInvalid) throw new Win32Exception();
            byte[] name=Encoding.ASCII.GetBytes("GG_QA");
            byte[] data=new byte[8+name.Length+1+4];
            data[5]=(byte)name.Length; data[6]=4; Array.Copy(name,0,data,8,name.Length);
            data[data.Length-4]=81; data[data.Length-3]=65; data[data.Length-2]=69; data[data.Length-1]=65;
            IoStatus status; return NtSetEaFile(file,out status,data,(uint)data.Length);
        }
    }
    public static bool SetSparse(string path) {
        using(var file=CreateFile(path,0x40000000,7,IntPtr.Zero,3,0,IntPtr.Zero)) {
            if(file.IsInvalid) throw new Win32Exception();
            uint returned; return DeviceIoControl(file,0x900c4,IntPtr.Zero,0,IntPtr.Zero,0,out returned,IntPtr.Zero);
        }
    }
    public static string ReadEa(string path) {
        using(var file=CreateFile(path,8,7,IntPtr.Zero,3,0,IntPtr.Zero)) {
            if(file.IsInvalid) throw new Win32Exception();
            byte[] data=new byte[1024]; IoStatus status;
            int result=NtQueryEaFile(file,out status,data,(uint)data.Length,0,IntPtr.Zero,0,IntPtr.Zero,1);
            if(result!=0) throw new InvalidOperationException("The native EA observation was unavailable.");
            return Convert.ToBase64String(data,0,(int)status.Information.ToUInt64());
        }
    }
}
'@

Invoke-Probe 'unprivate alternate-data-stream file refuses without stream byte ACL or root effects' {
    $root = New-BroadLeafFixture 'ads-refusal'
    $leaf = Join-Path $root 'launcher.log'
    Set-Content -LiteralPath $leaf -Stream 'qa-stream' -Value 'SYNTHETIC_STREAM_CANARY' -Encoding ASCII
    $streamBefore = Get-Content -LiteralPath $leaf -Stream 'qa-stream' -Raw
    $before = Get-FixtureState $leaf
    $rootBefore = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
    Assert-StateUnchanged $before $leaf
    Assert-StateUnchanged $rootBefore $root
    Assert-True ((Get-Content -LiteralPath $leaf -Stream 'qa-stream' -Raw) -ceq $streamBefore) 'An alternate data stream changed.'
    Assert-NoRecoveryFiles $root
}

Invoke-Probe 'unprivate extended-attribute file refuses without byte ACL or root effects' {
    $root = New-BroadLeafFixture 'ea-refusal'
    $leaf = Join-Path $root 'launcher.log'
    Assert-True ([IndependentMetadataFixture]::SetEa($leaf) -eq 0) 'The native EA fixture could not be prepared without privilege.'
    $eaBefore = [IndependentMetadataFixture]::ReadEa($leaf)
    $before = Get-FixtureState $leaf
    $rootBefore = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
    Assert-StateUnchanged $before $leaf
    Assert-StateUnchanged $rootBefore $root
    Assert-True ([IndependentMetadataFixture]::ReadEa($leaf) -ceq $eaBefore) 'A refused extended attribute changed bytes.'
    Assert-NoRecoveryFiles $root
}

foreach ($attributeName in @('ReadOnly', 'Hidden', 'System', 'SparseFile')) {
    Invoke-Probe ("unprivate $attributeName file refuses before root mutation") {
        $root = New-BroadLeafFixture ('attribute-' + $attributeName)
        $leaf = Join-Path $root 'launcher.log'
        if ($attributeName -ceq 'SparseFile') { Assert-True ([IndependentMetadataFixture]::SetSparse($leaf)) 'The native sparse fixture could not be prepared.' }
        else { [IO.File]::SetAttributes($leaf, [IO.File]::GetAttributes($leaf) -bor [IO.FileAttributes]$attributeName) }
        $before = Get-FixtureState $leaf
        $rootBefore = Get-FixtureState $root
        Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
        Assert-StateUnchanged $before $leaf
        Assert-StateUnchanged $rootBefore $root
        Assert-True ([int][IO.File]::GetAttributes($leaf) -eq $before.attributes) 'A refused file attribute changed.'
        Assert-NoRecoveryFiles $root
    }
}

Invoke-Probe 'per-file copy limit refuses without partial mutation' {
    $root = New-BroadLeafFixture 'file-limit'
    $leaf = Join-Path $root 'launcher.log'
    $stream = [IO.File]::Open($leaf, [IO.FileMode]::Open, [IO.FileAccess]::Write)
    try { $stream.SetLength(16 * 1024 * 1024 + 1) } finally { $stream.Dispose() }
    $before = Get-FixtureState $leaf
    $rootBefore = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
    Assert-StateUnchanged $before $leaf
    Assert-StateUnchanged $rootBefore $root
    Assert-NoRecoveryFiles $root
}

Invoke-Probe 'aggregate copy limit refuses without partial mutation' {
    $names = $script:ManagedNames[0..4]
    $root = New-BroadLeafFixture 'total-limit' $names
    $before = @{}
    foreach ($name in $names) {
        $leaf = Join-Path $root $name
        $stream = [IO.File]::Open($leaf, [IO.FileMode]::Open, [IO.FileAccess]::Write)
        try { $stream.SetLength(13 * 1024 * 1024) } finally { $stream.Dispose() }
        $before[$name] = Get-FixtureState $leaf
    }
    $rootBefore = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
    foreach ($name in $names) { Assert-StateUnchanged $before[$name] (Join-Path $root $name) }
    Assert-StateUnchanged $rootBefore $root
    Assert-NoRecoveryFiles $root
}

function Invoke-NativeChild([string]$Executable, [string[]]$Arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Executable
    $start.Arguments = ($Arguments | ForEach-Object { '"' + $_.Replace('"','\"') + '"' }) -join ' '
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(15000)) { $process.Kill(); throw [InvalidOperationException]::new('The bounded native child exceeded its allowance.') }
        $result = [pscustomobject]@{ exitCode = $process.ExitCode; stdout = $stdout.Result; stderr = $stderr.Result }
        $script:NativeProcesses.Add($result)
        $result
    } finally { $process.Dispose() }
}

$driverSource = Join-Path $script:FixtureRoot 'crash-driver.cs'
$driverExe = Join-Path $script:FixtureRoot 'crash-driver.exe'
Write-FixtureFile $driverSource @'
using System;
using GraphGoblin.Desktop;
class IndependentCrashDriver {
    static int Main(string[] args) {
        InstallerLogRoot.Prepare(args[0],args[1],delegate(string phase) { if(phase==args[2]) Environment.Exit(77); });
        return 0;
    }
}
'@
$driverCompile = @(& $compiler /nologo /target:exe /platform:x64 "/reference:$assemblyPath" "/out:$driverExe" $driverSource 2>&1)
if ($LASTEXITCODE -ne 0) { throw 'The independent crash driver did not compile.' }
$cliExe = Join-Path $script:FixtureRoot 'candidate-cli.exe'
$cliCompile = @(& $compiler /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll "/out:$cliExe" $LauncherSource 2>&1)
if ($LASTEXITCODE -ne 0) { throw 'The independent native CLI did not compile.' }

foreach ($crashPhase in @('copied', 'original-moved')) {
    Invoke-Probe ("abrupt native exit at $crashPhase retains exact originals and refuses destructive retry") {
        $root = New-BroadLeafFixture ('crash-' + $crashPhase)
        $leaf = Join-Path $root 'launcher.log'
        $before = Get-FixtureState $leaf
        $id = Get-FixtureIdentity $root
        $result = Invoke-NativeChild $driverExe @($root, $id, $crashPhase)
        Assert-True ($result.exitCode -eq 77) 'The child did not exit at the requested native checkpoint.'
        $newFiles = @(Get-ChildItem -LiteralPath $root -File -Filter 'gg-launcher-private-*.new')
        Assert-True ($newFiles.Count -eq 1) 'The abrupt exit lost its private copy.'
        Assert-PrivateAcl $newFiles[0].FullName
        Assert-True ((Get-FixtureState $newFiles[0].FullName).digest -ceq $before.digest) 'The retained completed private copy changed bytes.'
        if ($crashPhase -ceq 'copied') { Assert-StateUnchanged $before $leaf }
        else {
            Assert-True (![IO.File]::Exists($leaf)) 'The original-moved exit did not occur before canonical publication.'
            $previous = @(Get-ChildItem -LiteralPath $root -File -Filter 'gg-launcher-private-*.previous')
            Assert-True ($previous.Count -eq 1) 'The moved exact original was not retained.'
            Assert-StateUnchanged $before $previous[0].FullName
        }
        $snapshot = Snapshot-Directory $root
        Assert-RecoveryRefusal { Prepare-Root $root $id }
        Assert-DirectoryUnchanged $snapshot $root
        $cli = Invoke-NativeChild $cliExe @('--prepare-install-log-root', $root, $id)
        $expected = 'Launcher privacy preparation needs recovery. Preserve the gg-launcher-private-* files in the install folder, including previous managed files and private copies. Do not delete or overwrite them to force an install. Inspect them with the installation maintainer before retrying.'
        Assert-True ($cli.exitCode -eq 1 -and $cli.stdout -ceq '' -and $cli.stderr.Trim() -ceq $expected) 'The public CLI did not produce closed recovery guidance.'
        Assert-DirectoryUnchanged $snapshot $root
    }
}

Invoke-Probe 'public native preparation and validation CLI retain quiet success protocol' {
    $root = Get-FixturePath 'cli-success/install'
    $result = Invoke-NativeChild $cliExe @('--prepare-install-log-root', $root, 'absent')
    Assert-True ($result.exitCode -eq 0 -and $result.stderr -ceq '' -and $result.stdout.Trim() -ceq (Get-FixtureIdentity $root)) 'The public preparation CLI success protocol failed.'
    $validated = Invoke-NativeChild $cliExe @('--validate-install-log-root', $root, (Get-FixtureIdentity $root))
    Assert-True ($validated.exitCode -eq 0 -and $validated.stdout -ceq '' -and $validated.stderr -ceq '') 'The public validation CLI success protocol failed.'
}

Invoke-Probe 'installer native factory creates a private stage before its first file' {
    Assert-True ((Get-FileHash -LiteralPath $InstallerSource -Algorithm SHA256).Hash -ieq $ExpectedInstallerSha256) 'The installer differs from its immutable handover.'
    $tokens = $null; $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile($InstallerSource, [ref]$tokens, [ref]$errors)
    Assert-True ($errors.Count -eq 0) 'The immutable installer did not parse.'
    $initializer = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Initialize-InstallerPaths' }, $false)
    Assert-True ([bool]$initializer) 'The existing native initializer function was not found.'
    . ([ScriptBlock]::Create($initializer.Extent.Text))
    Initialize-InstallerPaths
    $parent = New-FixtureDirectory 'factory-parent'
    Set-FixtureAcl $parent $true $true
    $before = Get-FixtureState $parent
    $stage = Join-Path $parent 'new-private-stage'
    [void][GraphGoblin.Installation.Paths]::CreatePrivateStage($stage)
    Assert-PrivateAcl $stage
    $first = Join-Path $stage 'first-compilation-output.bin'
    Write-FixtureFile $first
    [void](Admit-Root $stage).Entry('first-compilation-output.bin')
    Assert-StateUnchanged $before $parent
}

$script:NativeProcesses.ToArray() | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $script:FixtureRoot 'native-process-results.json') -Encoding UTF8
