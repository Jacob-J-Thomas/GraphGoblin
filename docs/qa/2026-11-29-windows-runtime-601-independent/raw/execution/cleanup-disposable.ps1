$ErrorActionPreference = 'Stop'
$qaEvidence = 'C:\Users\98jak\Documents\Codex\2026-11-29\begin-graphgoblin-implementation-using-this-handoff\work\qa601-execution'
$qaIntendedTemp = Join-Path $qaEvidence 'temp'
$qaResolved = (Resolve-Path -LiteralPath $qaIntendedTemp).Path
if ($qaResolved -ne $qaIntendedTemp -or -not $qaResolved.StartsWith($qaEvidence + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'QA cleanup target does not match the explicitly intended temporary root' }
if (-not (Test-Path -LiteralPath (Join-Path $qaEvidence 'disposable-fixtures-before-cleanup.zip'))) { throw 'Fixture snapshot missing' }
$qaLinks = @(Get-ChildItem -LiteralPath $qaResolved -Recurse -Force -Attributes ReparsePoint)
foreach ($qaLink in $qaLinks) {
  foreach ($qaLinkTarget in $qaLink.Target) {
    $qaResolvedTarget = (Resolve-Path -LiteralPath $qaLinkTarget).Path
    if (-not $qaResolvedTarget.StartsWith($qaResolved + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'QA fixture link points outside the intended temporary root' }
  }
}
$qaBefore = @(Get-ChildItem -LiteralPath $qaResolved -Recurse -Force).Count
Remove-Item -LiteralPath $qaResolved -Recurse -Force
$qaReceipt = [ordered]@{ TimestampUtc = Get-Date -AsUTC -Format o; VerifiedAbsoluteTarget = $qaResolved; InventoryEntriesBefore = $qaBefore; InternalLinksChecked = $qaLinks.Count; ExistsAfter = Test-Path -LiteralPath $qaResolved; FixtureSnapshotPreserved = Test-Path -LiteralPath (Join-Path $qaEvidence 'disposable-fixtures-before-cleanup.zip'); OwnerPathsTouched = $false; ListenersUsed = 0 }
$qaReceipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $qaEvidence 'cleanup-receipt.json') -Encoding utf8
$qaReceipt | ConvertTo-Json
