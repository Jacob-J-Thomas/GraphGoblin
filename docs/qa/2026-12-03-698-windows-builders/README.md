# Windows plugin builder failure and recovery evidence (#698)

**Author and independent QA each passed six bounded native cases.** This is a
**public redacted derivative**, not the private original evidence packet. The independent
[QA report](raw/independent-QA-report.md.txt) is retained byte-for-byte because it contains no
personal filesystem paths or Windows security identifiers. Its internal evidence references
refer to the private independent packet; the public record mapping is in
[redaction-provenance.json](redaction-provenance.json).

Source: `fb649233953263cc9894b21752debba63fbf40dc`.
Runtime: Windows x64 Node `v22.23.4`, SHA-256
`dccc52de28d8df2ee22d2062424f8c563070d95d8ad70c54c4bf01d590dec14f`.
Independent QA owner: `/root/qa698_windows`.

## Actual functional results

Both evidence sets used the shipped, unmodified `dist/cli.js` public commands.

| Builder | Case                 | Actual failure                                     | Author | Independent QA | Preservation and recovery                                                                    |
| ------- | -------------------- | -------------------------------------------------- | ------ | -------------- | -------------------------------------------------------------------------------------------- |
| Codex   | Held incumbent file  | `EPERM` renaming output to previous                | PASS   | PASS           | Incumbent/sentinel unchanged; release and changed-MCP rebuild exit 0                         |
| Codex   | Denied file creation | `EPERM` opening staged marketplace.json            | PASS   | PASS           | Destination absent; staging cleaned; permissions restored; rebuild exit 0                    |
| Codex   | Primary plus cleanup | `EPERM` rename followed by `EBUSY` unlink          | PASS   | PASS           | Both errors and retained unpublished output reported; release, move aside and rebuild exit 0 |
| Claude  | Held incumbent file  | `EPERM` renaming output to previous                | PASS   | PASS           | Incumbent/sentinel unchanged; release and changed-MCP rebuild exit 0                         |
| Claude  | Denied file creation | `EPERM` opening staged plugin.json                 | PASS   | PASS           | Destination absent; staging cleaned; permissions restored; rebuild exit 0                    |
| Claude  | Primary plus cleanup | AggregateError: `EPERM` rename then `EBUSY` unlink | PASS   | PASS           | Primary remained first; both errors visible; release, move aside and rebuild exit 0          |

The [author evidence](raw/author-evidence.redacted.json) and
[independent evidence](raw/independent-evidence.redacted.json) retain measured results,
exact error text with path aliases, before/after file hashes, restoration observations,
process closure receipts and the original raw SHA-256 for every included source record.
No error code, exit, elapsed time, budget or historical verdict was changed.

Locks were ordinary read FileStreams with ReadWrite sharing and Delete sharing excluded.
Combined cases held an incumbent file and a real staged file; no mocked fault or builder hook
was used. Denial cases restricted only newly created empty disposable leaves. Two ordinary
preparation writes established stable full SDDL before the deny baseline; first-write AI flag
changes remain recorded. Automatic restoration and a separate post-run read verified exact
prepared SDDL. Denied-create cases started with a missing destination; held-file cases
established existing-output preservation.

## Failures remain failures

- Author preparation 01 stopped before compilation/public calls on a missing zod 4.6.6
  directory. The corrected fresh preparation used the source lock's 4.6.7.
- Author episode 01 remains **FAILED**: four calls, 5.330 seconds. Its locked-rename and
  recovery case passed. ReadOnly did not prevent the actual unlink/rebuild, which exited 0;
  that observation is **inconclusive for a refused operation**, not a product defect.
- Separately authorized author episode 02 passed five remaining cases in 5.758 seconds.
  Author totals remain **35/36**; no cap or expired epoch was reset.
- Independent episode 01 remains **FAIL**, five calls. The fifth root exited 0 while an
  immediate Job query still showed one active member. The transient process identity was
  not established; valid recovery/restoration observations did not make the episode pass.
- The separately authorized correction retained the zero-active oracle and added a fixed
  maximum five-second drain. Fresh independent episode 02 passed six cases in 8.434 seconds,
  using 14 calls; cumulative independent use remains **19/20**.

All 19 independent process/Job/staged-handle disposal receipts were checked. Final-episode
roots signaled and Job activity reached zero. Assignment followed root startup, so this
does not prove anything about hypothetical pre-assignment descendants. Earlier D02 and
other expired campaigns remain unqualified.

## Portable reproduction on a built checkout

The public scripts are explicitly marked source derivatives of the independent harness.
They remove private copy/build dependencies, accept caller-supplied paths and run a fresh
14-call campaign. They were source-parsed, **not executed**, during public-packet preparation.
Their publication does not authorize more calls against either frozen historical budget.

Use an isolated checkout of the stated source, built normally with supported Node 22.
Select Node for the entire shell before normal build/gates. From that checkout:

```powershell
$nodeExe = (Get-Command node.exe).Source
node --version
pnpm.cmd build
$fixture = Join-Path $env:TEMP ('graphgoblin-698-' + [Guid]::NewGuid().ToString('N'))
pwsh -NoLogo -NoProfile -NonInteractive -File .\docs\qa\2026-12-03-698-windows-builders\scripts\verify-windows-builders.ps1 `
  -BuiltCheckout (Get-Location).Path -NodeExecutable $nodeExe -FixtureRoot $fixture
```

The harness invokes these existing public commands with inert regular MCP files:

```powershell
node apps/plugin-codex/dist/cli.js --out <disposable-output> --mcp-entry <inert-mcp-file>
node apps/plugin-claude/dist/cli.js --out <disposable-output> --mcp-entry <inert-mcp-file>
```

Only the fresh fixture tree receives locks/permissions. Public calls have a fixed 45-second
deadline and closure drain of at most five seconds; unexpected behavior fails without retry.
The standalone restorer also works after an interrupted harness:

```powershell
pwsh -NoLogo -NoProfile -NonInteractive -File .\docs\qa\2026-12-03-698-windows-builders\scripts\restore-owned-leaf.ps1 `
  -FixtureRoot $fixture -Record '<owned case>/permission.json'
```

Once processes have exited and restrictions are released, preserve any reported staging
directory by moving it aside before rebuilding. Never clear an installed plugin or owner
directory for this test. No network/provider, admin/account or installed-setting action is
part of the scripts.

## Provenance and remaining gates

The derivative uses labelled author, QA, built-checkout and Node path aliases, plus stable
opaque security-identifier placeholders. The private replacement map is not published.
Private originals were read and hash-verified unchanged; original author/independent manifest
hashes and per-record hashes remain in the provenance file. No ZIP, copied dependency,
compiled package, build cache or regenerated fixture output is included.

Publication preparation ran no native test, build, Git command or publication action.
Normal controlled-fault coverage, `check:qa`, Claude review, fresh Astra audit, current CI,
signed merge and issue-closure authority remain separate. Keep #464 closed.

Before publication, preserve the verbatim report bytes with:

```gitattributes
docs/qa/2026-12-03-698-windows-builders/raw/** -text -whitespace
```
