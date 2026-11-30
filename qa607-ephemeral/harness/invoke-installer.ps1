param([Parameter(Mandatory)][string]$RequestFile)
$ErrorActionPreference = 'Stop'
$entered = $false
try {
    $request = [IO.File]::ReadAllText($RequestFile) | ConvertFrom-Json
    if ($request.defaults) {
        # Process-local only. Copied in substance from the frozen #520 fixture, not author #607 tests.
        class Qa607Folders {
            static [string] $Desktop
            static [string] $Programs
            static [string] GetFolderPath([string] $Name) {
                if ($Name -ceq 'Desktop') { return [Qa607Folders]::Desktop }
                if ($Name -ceq 'Programs') { return [Qa607Folders]::Programs }
                throw [NotSupportedException]::new('Unsupported fixture folder lookup.')
            }
        }
        $accelerators = [psobject].Assembly.GetType('System.Management.Automation.TypeAccelerators', $true)
        if ($accelerators::Get.ContainsKey('Environment')) { throw 'Fixture refused: Environment accelerator exists.' }
        $accelerators::Add('Environment', [Qa607Folders])
        [Qa607Folders]::Desktop = $request.defaults.Desktop
        [Qa607Folders]::Programs = $request.defaults.Programs
        $text = [IO.File]::ReadAllText($request.installer)
        if ([regex]::Matches($text, 'GetFolderPath|SpecialFolder|System\.Environment|TypeAccelerators', 'IgnoreCase').Count -ne 2) {
            throw 'Fixture refused: folder lookup inventory changed.'
        }
        $tokens = $null
        $parseErrors = $null
        $ast = [Management.Automation.Language.Parser]::ParseFile($request.installer, [ref]$tokens, [ref]$parseErrors)
        if ($parseErrors.Count -ne 0) { throw 'Fixture refused: installer parse errors.' }
        $typed = @($ast.FindAll({ param($node)
            ($node -is [Management.Automation.Language.TypeExpressionAst] -or
             $node -is [Management.Automation.Language.TypeConstraintAst] -or
             $node -is [Management.Automation.Language.AttributeAst]) -and
            $node.TypeName.FullName -match '(?:^|\W)Environment(?:$|\W)'
        }, $true))
        $lookups = @(foreach ($node in $typed) {
            $call = $node.Parent
            if ($node -isnot [Management.Automation.Language.TypeExpressionAst] -or
                $node.TypeName.FullName -cne 'Environment' -or
                $call -isnot [Management.Automation.Language.InvokeMemberExpressionAst] -or
                !$call.Static -or ![object]::ReferenceEquals($call.Expression, $node) -or
                $call.Member -isnot [Management.Automation.Language.StringConstantExpressionAst] -or
                $call.Member.Value -cne 'GetFolderPath' -or $null -eq $call.Arguments -or
                $call.Arguments.Count -ne 1 -or
                $call.Arguments[0] -isnot [Management.Automation.Language.StringConstantExpressionAst]) {
                throw 'Fixture refused: unsupported Environment use.'
            }
            $call.Arguments[0].Value
        })
        if (($lookups -join ',') -cne 'Desktop,Programs') { throw 'Fixture refused: unexpected folder lookups.' }
        if ((& ([scriptblock]::Create('[Environment]'))) -ne [Qa607Folders]) { throw 'Fixture refused: type binding.' }
        foreach ($folder in 'Desktop', 'Programs') {
            if ((& ([scriptblock]::Create("[Environment]::GetFolderPath('$folder')"))) -cne $request.defaults.$folder) {
                throw 'Fixture refused: folder binding.'
            }
        }
        $answered = $false
        try { [void](& ([scriptblock]::Create("[Environment]::GetFolderPath('ApplicationData')"))); $answered = $true } catch { }
        if ($answered) { throw 'Fixture refused: unsupported folder answered.' }
        $env:APPDATA = $request.defaults.APPDATA
        $env:LOCALAPPDATA = $request.defaults.LOCALAPPDATA
        $env:USERPROFILE = $request.defaults.USERPROFILE
        $env:GG_DATA_DIR = $request.defaults.DataDir
        $env:TEMP = $request.defaults.Temp
        $env:TMP = $request.defaults.Temp
        $env:PATH = $request.defaults.Path
    }
    $options = @{}
    foreach ($property in $request.options.PSObject.Properties) { $options[$property.Name] = $property.Value }
    if ($options.ContainsKey('Environment')) {
        $overrides = @{}
        foreach ($property in $options.Environment.PSObject.Properties) { $overrides[$property.Name] = $property.Value }
        $options.Environment = $overrides
    }
    $entered = $true
    & $request.installer @options
    $outcome = @{ entered = $entered; success = $true; message = '' }
    [Console]::Out.WriteLine('QA607_RESULT=' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($outcome | ConvertTo-Json -Compress))))
    exit 0
} catch {
    $outcome = @{ entered = $entered; success = $false; message = $_.Exception.Message }
    [Console]::Out.WriteLine('QA607_RESULT=' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($outcome | ConvertTo-Json -Compress))))
    [Console]::Error.WriteLine(($_ | Out-String))
    exit 1
}
