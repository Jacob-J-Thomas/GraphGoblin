# Re-enroll a built checkout using the existing Windows installation's inputs.
# Never launches Chrome, starts/stops a gateway, or writes to the data directory.
[CmdletBinding()]
param(
    [ValidateSet('Inspect','Apply','Verify','Rollback')][string]$Action = 'Inspect',
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'GraphGoblin\Launcher'),
    [string]$PwaShortcut = (Join-Path ([Environment]::GetFolderPath('Programs')) 'Chrome Apps\GraphGoblin.lnk'),
    [ValidateRange(1,300)][int]$StartupTimeoutSeconds,
    [switch]$Offline,
    [ValidatePattern('^[0-9a-f]{32}$')][string]$Snapshot
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows is required.' }
if ($Action -eq 'Rollback' -and !$Snapshot) { throw 'Supply the snapshot ID printed by the upgrade.' }
if ($Action -ne 'Apply' -and $PSBoundParameters.ContainsKey('StartupTimeoutSeconds')) {
    throw 'Only Apply may change the startup allowance.'
}
$updateRoot = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
$chromeLink = [IO.Path]::GetFullPath($PwaShortcut)
$allowance = $StartupTimeoutSeconds
$installer = Join-Path $PSScriptRoot 'install-windows-launcher.ps1'
. $installer -LoadSupportOnly
Initialize-InstallerPaths

function Get-UpdateFile([string]$Path, [switch]$Directory) {
    $entry = Get-InstallerPath $Path
    if (!$entry.Id -or $entry.IsDirectory -ne [bool]$Directory -or $entry.IsLink -or $entry.Path -ine $Path) {
        throw 'The update requires regular, unaliased files and folders.'
    }
    $entry
}

function Read-UpdateSettings([string]$Path) {
    $null = Get-UpdateFile $Path
    if ((Get-Item -LiteralPath $Path).Length -gt 1048576) { throw 'Launcher settings exceed the allowed size.' }
    try { $settings = [IO.File]::ReadAllText($Path) | ConvertFrom-Json }
    catch { throw 'Could not read the launcher settings. Recover the original pair before upgrading.' }
    if ($settings.Enrollment.Version -ne 2 -or !$settings.Repo -or !$settings.DataDir -or
        !$settings.Node -or $settings.Port -notin (1..65535) -or $null -eq $settings.Environment) {
        throw 'Unsupported launcher settings. Re-enroll deliberately with the documented installer.'
    }
    foreach ($item in $settings.Environment.psobject.Properties) {
        if ($item.Name -cnotmatch '^GG_[A-Za-z0-9_]+$' -or $item.Name -in 'GG_MASTER_KEY','GG_JEV_API_KEY','GG_HOST','GG_PORT','GG_DATA_DIR','GG_WEB_DIST','GG_WINDOWS_LAUNCHER_LOG_DIR' -or
            $item.Value -isnot [string]) { throw 'Unsupported or sensitive launcher environment override. Nothing was upgraded.' }
    }
    $settings
}

function Get-LaunchObservation($Settings, [string]$Mode) {
    $helper = Join-Path $Settings.Repo 'apps\api\dist\instance-identity.js'
    $result = Invoke-InstallerProcess $Settings.Node @($helper,$Mode) 120 $Settings
    if ($result.Code -ne 0 -or $result.Stderr -or $result.Stdout.Length -gt 32768) { throw 'The built API identity helper failed.' }
    try { $result.Stdout | ConvertFrom-Json } catch { throw 'Invalid API identity response.' }
}

function Get-RunningIdentity([int]$Port) {
    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if (!($listeners | Where-Object Port -eq $Port)) { return $null }
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/healthz")
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 4500
    $request.ReadWriteTimeout = 4500
    $response = $null
    try {
        $response = $request.GetResponse()
        if ([int]$response.StatusCode -ne 200) { throw }
        [pscustomobject]@{
            Launch = $response.Headers['X-GraphGoblin-Launch-Identity']
            Instance = $response.Headers['X-GraphGoblin-Instance']
        }
    } catch { throw 'Port occupied and gateway identity unavailable. No automatic replacement is safe.' }
    finally { if ($response) { $response.Dispose() } }
}

