param([Parameter(Mandatory)][string]$Repository,[Parameter(Mandatory)][string]$Output)
$ErrorActionPreference='Stop'
$before='dbad15e69f37d10a7d4df0266938e46c5c6ca14b'
$head='64a61ba81e32d58d81ff375b37e15925eb85996a'
$path='docs/diagrams/03-run-execution.drawio.svg'
function Read-ObjectXml([string]$Revision) { [xml]((& git -C $Repository show "${Revision}:$path") | Out-String) }
function Normalize-Xml($Document) {
  foreach($node in $Document.SelectNodes('//*')) {
    $attributes=@($node.Attributes | Sort-Object Name | ForEach-Object { $_.CloneNode($true) })
    $node.Attributes.RemoveAll()
    foreach($attribute in $attributes) { [void]$node.Attributes.Append($attribute) }
    $node.IsEmpty=$false
  }
}
$old=Read-ObjectXml $before
$new=Read-ObjectXml $head
$oldModel=[xml]$old.DocumentElement.GetAttribute('content')
$newModel=[xml]$new.DocumentElement.GetAttribute('content')
Normalize-Xml $oldModel
Normalize-Xml $newModel
$oldCells=@($oldModel.SelectNodes('//mxCell'))
$newCells=@($newModel.SelectNodes('//mxCell'))
$changed=@()
foreach($cell in $oldCells) {
  $other=$newModel.SelectSingleNode("//mxCell[@id='$($cell.id)']")
  if(!$other) { throw 'Missing model cell' }
  if($cell.OuterXml -cne $other.OuterXml) {
    $left=$cell.CloneNode($true); $right=$other.CloneNode($true)
    $left.RemoveAttribute('value'); $right.RemoveAttribute('value')
    if($left.OuterXml -cne $right.OuterXml) { throw 'Non-value model change' }
    $changed += $cell.id
  }
}
if($oldCells.Count -ne 68 -or $newCells.Count -ne 68 -or (($changed|Sort-Object) -join ',') -ne 'h-exit,subtitle') { throw 'Unexpected model scope' }
$values=@{}; $rendered=@{}
foreach($id in $changed) {
  $oldGroup=$old.SelectSingleNode("//*[@data-cell-id='$id']")
  $newGroup=$new.SelectSingleNode("//*[@data-cell-id='$id']")
  $values[$id]=$newModel.SelectSingleNode("//mxCell[@id='$id']").GetAttribute('value')
  $rendered[$id]=$newGroup.InnerText
  $oldGroup.InnerXml=''; $newGroup.InnerXml=''
}
if($values['h-exit'] -notmatch 'OUTPUT_SCHEMA_MISMATCH' -or $rendered['h-exit'] -notmatch 'OUTPUT_SCHEMA_MISMATCH' -or $rendered['h-exit'] -notmatch 'no run.finished or return delivery') { throw 'Missing guard label' }
$old.DocumentElement.RemoveAttribute('content'); $new.DocumentElement.RemoveAttribute('content')
Normalize-Xml $old
Normalize-Xml $new
$sameArtwork=$old.DocumentElement.OuterXml -ceq $new.DocumentElement.OuterXml
if(!$sameArtwork) { throw 'Rendered artwork differs outside the two labels' }
$modelRootBefore=$oldModel.SelectSingleNode('//mxGraphModel').CloneNode($true)
$modelRootAfter=$newModel.SelectSingleNode('//mxGraphModel').CloneNode($true)
$modelRootBefore.InnerXml=''; $modelRootAfter.InnerXml=''
if($modelRootBefore.OuterXml -cne $modelRootAfter.OuterXml) { throw 'Model canvas changed' }
$paths=@(&git -C $Repository diff --name-only $before $head)
$expected=@('CHANGELOG.md','docs/decisions/ADR-0095-inactive-triggers-and-saved-task-invocations.md','docs/diagrams/03-run-execution.drawio.svg','docs/diagrams/README.md')
if(($paths -join '|') -cne ($expected -join '|')) { throw 'Unexpected doc scope' }
[pscustomobject]@{
  Head=$head; Previous=$before; CellCount=$newCells.Count; ChangedCells=$changed
  OnlyEditableValuesChanged=$true; ModelCanvasUnchanged=$true; OtherRenderedArtworkSemanticallyIdentical=$sameArtwork
  Canonicalization='Attribute order and empty-element spelling normalized before comparison'
  Width=$new.DocumentElement.GetAttribute('width'); Height=$new.DocumentElement.GetAttribute('height')
  RasterImageCount=$new.SelectNodes("//*[local-name()='image']").Count
  EditableValues=$values; RenderedLabels=$rendered; ChangedPaths=$paths
  Scope='Read-only Git/XML checks; no draw.io or product execution'
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $Output -Encoding utf8
