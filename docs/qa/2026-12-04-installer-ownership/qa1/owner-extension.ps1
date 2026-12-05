# Focused independent owner-creation and publication checks. All objects are synthetic.
function Assert-CurrentOwner([string]$Path) {
    Assert-True ((Get-Acl -LiteralPath $Path).GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $script:UserSid) 'A new private object is not owned by the current user.'
}

$installerTokens = $null; $installerErrors = $null
Assert-True ((Get-FileHash -LiteralPath $InstallerSource -Algorithm SHA256).Hash -ieq $ExpectedInstallerSha256) 'The installer source drifted before focused extraction.'
$installerAst = [Management.Automation.Language.Parser]::ParseFile($InstallerSource, [ref]$installerTokens, [ref]$installerErrors)
Assert-True ($installerErrors.Count -eq 0) 'The bound installer failed to parse.'
foreach ($functionName in @('Initialize-InstallerPaths', 'Get-InstallerPath', 'Get-InstallerDigest', 'Test-InstallerFile', 'Publish-LauncherArtifacts')) {
    $definition = $installerAst.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $functionName }, $false)
    Assert-True ([bool]$definition) 'An expected production helper was absent.'
    . ([ScriptBlock]::Create($definition.Extent.Text))
}
Initialize-InstallerPaths

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;
public static class IndependentOwnerCreation {
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Length; public IntPtr Descriptor; public int Inherit; }
    [StructLayout(LayoutKind.Sequential)] struct SidAndAttributes { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential)] struct TokenGroups { public uint Count; public SidAndAttributes First; }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out SafeFileHandle token);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetTokenInformation(SafeFileHandle token,int kind,IntPtr buffer,int length,out int needed);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectory(string path,ref SecurityAttributes security);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,ref SecurityAttributes security,uint disposition,uint flags,IntPtr template);
    public static string EligibleGroup() {
        SafeFileHandle token;
        if(!OpenProcessToken(GetCurrentProcess(),8,out token)) throw new Win32Exception();
        using(token) {
            int needed; GetTokenInformation(token,2,IntPtr.Zero,0,out needed);
            IntPtr buffer=Marshal.AllocHGlobal(needed);
            try {
                if(!GetTokenInformation(token,2,buffer,needed,out needed)) throw new Win32Exception();
                int count=Marshal.ReadInt32(buffer);
                int offset=(int)Marshal.OffsetOf(typeof(TokenGroups),"First");
                int size=Marshal.SizeOf(typeof(SidAndAttributes));
                for(int index=0;index<count;index++) {
                    var group=(SidAndAttributes)Marshal.PtrToStructure(IntPtr.Add(buffer,offset+index*size),typeof(SidAndAttributes));
                    if((group.Attributes & 0x1c)==0x0c) return new SecurityIdentifier(group.Sid).Value;
                }
                return null;
            } finally { Marshal.FreeHGlobal(buffer); }
        }
    }
    // The owner is specified in a CREATE_NEW descriptor only. Existing owners are never edited.
    public static void Create(string path,string owner,bool directory) {
        FileSystemSecurity security=directory ? (FileSystemSecurity)new DirectorySecurity() : new FileSecurity();
        security.SetOwner(new SecurityIdentifier(owner)); security.SetAccessRuleProtection(true,false);
        foreach(var sid in new[]{WindowsIdentity.GetCurrent().User,new SecurityIdentifier("S-1-5-18"),new SecurityIdentifier("S-1-5-32-544")})
            security.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,
                directory ? InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit : InheritanceFlags.None,
                PropagationFlags.None,AccessControlType.Allow));
        byte[] bytes=security.GetSecurityDescriptorBinaryForm(); IntPtr descriptor=Marshal.AllocHGlobal(bytes.Length);
        try {
            Marshal.Copy(bytes,0,descriptor,bytes.Length);
            var attributes=new SecurityAttributes{Length=Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=descriptor};
            if(directory) { if(!CreateDirectory(path,ref attributes)) throw new Win32Exception(); }
            else using(var file=CreateFile(path,0x40000000,1,ref attributes,1,0,IntPtr.Zero)) { if(file.IsInvalid) throw new Win32Exception(); }
        } finally { Marshal.FreeHGlobal(descriptor); }
    }
}
'@

$ownerToken = [Security.Principal.WindowsIdentity]::GetCurrent()
$script:EligibleOwnerGroup = [IndependentOwnerCreation]::EligibleGroup()
$ownerEnvironment = [ordered]@{
    schema = 1
    defaultOwnerCategory = if ($ownerToken.Owner.Value -ceq $ownerToken.User.Value) { 'current-user' } else { 'group' }
    ownerEligibleGroupAvailable = [bool]$script:EligibleOwnerGroup
    privilegesEnabledByProbe = $false
    tokenChangedByProbe = $false
}
$ownerEnvironment | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:FixtureRoot 'owner-environment.json') -Encoding UTF8