function Confirm-UpdateVenue {
    $live = Get-RunningIdentity $priorLauncher.Port
    if ($Offline) {
        if ($live -or (Get-LaunchObservation $priorLauncher '--store-state').state -cne 'free' -or
            (Get-RunningIdentity $priorLauncher.Port)) { throw 'Offline update requires a free port and a released store.' }
    } elseif (!$live -or $live.Launch -cne $expected.launch -or $live.Instance -cne $expected.instance) {
        throw 'The running gateway does not match the enrolled launch and instance. Use a deliberate managed drain and an offline upgrade.'
    }
}

# Compare the shell and every referenced Vite entry with the installed checkout.
# Never follow an untrusted origin, redirect or proxy, or request a path from the network.
function Test-ApplicationAssets([int]$Port,[string]$Repo) {
    $webRoot=Join-Path $Repo 'apps\web\dist'
    $index=Get-UpdateFile (Join-Path $webRoot 'index.html')
    if ((Get-Item -LiteralPath $index.Path).Length -gt 1048576) {throw 'Unexpected application shell size.'}
    $html=[IO.File]::ReadAllText($index.Path)
    $references=@([regex]::Matches($html,'(?:src|href)=["''](/app/assets/[^"'']+\.(?:js|css))["'']')|ForEach-Object {$_.Groups[1].Value}|Sort-Object -Unique)
    if (!$references.Count -or $references.Count -gt 48 -or !($references -match '\.js$')) {throw 'Expected Vite entry points were not found.'}
    $result=@()
    foreach($route in (@('/app/')+$references)) {
        if($route -eq '/app/') {
            $leaf=$index
            $required='^text/html'
        } else {
            if ($route -cnotmatch '^/app/assets/[A-Za-z0-9_-]{1,160}\.(js|css)$') {throw 'Unexpected web asset location.'}
            $leaf=Get-UpdateFile (Join-Path $webRoot $route.Substring(5))
            $required=if ($route.EndsWith('.css')) {'^text/css'} else {'^(application|text)/javascript'}
        }
        $size=(Get-Item -LiteralPath $leaf.Path).Length
        if (!$size -or $size -gt 33554432) {throw 'Invalid web entry size.'}
        $request=[Net.HttpWebRequest]::Create("http://127.0.0.1:$Port$route")
        $request.Proxy=$null
        $request.AllowAutoRedirect=$false
        $request.Timeout=5000
        $request.ReadWriteTimeout=5000
        $response=$null
        $hasher=[Security.Cryptography.SHA256]::Create()
        try {
            $response=$request.GetResponse()
            if ([int]$response.StatusCode -ne 200 -or $response.ContentLength -ne $size -or $response.ContentType -notmatch $required) {throw 'Application mismatch'}
            $actual=[BitConverter]::ToString($hasher.ComputeHash($response.GetResponseStream())).Replace('-','')
            if ($actual -cne (Get-InstallerDigest $leaf.Path).Replace('-','')) {throw 'Application mismatch'}
            $result+=[pscustomobject]@{path=$route;status=200;sha256=$actual;bytes=$size}
        } catch {throw 'The running application shell or its bundles do not match the built checkout. Complete the build and a managed restart before relying on readiness.'}
        finally {if ($response) {$response.Dispose()}; $hasher.Dispose()}
    }
    $result
}

function Get-ShortcutProof {
    $proof = [ordered]@{}
    $paths = [ordered]@{ ChromePwa = $chromeLink }
    if ($updateRoot -ieq [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'GraphGoblin\Launcher'))) {
        $paths.Desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'GraphGoblin.lnk'
        $paths.StartMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'GraphGoblin.lnk'
        $paths.Taskbar = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\GraphGoblin.lnk'
    }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in $paths.GetEnumerator()) {
        if (![IO.File]::Exists($link.Value)) { $proof[$link.Key] = 'absent'; continue }
        $identity = Get-UpdateFile $link.Value
        $target = $shell.CreateShortcut($link.Value)
        if ($link.Key -eq 'ChromePwa') {
            if ($target.TargetPath -ine $priorLauncher.ChromeProxy -or !$target.Arguments.Contains($priorLauncher.ChromeAppId) -or
                !$target.Arguments.Contains($priorLauncher.ChromeProfile)) { throw 'The PWA source differs from the existing profile or app.' }
        } elseif ($target.TargetPath -ine $binary) { throw 'A GraphGoblin shortcut targets a different installation.' }
        $proof[$link.Key] = (Get-InstallerDigest $identity.Path).Replace('-','')
    }
    $proof
}

