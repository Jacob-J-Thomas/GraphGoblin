param([Parameter(Mandatory)][string]$Record,[Parameter(Mandatory)][string]$FixtureRoot)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($FixtureRoot)+[IO.Path]::DirectorySeparatorChar
$path=[IO.Path]::GetFullPath($Record)
if (-not $path.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)) { throw 'Foreign restoration record' }
$r=Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
$target=[IO.Path]::GetFullPath($r.target)
if (-not $target.StartsWith($root,[StringComparison]::OrdinalIgnoreCase) -or (Split-Path $target -Leaf) -ne 'denied-parent') { throw 'Foreign restriction target' }
$acl=Get-Acl -LiteralPath $target
$acl.SetSecurityDescriptorSddlForm($r.preparedSddl,[Security.AccessControl.AccessControlSections]::Access)
Set-Acl -LiteralPath $target -AclObject $acl
$actual=(Get-Acl -LiteralPath $target).Sddl
if ($actual -cne $r.preparedSddl) { throw 'Full prepared descriptor restoration failed' }
@{restored=$true;fullPreparedSddlEqual=$true;actualSddl=$actual} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path (Split-Path $path) 'restored.json') -Encoding utf8NoBOM
