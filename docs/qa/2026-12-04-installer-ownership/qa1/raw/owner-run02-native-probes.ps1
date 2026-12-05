[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LauncherSource,
    [Parameter(Mandatory)][string]$ExpectedSha256,
    [Parameter(Mandatory)][string]$CandidateCommit,
    [Parameter(Mandatory)][string]$OutputRoot,
    [string]$PacketRoot = '',
    [string]$ExtensionPath = '',
    [string]$InstallerSource = '',
    [string]$ExpectedInstallerSha256 = '',
    [string]$ProbeFilter = '.*',
    [string]$AdditionalExtensionPath = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$LauncherSource = [IO.Path]::GetFullPath($LauncherSource)

# This independent harness never invokes the installer or a launch mode. All native
# ACL mutation is restricted to fresh same-user synthetic fixtures under OutputRoot.
$packetRoot = if ($PacketRoot) { [IO.Path]::GetFullPath($PacketRoot) } else { [IO.Path]::GetFullPath((Split-Path $PSScriptRoot -Parent)) }
$resolvedOutput = [IO.Path]::GetFullPath($OutputRoot).TrimEnd('\')
if (!$resolvedOutput.StartsWith($packetRoot + '\fixtures\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The fixture output must be a fresh child of this packet fixtures directory.'
}
if ([IO.Directory]::Exists($resolvedOutput) -or [IO.File]::Exists($resolvedOutput)) {
    throw 'Refusing to reuse an existing fixture output.'
}
$ancestor = Split-Path $resolvedOutput -Parent
while ($ancestor) {
    if (Test-Path -LiteralPath $ancestor) {
        if (((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'The fixture boundary has a reparse ancestor.'
        }
    }
    $parent = Split-Path $ancestor -Parent
    if ($parent -eq $ancestor) { break }
    $ancestor = $parent
}
if ((Get-FileHash -LiteralPath $LauncherSource -Algorithm SHA256).Hash -ine $ExpectedSha256) {
    throw 'The candidate source differs from the immutable handover.'
}
[void][IO.Directory]::CreateDirectory($resolvedOutput)
$temporary = Join-Path $resolvedOutput 'temporary'
[void][IO.Directory]::CreateDirectory($temporary)
$env:TEMP = $temporary
$env:TMP = $temporary
$script:FixtureRoot = $resolvedOutput
$script:Results = [Collections.Generic.List[object]]::new()
$script:PrivateErrors = [Collections.Generic.List[object]]::new()
$script:UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:Allowed = @($script:UserSid, 'S-1-5-18', 'S-1-5-32-544')
$script:ProbeStarted = [DateTime]::UtcNow.ToString('o')
$script:ManagedNames = @('GraphGoblin.exe', 'GraphGoblin.exe.json', 'launcher.log', 'launcher.log.1', 'gateway.log', 'gateway.log.1')
$script:ReusableRoot = $null
$script:ReusableIdentity = $null

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class IndependentFixtureIdentity {
    [StructLayout(LayoutKind.Sequential)]
    struct Information {
        public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh,
            WriteLow, WriteHigh, Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Information information);
    public static string Read(string path) {
        using (var handle=CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
            if(handle.IsInvalid) throw new Win32Exception();
            Information value;
            if(!GetFileInformationByHandle(handle, out value)) throw new Win32Exception();
            ulong index=((ulong)value.IndexHigh << 32) | value.IndexLow;
            return value.Volume.ToString("X8") + ":" + index.ToString("X16");
        }
    }
    public static SafeFileHandle PinForAcl(string path) {
        var handle=CreateFile(path, 0x60080, 1, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
        if(handle.IsInvalid) throw new Win32Exception();
        return handle;
    }
}
'@

function Assert-True([bool]$Condition, [string]$Reason) {
    if (!$Condition) { throw [InvalidOperationException]::new($Reason) }
}

function Get-FixturePath([string]$Name) {
    $path = [IO.Path]::GetFullPath((Join-Path $script:FixtureRoot $Name))
    Assert-True ($path.StartsWith($script:FixtureRoot + '\', [StringComparison]::OrdinalIgnoreCase)) 'Fixture path escaped its boundary.'
    $path
}

function New-FixtureDirectory([string]$Name) {
    $path = Get-FixturePath $Name
    [void][IO.Directory]::CreateDirectory($path)
    $path
}

function Set-FixtureAcl([string]$Path, [bool]$Directory, [bool]$ExtraPrincipal = $false, [bool]$Protect = $true) {
    Assert-True ($Path.StartsWith($script:FixtureRoot + '\', [StringComparison]::OrdinalIgnoreCase)) 'ACL target escaped its boundary.'
    $security = if ($Directory) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
    Assert-True ((Get-Acl -LiteralPath $Path).GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $script:UserSid) 'The same-user fixture ownership premise was not established.'
    $security.SetAccessRuleProtection($Protect, $false)
    $inheritance = if ($Directory) { [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' } else { [Security.AccessControl.InheritanceFlags]::None }
    foreach ($sid in $script:Allowed) {
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new($sid), [Security.AccessControl.FileSystemRights]::FullControl,
            $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow))
    }
    if ($ExtraPrincipal) {
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new('S-1-1-0'), [Security.AccessControl.FileSystemRights]::Modify,
            $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow))
    }
    if ($Directory) { [IO.Directory]::SetAccessControl($Path, $security) }
    else { [IO.File]::SetAccessControl($Path, $security) }
}

function Get-NormalizedSecurity([string]$Path) {
    (Get-Acl -LiteralPath $Path).Sddl.Replace($script:UserSid, '<current-user>')
}

function Assert-PrivateAcl([string]$Path) {
    $acl = Get-Acl -LiteralPath $Path
    Assert-True $acl.AreAccessRulesProtected 'ACL inheritance was not removed.'
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    Assert-True ($rules.Count -eq 3) 'The private ACL does not have exactly three entries.'
    foreach ($rule in $rules) {
        Assert-True (!$rule.IsInherited) 'The private ACL contains an inherited entry.'
        Assert-True ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow) 'The private ACL contains an unexpected deny entry.'
        Assert-True ($script:Allowed -contains $rule.IdentityReference.Value) 'The private ACL grants an unexpected principal.'
        Assert-True (($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl) 'A required private principal lacks full control.'
    }
}

function Invoke-Probe([string]$Name, [scriptblock]$Action) {
    if ($Name -notmatch $ProbeFilter) { return }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    try {
        & $Action
        $script:Results.Add([ordered]@{ name = $Name; status = 'pass'; milliseconds = $watch.ElapsedMilliseconds })
    } catch {
        $script:PrivateErrors.Add([ordered]@{ name = $Name; exception = $_.Exception.ToString(); stack = $_.ScriptStackTrace })
        # Only harness assertion text is portable. Native exception messages can carry paths.
        $reason = if ($_.Exception -is [InvalidOperationException]) { $_.Exception.Message } else { 'Native probe raised an exception.' }
        $script:Results.Add([ordered]@{ name = $Name; status = 'fail'; reason = $reason; exceptionType = $_.Exception.GetType().Name; milliseconds = $watch.ElapsedMilliseconds })
    }
}

function Assert-Refuses([scriptblock]$Action) {
    $refused = $false
    try { & $Action | Out-Null } catch { $refused = $true }
    Assert-True $refused 'Unsafe input was accepted.'
}

$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$assemblyPath = Join-Path $resolvedOutput 'candidate.dll'
$compileLines = @(& $compiler /nologo /target:library /platform:x64 /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll "/out:$assemblyPath" $LauncherSource 2>&1)
$compileLines | Set-Content -LiteralPath (Join-Path $resolvedOutput 'private-compile-output.txt') -Encoding UTF8
if ($LASTEXITCODE -ne 0) { throw 'The native fixture library did not compile.' }
if ((Get-FileHash -LiteralPath $LauncherSource -Algorithm SHA256).Hash -ine $ExpectedSha256) { throw 'The candidate source changed during compilation.' }
$script:Assembly = [Reflection.Assembly]::LoadFrom($assemblyPath)
$script:LogRootType = $script:Assembly.GetType('GraphGoblin.Desktop.LogRoot', $true)
$script:InstallerRootType = $script:Assembly.GetType('GraphGoblin.Desktop.InstallerLogRoot', $true)
$script:Prepare = $script:InstallerRootType.GetMethod('Prepare', [Type[]]@([string], [string]))
$script:PrepareCheckpoint = $script:InstallerRootType.GetMethod('Prepare', [Type[]]@([string], [string], [Action[string]]))
if (!$script:Prepare) { throw 'The agreed public native preparation method was not found.' }
$script:Validate = $script:InstallerRootType.GetMethod('Validate', [Reflection.BindingFlags]'Public,Static')
$script:Admit = $script:LogRootType.GetMethod('Admit', [Reflection.BindingFlags]'Public,Static')

function Get-FixtureIdentity([string]$Path) { [IndependentFixtureIdentity]::Read($Path) }
function Prepare-Root([string]$Path, [string]$Expected) { $script:Prepare.Invoke($null, @($Path, $Expected)) }
function Prepare-Checkpoint([string]$Path, [string]$Expected, [Action[string]]$Checkpoint) { $script:PrepareCheckpoint.Invoke($null, @($Path, $Expected, $Checkpoint)) }
function Validate-Root([string]$Path, [string]$Expected) { $script:Validate.Invoke($null, @($Path, $Expected)) }
function Admit-Root([string]$Path) { $script:Admit.Invoke($null, @($Path)) }

function Assert-NativeAdmission([string]$Path) {
    $root = Admit-Root $Path
    foreach ($name in $script:ManagedNames | Where-Object { $_ -like '*.log*' }) {
        [void]$root.Entry($name)
    }
}

function Write-FixtureFile([string]$Path, [string]$Text = 'SYNTHETIC_PRIVATE_CANARY') {
    Assert-True ($Path.StartsWith($script:FixtureRoot + '\', [StringComparison]::OrdinalIgnoreCase)) 'File target escaped its boundary.'
    [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false))
}

function Get-FixtureState([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    [ordered]@{
        identity = Get-FixtureIdentity $Path
        acl = Get-NormalizedSecurity $Path
        digest = if ($item.PSIsContainer) { $null } else { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
        attributes = [int]$item.Attributes
        creationTicks = $item.CreationTimeUtc.Ticks
        writeTicks = $item.LastWriteTimeUtc.Ticks
    }
}

function Assert-StateUnchanged($Before, [string]$Path) {
    $after = Get-FixtureState $Path
    Assert-True ($after.identity -ceq $Before.identity) 'An unrelated fixture identity changed.'
    Assert-True ($after.acl -ceq $Before.acl) 'An unrelated fixture ACL changed.'
    Assert-True ($after.digest -ceq $Before.digest) 'An unrelated fixture byte digest changed.'
}

Invoke-Probe 'new root creation is private and passes native validation' {
    $parent = New-FixtureDirectory 'new-parent'
    Set-FixtureAcl $parent $true $true
    $parentBefore = Get-FixtureState $parent
    $root = Join-Path $parent 'install'
    $identity = Prepare-Root $root 'absent'
    Assert-True ($identity -ceq (Get-FixtureIdentity $root)) 'Preparation returned the wrong root identity.'
    Assert-PrivateAcl $root
    Validate-Root $root $identity
    Assert-NativeAdmission $root
    Assert-StateUnchanged $parentBefore $parent
}

Invoke-Probe 'reused root and all six leaves repaired with private byte-identical replacements' {
    $parent = New-FixtureDirectory 'reuse-parent'
    Set-FixtureAcl $parent $true $true
    $root = New-FixtureDirectory 'reuse-parent/install'
    $parentBefore = Get-FixtureState $parent
    $rootIdentity = Get-FixtureIdentity $root
    $states = @{}
    foreach ($name in $script:ManagedNames) {
        $path = Join-Path $root $name
        Write-FixtureFile $path ('SYNTHETIC_PRIVATE_CANARY_' + $name)
        if ($name -like '*1') { Set-FixtureAcl $path $false $true }
        [IO.File]::SetCreationTimeUtc($path, [DateTime]::SpecifyKind([DateTime]'2020-01-02T03:04:05', [DateTimeKind]::Utc))
        [IO.File]::SetLastWriteTimeUtc($path, [DateTime]::SpecifyKind([DateTime]'2021-02-03T04:05:06', [DateTimeKind]::Utc))
        $states[$name] = Get-FixtureState $path
    }
    Assert-Refuses { Admit-Root $root }
    Assert-Refuses { Validate-Root $root $rootIdentity }
    $actual = Prepare-Root $root $rootIdentity
    Assert-True ($actual -ceq $rootIdentity) 'Reused root identity changed.'
    Assert-PrivateAcl $root
    foreach ($name in $script:ManagedNames) {
        $path = Join-Path $root $name
        Assert-PrivateAcl $path
        Assert-True ((Get-FixtureIdentity $path) -cne $states[$name].identity) 'An unprivate leaf did not receive a new private inode.'
        Assert-True ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ceq $states[$name].digest) 'A repaired leaf changed bytes.'
        $after = Get-FixtureState $path
        Assert-True ($after.creationTicks -eq $states[$name].creationTicks -and $after.writeTicks -eq $states[$name].writeTicks -and $after.attributes -eq $states[$name].attributes) 'A replacement lost basic attributes or creation/write times.'
    }
    Validate-Root $root $rootIdentity
    Assert-NativeAdmission $root
    Assert-StateUnchanged $parentBefore $parent
    $script:ReusableRoot = $root
    $script:ReusableIdentity = $rootIdentity
}

Invoke-Probe 'repeat preparation is idempotent' {
    Assert-True ([bool]$script:ReusableRoot) 'The reusable fixture was not established.'
    $before = @{}
    $before['root'] = Get-FixtureState $script:ReusableRoot
    foreach ($name in $script:ManagedNames) { $before[$name] = Get-FixtureState (Join-Path $script:ReusableRoot $name) }
    [void](Prepare-Root $script:ReusableRoot $script:ReusableIdentity)
    Assert-StateUnchanged $before['root'] $script:ReusableRoot
    foreach ($name in $script:ManagedNames) { Assert-StateUnchanged $before[$name] (Join-Path $script:ReusableRoot $name) }
    Validate-Root $script:ReusableRoot $script:ReusableIdentity
}

Invoke-Probe 'existing root refuses absent identity without ACL mutation' {
    $root = New-FixtureDirectory 'existing-as-absent'
    Set-FixtureAcl $root $true $true
    $before = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root 'absent' }
    Assert-StateUnchanged $before $root
}

Invoke-Probe 'wrong root identity refuses without ACL mutation' {
    $root = New-FixtureDirectory 'wrong-identity'
    Set-FixtureAcl $root $true $true
    $before = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root '00000000:0000000000000001' }
    Assert-Refuses { Validate-Root $root '00000000:0000000000000001' }
    Assert-StateUnchanged $before $root
}

Invoke-Probe 'replaced selected root refuses without touching its replacement' {
    $root = New-FixtureDirectory 'replaced-root'
    Set-FixtureAcl $root $true $true
    $priorIdentity = Get-FixtureIdentity $root
    $retained = Get-FixturePath 'replaced-root-retained'
    [IO.Directory]::Move($root, $retained)
    [void][IO.Directory]::CreateDirectory($root)
    Set-FixtureAcl $root $true $true
    $replacement = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root $priorIdentity }
    Assert-StateUnchanged $replacement $root
}

foreach ($managedName in $script:ManagedNames) {
    Invoke-Probe ("hard-linked $managedName is refused and target preserved") {
        $caseName = 'hardlink-' + $managedName.Replace('.', '-')
        $root = New-FixtureDirectory ($caseName + '/install')
        Set-FixtureAcl $root $true $true
        $target = Get-FixturePath ($caseName + '/target.txt')
        Write-FixtureFile $target
        Set-FixtureAcl $target $false $true
        [void](New-Item -ItemType HardLink -Path (Join-Path $root $managedName) -Target $target)
        $before = Get-FixtureState $target
        $rootBefore = Get-FixtureState $root
        Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
        Assert-StateUnchanged $before $target
        Assert-StateUnchanged $rootBefore $root
    }
}

Invoke-Probe 'directory at a managed log name is refused without recursion' {
    $root = New-FixtureDirectory 'directory-leaf/install'
    Set-FixtureAcl $root $true $true
    $directory = New-FixtureDirectory 'directory-leaf/install/launcher.log'
    Set-FixtureAcl $directory $true $true
    $child = Join-Path $directory 'unrelated.txt'
    Write-FixtureFile $child
    Set-FixtureAcl $child $false $true
    $before = Get-FixtureState $child
    $rootBefore = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
    Assert-StateUnchanged $before $child
    Assert-StateUnchanged $rootBefore $root
}

Invoke-Probe 'junction at managed log name is refused and its target preserved' {
    $root = New-FixtureDirectory 'junction-leaf/install'
    Set-FixtureAcl $root $true $true
    $target = New-FixtureDirectory 'junction-leaf/target'
    Set-FixtureAcl $target $true $true
    $child = Join-Path $target 'unrelated.txt'
    Write-FixtureFile $child
    Set-FixtureAcl $child $false $true
    [void](New-Item -ItemType Junction -Path (Join-Path $root 'gateway.log') -Target $target)
    $before = Get-FixtureState $target
    $childBefore = Get-FixtureState $child
    $rootBefore = Get-FixtureState $root
    Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
    Assert-StateUnchanged $before $target
    Assert-StateUnchanged $childBefore $child
    Assert-StateUnchanged $rootBefore $root
}

foreach ($managedName in $script:ManagedNames) {
    Invoke-Probe ("exclusive $managedName refuses before the first ACL mutation") {
        $caseName = 'exclusive-' + $managedName.Replace('.', '-')
        $root = New-FixtureDirectory ($caseName + '/install')
        Set-FixtureAcl $root $true $true
        $path = Join-Path $root $managedName
        Write-FixtureFile $path
        Set-FixtureAcl $path $false $true
        $rootBefore = Get-FixtureState $root
        $leafBefore = Get-FixtureState $path
        $held = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        try { Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) } }
        finally { $held.Dispose() }
        Assert-StateUnchanged $rootBefore $root
        Assert-StateUnchanged $leafBefore $path
    }
}

Invoke-Probe 'selected root junction refuses and target is unchanged' {
    $target = New-FixtureDirectory 'root-junction/target'
    Set-FixtureAcl $target $true $true
    $leaf = Join-Path $target 'launcher.log'
    Write-FixtureFile $leaf
    Set-FixtureAcl $leaf $false $true
    $alias = Get-FixturePath 'root-junction/alias'
    [void](New-Item -ItemType Junction -Path $alias -Target $target)
    $targetBefore = Get-FixtureState $target
    $leafBefore = Get-FixtureState $leaf
    Assert-Refuses { Prepare-Root $alias (Get-FixtureIdentity $alias) }
    Assert-StateUnchanged $targetBefore $target
    Assert-StateUnchanged $leafBefore $leaf
}

Invoke-Probe 'parent junction spelling refuses and physical target is unchanged' {
    $parent = New-FixtureDirectory 'parent-junction/physical'
    Set-FixtureAcl $parent $true $true
    $root = New-FixtureDirectory 'parent-junction/physical/install'
    Set-FixtureAcl $root $true $true
    $alias = Get-FixturePath 'parent-junction/alias'
    [void](New-Item -ItemType Junction -Path $alias -Target $parent)
    $parentBefore = Get-FixtureState $parent
    $rootBefore = Get-FixtureState $root
    Assert-Refuses { Prepare-Root (Join-Path $alias 'install') (Get-FixtureIdentity $root) }
    Assert-StateUnchanged $parentBefore $parent
    Assert-StateUnchanged $rootBefore $root
}

Invoke-Probe 'ordinary file cannot be adopted as the root' {
    $path = Get-FixturePath 'file-as-root.txt'
    Write-FixtureFile $path
    Set-FixtureAcl $path $false $true
    $before = Get-FixtureState $path
    Assert-Refuses { Prepare-Root $path (Get-FixtureIdentity $path) }
    Assert-StateUnchanged $before $path
}

Invoke-Probe 'native sharing control still permits a late hard link' {
    $root = New-FixtureDirectory 'handle-link-premise'
    Set-FixtureAcl $root $true
    $path = Join-Path $root 'held.txt'
    Write-FixtureFile $path
    Set-FixtureAcl $path $false
    $before = Get-FixtureState $path
    $held = [IndependentFixtureIdentity]::PinForAcl($path)
    try {
        $blocked = $false
        try { [void](New-Item -ItemType HardLink -Path (Join-Path $root 'attempted-link.txt') -Target $path -ErrorAction Stop) }
        catch { $blocked = $true }
        Assert-True (!$blocked) 'The previously observed native sharing premise changed.'
    } finally { $held.Dispose() }
    Assert-StateUnchanged $before $path
}

Invoke-Probe 'unmanaged protected leaf and sibling stay untouched' {
    $root = New-FixtureDirectory 'scope/install'
    Set-FixtureAcl $root $true $true
    $unmanaged = Join-Path $root 'unmanaged.txt'
    Write-FixtureFile $unmanaged
    Set-FixtureAcl $unmanaged $false $true
    $sibling = New-FixtureDirectory 'scope/sibling'
    Set-FixtureAcl $sibling $true $true
    $unmanagedBefore = Get-FixtureState $unmanaged
    $siblingBefore = Get-FixtureState $sibling
    [void](Prepare-Root $root (Get-FixtureIdentity $root))
    Assert-StateUnchanged $unmanagedBefore $unmanaged
    Assert-StateUnchanged $siblingBefore $sibling
    Assert-PrivateAcl $root
}

Invoke-Probe 'validation refuses later root ACL broadening' {
    $root = New-FixtureDirectory 'validate-root'
    Set-FixtureAcl $root $true
    $id = Get-FixtureIdentity $root
    [void](Prepare-Root $root $id)
    Set-FixtureAcl $root $true $true
    Assert-Refuses { Validate-Root $root $id }
    Assert-Refuses { Admit-Root $root }
}

Invoke-Probe 'validation refuses later managed log ACL broadening' {
    $root = New-FixtureDirectory 'validate-leaf'
    Set-FixtureAcl $root $true
    $leaf = Join-Path $root 'gateway.log'
    Write-FixtureFile $leaf
    Set-FixtureAcl $leaf $false
    $id = Get-FixtureIdentity $root
    [void](Prepare-Root $root $id)
    Set-FixtureAcl $leaf $false $true
    Assert-Refuses { Validate-Root $root $id }
    Assert-Refuses { (Admit-Root $root).Entry('gateway.log') }
}

if ($ExtensionPath) { & ([ScriptBlock]::Create([IO.File]::ReadAllText($ExtensionPath))) }
if ($AdditionalExtensionPath) { & ([ScriptBlock]::Create([IO.File]::ReadAllText($AdditionalExtensionPath))) }

$receipt = [ordered]@{
    schema = 1
    candidateCommit = $CandidateCommit
    launcherSha256 = $ExpectedSha256.ToLowerInvariant()
    startedUtc = $script:ProbeStarted
    endedUtc = [DateTime]::UtcNow.ToString('o')
    platform = 'Windows native .NET Framework'
    powerShellVersion = $PSVersionTable.PSVersion.ToString()
    fixtureBoundary = 'fresh same-user fixtures only'
    tests = @($script:Results.ToArray())
    result = if (@($script:Results | Where-Object { $_.status -eq 'fail' }).Count) { 'fail' } else { 'pass' }
}
$receipt | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $resolvedOutput 'results.json') -Encoding UTF8
$script:PrivateErrors.ToArray() | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $resolvedOutput 'private-diagnostics.json') -Encoding UTF8
$receipt | ConvertTo-Json -Depth 12
if ($receipt.result -eq 'fail') { exit 1 }