function Get-PairHashes {
    @((Get-InstallerDigest $binary),(Get-InstallerDigest $settingsPath))
}

function Confirm-UpdatedPair([string]$Candidate, [string]$SettingsPath, [int]$Timeout) {
    $next = Read-UpdateSettings $SettingsPath
    foreach ($key in 'Repo','Node','DataDir','Port','ChromeProxy','ChromeProfile','ChromeAppId','IconLocation','PwaAppUserModelId','LauncherAppUserModelId','WindowTimeoutSeconds') {
        if ($priorLauncher.$key -cne $next.$key) { throw "The candidate changed the configured $key." }
    }
    if ($next.StartupTimeoutSeconds -ne $Timeout -or $next.Enrollment.Version -ne 2 -or
        $next.Enrollment.Launch -cne $expected.launch -or $next.Enrollment.Inputs -cne $priorLauncher.Enrollment.Inputs) {
        throw 'The candidate enrollment or settings differ from the approved upgrade.'
    }
    foreach ($k in 'DataDir','Database','Lookup','Target') {
        if ($priorLauncher.Enrollment.$k -cne $next.Enrollment.$k -or $next.Enrollment.$k -cne $expected.$k) {
            throw 'The store location changed. Inspect the configured storage before upgrading.'
        }
    }
    $valid = Invoke-InstallerProcess $Candidate @('--validate-install','--config',$SettingsPath) 25
    if ($valid.Code -ne 0 -or $valid.Stderr -or $valid.Stdout) { throw 'Native installation validation refused the pair.' }
}

function Confirm-ShortcutProof {
    if ((Get-ShortcutProof | ConvertTo-Json -Compress) -cne ($links | ConvertTo-Json -Compress)) {
        throw 'Shortcut identity changed during the operation. Stop and inspect the installation.'
    }
}

function New-PrivateCopy([string]$Source, [string]$Destination) {
    $copy = [GraphGoblin.Installation.Paths]::CreatePrivateFile($Destination)
    [IO.File]::WriteAllBytes($Destination, [IO.File]::ReadAllBytes($Source))
    if (!(Test-InstallerFile (Get-InstallerPath $Destination) $copy.Id (Get-InstallerDigest $Source))) {
        throw 'Snapshot identity changed while copying.'
    }
    $copy
}

function Restore-LauncherPair {
    $backup = Join-Path $updateRoot "upgrade-$Snapshot"
    $null = Get-UpdateFile $backup -Directory
    $manifestPath = Join-Path $backup 'receipt.json'
    $null = Get-UpdateFile $manifestPath
    $record = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
    if ($record.version -ne 2) { throw 'A snapshot from another enrollment version cannot be restored. Use a verified v2 release.' }
    if ($record.root -cne $rootId -or $record.id -cne $Snapshot -or ($record.after -join '/') -cne ((Get-PairHashes) -join '/')) {
        throw 'The update snapshot does not apply to the installed files. Review the intervening changes.'
    }
    $cache = [GraphGoblin.Installation.Paths]::CreatePrivateStage((Join-Path $backup ('restore-' + [guid]::NewGuid().ToString('N'))))
    $files = @(foreach ($i in 0,1) {
        $leaf = @('GraphGoblin.exe','GraphGoblin.exe.json')[$i]
        $source = Get-UpdateFile (Join-Path $backup "$leaf.previous")
        if ((Get-InstallerDigest $source.Path) -cne $record.before[$i]) { throw 'Damaged rollback artifact.' }
        $copy = New-PrivateCopy $source.Path (Join-Path $cache.Path $leaf)
        [pscustomobject]@{ Original = Get-UpdateFile (Join-Path $updateRoot $leaf); OriginalDigest = $record.after[$i]
            Staged = $copy.Path; StageId = $copy.Id; StageDigest = $record.before[$i]; Backup = $copy.Path + '.replacement' }
    })
    $timeout = (Read-UpdateSettings $files[1].Staged).StartupTimeoutSeconds
    Confirm-UpdatedPair $files[0].Staged $files[1].Staged $timeout
    Confirm-UpdateVenue
    $outcome = Publish-LauncherArtifacts -Artifacts $files -VerifyPair {
        Confirm-UpdatedPair $binary $settingsPath $timeout
        Confirm-ShortcutProof
        Confirm-UpdateVenue
    }
    if ($outcome -ne 'published') { throw "Rollback failed ($outcome). Retain the private snapshot for recovery." }
}