Invoke-Probe 'owner supplement new root and six copied leaves select current user at creation' {
    $root = Get-FixturePath 'owner-fresh/install'
    [void](Prepare-Root $root 'absent')
    Assert-CurrentOwner $root
    Assert-PrivateAcl $root
    $broad = New-FixtureDirectory 'owner-copies/install'
    Set-FixtureAcl $broad $true $true
    foreach ($name in $script:ManagedNames) {
        $path = Join-Path $broad $name
        Write-FixtureFile $path ('SYNTHETIC_PRIVATE_CANARY_' + $name)
        Set-FixtureAcl $path $false $true
    }
    [void](Prepare-Root $broad (Get-FixtureIdentity $broad))
    Assert-CurrentOwner $broad
    foreach ($name in $script:ManagedNames) { Assert-CurrentOwner (Join-Path $broad $name); Assert-PrivateAcl (Join-Path $broad $name) }
}

Invoke-Probe 'owner supplement factory compiler and serializer retain current-user-owned inode identities' {
    $parent = New-FixtureDirectory 'owner-stage-parent'
    Set-FixtureAcl $parent $true $true
    $parentBefore = Get-FixtureState $parent
    $stage = Join-Path $parent 'private-stage'
    [void][GraphGoblin.Installation.Paths]::CreatePrivateStage($stage)
    Assert-CurrentOwner $stage
    Assert-PrivateAcl $stage
    $exe = Join-Path $stage 'GraphGoblin.exe'
    $config = $exe + '.json'
    [void][GraphGoblin.Installation.Paths]::CreatePrivateFile($exe)
    [void][GraphGoblin.Installation.Paths]::CreatePrivateFile($config)
    $exeId = Get-FixtureIdentity $exe
    $configId = Get-FixtureIdentity $config
    foreach ($path in @($exe,$config)) { Assert-CurrentOwner $path; Assert-PrivateAcl $path }
    $compilerOutput = @(& $compiler /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll "/out:$exe" $LauncherSource 2>&1)
    Assert-True ($LASTEXITCODE -eq 0) 'The native compiler refused the precreated private output.'
    Assert-True ((Get-FixtureIdentity $exe) -ceq $exeId) 'The native compiler replaced its precreated private inode.'
    foreach ($sequence in @(1,2)) {
        [IO.File]::WriteAllText($config, (([ordered]@{ synthetic = $true; sequence = $sequence }) | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
        Assert-True ((Get-FixtureIdentity $config) -ceq $configId) 'Serialization replaced its precreated private inode.'
        Assert-CurrentOwner $config
        Assert-PrivateAcl $config
    }
    Assert-CurrentOwner $exe
    Assert-PrivateAcl $exe
    Assert-StateUnchanged $parentBefore $parent
}

Invoke-Probe 'owner supplement creation refuses existing targets without owner or ACL takeover' {
    $root = New-FixtureDirectory 'owner-existing/install'
    Set-FixtureAcl $root $true $true
    $leaf = Join-Path $root 'GraphGoblin.exe'
    Write-FixtureFile $leaf
    Set-FixtureAcl $leaf $false $true
    $rootBefore = Get-FixtureState $root
    $leafBefore = Get-FixtureState $leaf
    $ownerBefore = (Get-Acl -LiteralPath $leaf).GetOwner([Security.Principal.SecurityIdentifier]).Value
    Assert-Refuses { [GraphGoblin.Installation.Paths]::CreatePrivateStage($root) }
    Assert-Refuses { [GraphGoblin.Installation.Paths]::CreatePrivateFile($leaf) }
    Assert-Refuses { Prepare-Root $root 'absent' }
    Assert-StateUnchanged $rootBefore $root
    Assert-StateUnchanged $leafBefore $leaf
    Assert-True ((Get-Acl -LiteralPath $leaf).GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $ownerBefore) 'Creation changed an existing target owner.'
}

if ($script:EligibleOwnerGroup) {
    Invoke-Probe 'owner supplement group-owned existing root refuses without implicit takeover' {
        $parent = New-FixtureDirectory 'group-root'
        $root = Join-Path $parent 'install'
        [IndependentOwnerCreation]::Create($root,$script:EligibleOwnerGroup,$true)
        $before = Get-FixtureState $root
        Assert-True ((Get-Acl -LiteralPath $root).GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $script:EligibleOwnerGroup) 'The group-owner fixture premise failed.'
        Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
        Assert-StateUnchanged $before $root
        Assert-True ((Get-Acl -LiteralPath $root).GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $script:EligibleOwnerGroup) 'An existing group owner was changed.'
    }
    Invoke-Probe 'owner supplement group-owned existing leaf refuses before root repair' {
        $root = New-FixtureDirectory 'group-leaf/install'
        Set-FixtureAcl $root $true $true
        $leaf = Join-Path $root 'launcher.log'
        [IndependentOwnerCreation]::Create($leaf,$script:EligibleOwnerGroup,$false)
        Write-FixtureFile $leaf
        $rootBefore = Get-FixtureState $root
        $leafBefore = Get-FixtureState $leaf
        Assert-Refuses { Prepare-Root $root (Get-FixtureIdentity $root) }
        Assert-StateUnchanged $rootBefore $root
        Assert-StateUnchanged $leafBefore $leaf
        Assert-True ((Get-Acl -LiteralPath $leaf).GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $script:EligibleOwnerGroup) 'An existing group leaf owner was changed.'
    }
}

function New-PublicationArtifact([string]$Original, [string]$Staged, [string]$Backup) {
    $originalIdentity = Get-InstallerPath $Original
    $stageIdentity = Get-InstallerPath $Staged
    [pscustomobject]@{
        Original = $originalIdentity
        OriginalDigest = Get-InstallerDigest $Original
        Staged = $Staged
        StageId = $stageIdentity.Id
        StageDigest = Get-InstallerDigest $Staged
        Backup = $Backup
    }
}

Invoke-Probe 'publication supplement exact production helper publishes private outputs and preserves original aliases' {
    $root = New-FixtureDirectory 'publication-positive/install'
    Set-FixtureAcl $root $true
    $stage = Join-Path $root 'stage'
    [void][GraphGoblin.Installation.Paths]::CreatePrivateStage($stage)
    $aliasRoot = New-FixtureDirectory 'publication-positive/aliases'
    $artifacts = @()
    $old = @{}
    $fresh = @{}
    foreach ($name in @('GraphGoblin.exe','GraphGoblin.exe.json')) {
        $target = Join-Path $root $name
        Write-FixtureFile $target ('SYNTHETIC_OLD_' + $name)
        Set-FixtureAcl $target $false
        $old[$name] = Get-FixtureState $target
        [void](New-Item -ItemType HardLink -Path (Join-Path $aliasRoot $name) -Target $target)
        $candidate = Join-Path $stage $name
        [void][GraphGoblin.Installation.Paths]::CreatePrivateFile($candidate)
        Write-FixtureFile $candidate ('SYNTHETIC_NEW_' + $name)
        $fresh[$name] = Get-FixtureState $candidate
        $artifacts += New-PublicationArtifact $target $candidate ($candidate + '.previous')
    }
    Assert-True ((Publish-LauncherArtifacts -Artifacts $artifacts) -ceq 'published') 'The native production publication helper did not publish.'
    foreach ($name in @('GraphGoblin.exe','GraphGoblin.exe.json')) {
        $target = Join-Path $root $name
        Assert-CurrentOwner $target
        Assert-PrivateAcl $target
        $after = Get-FixtureState $target
        Assert-True ($after.identity -ceq $fresh[$name].identity -and $after.digest -ceq $fresh[$name].digest) 'Publication changed the prepared private output identity or bytes.'
        Assert-StateUnchanged $old[$name] (Join-Path $aliasRoot $name)
        Assert-StateUnchanged $old[$name] (Join-Path $stage ($name + '.previous'))
    }
}

Invoke-Probe 'publication supplement changed second output restores first without owner takeover' {
    $root = New-FixtureDirectory 'publication-refusal/install'
    Set-FixtureAcl $root $true
    $stage = Join-Path $root 'stage'
    [void][GraphGoblin.Installation.Paths]::CreatePrivateStage($stage)
    $artifacts = @()
    $before = @{}
    foreach ($name in @('GraphGoblin.exe','GraphGoblin.exe.json')) {
        $target = Join-Path $root $name
        Write-FixtureFile $target ('SYNTHETIC_OLD_' + $name)
        Set-FixtureAcl $target $false
        $before[$name] = Get-FixtureState $target
        $candidate = Join-Path $stage $name
        [void][GraphGoblin.Installation.Paths]::CreatePrivateFile($candidate)
        Write-FixtureFile $candidate ('SYNTHETIC_NEW_' + $name)
        $artifacts += New-PublicationArtifact $target $candidate ($candidate + '.previous')
    }
    $changed = Join-Path $root 'GraphGoblin.exe.json'
    Write-FixtureFile $changed 'SYNTHETIC_CHANGED_AFTER_PREFLIGHT'
    $changedState = Get-FixtureState $changed
    Assert-True ((Publish-LauncherArtifacts -Artifacts $artifacts) -ceq 'restored') 'Publication did not restore the already-published first artifact.'
    Assert-StateUnchanged $before['GraphGoblin.exe'] (Join-Path $root 'GraphGoblin.exe')
    Assert-StateUnchanged $changedState $changed
    Assert-CurrentOwner (Join-Path $root 'GraphGoblin.exe')
    Assert-CurrentOwner $changed
}