$rootId = (Get-UpdateFile $updateRoot -Directory).Id
$binary = Join-Path $updateRoot 'GraphGoblin.exe'
$settingsPath = "$binary.json"
$null = Get-UpdateFile $binary
function Test-FinishedRefusal($Process) {
    # This never authorizes stopping a process. A prior launcher which already
    # reported a terminal refusal may retain a modal dialog and current directory.
    try {
        $log = Get-UpdateFile (Join-Path $updateRoot 'launcher.log')
        if ((Get-Item -LiteralPath $log.Path).Length -gt 262144) { return $false }
        $entry=Get-Content -LiteralPath $log.Path -Tail 1 -Encoding UTF8 | ConvertFrom-Json
        $time=([datetimeoffset]$entry.time).UtcDateTime
        $start=$Process.StartTime.ToUniversalTime()
        return ($entry.pid -eq $Process.Id -and $entry.stage -ceq 'gateway' -and $entry.outcome -ceq 'refused' -and
            $entry.code -in 'helper-invalid','foreign-listener','upgrade-required' -and $entry.config -eq $settingsPath -and
            $time -ge $start -and $time -le $start.AddMinutes(10) -and $time -le [datetime]::UtcNow.AddSeconds(-10) -and
            $Process.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId)
    } catch {return $false}
}
$openLaunchers=@(Get-Process -Name GraphGoblin -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $binary})
$inUse=$openLaunchers.Count -gt 0
$inactive=$openLaunchers.Count -eq 1 -and (Test-FinishedRefusal $openLaunchers[0])
if ($inUse -and ($Action -eq 'Rollback' -or ($Action -eq 'Apply' -and (!$Offline -or !$inactive)))) {
    throw 'Finish the current launcher operation before a coordinated upgrade. No process was stopped.'
}
$before = Get-PairHashes
$priorLauncher = Read-UpdateSettings $settingsPath
if (!$allowance) { $allowance = $priorLauncher.StartupTimeoutSeconds }
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $storeId = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($priorLauncher.DataDir.ToUpperInvariant()))).Replace('-','').ToLowerInvariant()
} finally { $sha.Dispose() }
$held = @()
try {
    foreach ($name in "Local\GraphGoblin.Launch.$storeId","Local\GraphGoblin.Port.$($priorLauncher.Port)") {
        $lock = [Threading.Mutex]::new($false,$name)
        try { $acquired = $lock.WaitOne(5000) } catch [Threading.AbandonedMutexException] { $acquired = $true }
        if (!$acquired) { $lock.Dispose(); throw 'Startup or a coordinated update is in progress. Wait for it to finish.' }
        $held += $lock
    }
    if (($before -join '/') -cne ((Get-PairHashes) -join '/')) { throw 'The installed pair changed before the update lock was acquired.' }
    $links = Get-ShortcutProof
    $expected = Get-LaunchObservation $priorLauncher '--launch-enrollment'
    if ($expected.version -ne 2 -or $expected.launch -cnotmatch '^v2:[a-f0-9]{64}$' -or
        $expected.instance -cnotmatch '^[a-f0-9]{64}$') { throw 'Upgrade required. Build the matching API and launcher together.' }
    if ($Action -ne 'Inspect') { Confirm-UpdateVenue }
    if ($Action -eq 'Apply') {
        $overrides = @{}
        foreach ($item in $priorLauncher.Environment.psobject.Properties) { $overrides[$item.Name] = $item.Value }
        $Snapshot = [guid]::NewGuid().ToString('N')
        $upgradeCheck = {
            param($phase, $pair)
            Confirm-ShortcutProof
            Confirm-UpdateVenue
            if ((Get-UpdateFile $updateRoot -Directory).Id -cne $rootId) { throw 'Installation directory changed.' }
            if ($phase -eq 'staged') {
                if (($before -join '/') -cne ((Get-PairHashes) -join '/')) { throw 'Previous configuration changed.' }
                Confirm-UpdatedPair $pair[0].Staged $pair[1].Staged $allowance
                $saved = [GraphGoblin.Installation.Paths]::CreatePrivateStage((Join-Path $updateRoot "upgrade-$Snapshot"))
                foreach ($leaf in 'GraphGoblin.exe','GraphGoblin.exe.json') {
                    $null = New-PrivateCopy (Join-Path $updateRoot $leaf) (Join-Path $saved.Path "$leaf.previous")
                }
                if ($inactive) {
                    # Keep the mapped image in the protected snapshot. Windows
                    # must permit the same verified Replace transaction as usual.
                    $pair[0].Backup=Join-Path $saved.Path 'resident-image.previous'
                }
                $receipt = [ordered]@{ id=$Snapshot; root=$rootId; version=$priorLauncher.Enrollment.Version; before=$before; after=@($pair.StageDigest) }
                $marker = [GraphGoblin.Installation.Paths]::CreatePrivateFile((Join-Path $saved.Path 'receipt.json'))
                [IO.File]::WriteAllText($marker.Path, ($receipt | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
            } else {
                Confirm-UpdatedPair $binary $settingsPath $allowance
            }
        }
        & $installer -NoShortcuts -InstallDir $updateRoot -DataDir $priorLauncher.DataDir -Port $priorLauncher.Port -RepoPath $priorLauncher.Repo -NodePath $priorLauncher.Node -Environment $overrides -StartupTimeoutSeconds $allowance -WindowTimeoutSeconds $priorLauncher.WindowTimeoutSeconds -PwaShortcut $chromeLink -VerifyUpgrade $upgradeCheck | Out-Null
    }
    if ($Action -eq 'Rollback') { Restore-LauncherPair }
    if ($Action -eq 'Verify') { Confirm-UpdatedPair $binary $settingsPath $allowance }
    Confirm-ShortcutProof
    $installed = Read-UpdateSettings $settingsPath
    $running = Get-RunningIdentity $priorLauncher.Port
    $assets=@()
    if ($Action -eq 'Verify' -and !$Offline) {
        $assets=@(Test-ApplicationAssets $priorLauncher.Port $priorLauncher.Repo)
        Confirm-UpdateVenue
    }
    [pscustomobject]@{
        Assets=$assets
        Action=$Action; LauncherOpen=$inUse; TerminalRefusal=$inactive; Snapshot=$Snapshot; PreviousVersion=$priorLauncher.Enrollment.Version; Version=$installed.Enrollment.Version
        UpgradeRequired=($installed.Enrollment.Version -ne 2 -or $installed.Enrollment.Launch -cne $expected.launch)
        Port=$priorLauncher.Port; StartupTimeoutSeconds=$installed.StartupTimeoutSeconds; StoreUnchanged=($installed.Enrollment.Target -ceq $priorLauncher.Enrollment.Target)
        Running=[bool]$running; LaunchMatches=($running.Launch -ceq $expected.launch); InstanceMatches=($running.Instance -ceq $expected.instance)
        EnrollmentMatches=($installed.Enrollment.Launch -ceq $expected.launch); PairSHA256=@((Get-PairHashes) -replace '-',''); Shortcuts=$links
    }
} finally {
    for ($i=$held.Count-1; $i -ge 0; $i--) { $held[$i].ReleaseMutex(); $held[$i].Dispose() }
}
