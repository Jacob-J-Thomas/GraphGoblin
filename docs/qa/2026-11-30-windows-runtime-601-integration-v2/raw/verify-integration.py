from pathlib import Path
import hashlib, json, subprocess
from datetime import datetime, timezone

R = Path('G:/ggq/gg-601/GraphGoblin')
W = Path(__file__).resolve().parent.parent
G = 'C:/Program Files/Git/cmd/git.exe'
OLD = 'f1f919ce4d783a37228601db29508454b41e1239'
BASE = '920cf13e136ca3b4232500a7962a3b060a59f872'
TARGET = '5a92e0f165694ecc08462331b7d1ee5b1e63446f'


def git(*args):
    return subprocess.check_output([G, *args], cwd=R)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def tree(ref):
    data = git('ls-tree', '-r', '-z', ref)
    return {entry.split(b'\t', 1)[1].decode(): entry.split(b'\t', 1)[0].split()[2].decode()
            for entry in data.split(b'\0') if entry}


assert not git('diff', '--name-only', '--diff-filter=U').strip(), 'Unexpected textual conflict'
index_tree = git('write-tree').decode().strip()
old, incoming, combined = tree(OLD), tree(TARGET), tree(index_tree)
paths = git('diff', '--name-only', BASE, TARGET).decode().splitlines()
overlap = sorted(set(paths) & set(git('diff', '--name-only', BASE, OLD).decode().splitlines()))
assert overlap == ['docs/10-testing-and-quality.md'], overlap

doc = 'docs/10-testing-and-quality.md'
marker = b'# 10 - Testing and quality\n\n'
baseline = git('show', BASE + ':' + doc)
ours = git('show', OLD + ':' + doc)
theirs = git('show', TARGET + ':' + doc)
assert baseline.startswith(marker) and ours.startswith(marker) and theirs.startswith(marker)
tail = baseline[len(marker):]
assert ours.endswith(tail)
prefix601 = ours[len(marker):len(ours) - len(tail)]
expected = marker + prefix601 + theirs[len(marker):]
actual = git('show', index_tree + ':' + doc)
assert actual == expected, 'Combined docs must preserve exact #601 prelude + exact #642 target body'
assert b"removed the original approval's" in theirs and b'90% region coverage' in theirs
assert b'LARGE_HISTORY' not in prefix601  # reader semantics, not a source rewrite

unchanged_incoming = []
for path in paths:
    if path != doc:
        assert combined[path] == incoming[path], path
        unchanged_incoming.append({'path': path, 'blob': incoming[path]})
own = ['apps/api/src/data-dir-lock.ts', 'apps/api/src/data-dir-lock-wmi-exit.test.ts',
       'apps/api/src/history-cleanup.test.ts', 'docs/11-security-and-distribution.md', 'CHANGELOG.md']
for path in own:
    assert combined[path] == old[path], path

runtime = own[:3]
old_delta = git('diff', '--no-ext-diff', '--no-textconv', '--binary', BASE, OLD, '--', *runtime)
new_delta = git('diff', '--no-ext-diff', '--no-textconv', '--binary', TARGET, index_tree, '--', *runtime)
assert new_delta == old_delta, 'Runtime/test patch changed'

packets = [
    'docs/qa/2026-11-29-windows-runtime-601',
    'docs/qa/2026-11-29-windows-runtime-601-independent',
    'docs/qa/2026-11-29-windows-runtime-601-integration',
]
preserved = []
for path in packets:
    before = git('rev-parse', OLD + ':' + path).decode().strip()
    after = git('rev-parse', index_tree + ':' + path).decode().strip()
    assert before == after, path
    preserved.append({'path': path, 'tree': after})

old_prep = W / 'prepare601-review'
checksums = (old_prep / 'SHA256SUMS.txt').read_text().splitlines()
for entry in checksums:
    expected_hash, relative = entry.split('  ', 1)
    assert sha((old_prep / relative).read_bytes()) == expected_hash, relative
prep_manifest = json.loads((old_prep / 'preparation-manifest.json').read_bytes())
assert prep_manifest['sha256'] == '394f4921412b9894ffe3d29a0de04a7562838ed65bf3a6f8bd82be4067465515'

ci = W / 'ci-601-46357202584'
receipt = json.loads((ci / 'receipt.json').read_bytes())
assert receipt['head'] == OLD and receipt['target'] == BASE
assert len(receipt['jobs']) == 7 and all(job['conclusion'] == 'success' for job in receipt['jobs'])
for job in receipt['jobs']:
    assert sha((ci / job['path']).read_bytes()) == job['sha256'], job['path']

result = {
    'verifiedAtUtc': datetime.now(timezone.utc).isoformat(), 'previousHead': OLD,
    'previousTarget': BASE, 'target': TARGET, 'indexTree': index_tree,
    'overlap': overlap, 'textualConflicts': [],
    'combinedDocs': {
        'path': doc, 'sha256': sha(actual), 'gitBlob': combined[doc],
        'ownPreludeBytes': len(prefix601), 'ownPreludeSha256': sha(prefix601),
        'incomingBodySha256': sha(theirs[len(marker):]),
        'equivalence': 'Exact #601 prelude after the heading followed by the exact complete target body, including the owner-approved #642 Swift coverage amendment.',
        'meaning': 'Keep #601 WMI/history evidence and finite safety-watchdog semantics; keep #642 90% line/region/full-source policy, removal only of its former separate branch-outcome requirement, ordinary tests/invariants and native acceptance unchanged. V8 thresholds unchanged.',
    },
    'unchangedOwnBlobs': [{'path': path, 'blob': combined[path]} for path in own],
    'runtimeAndTestPatchSha256': sha(new_delta), 'runtimeAndTestPatchIdentical': True,
    'unchangedIncomingPaths': unchanged_incoming, 'unchangedIncomingPathCount': len(unchanged_incoming),
    'targetPolicyBlobs': [{'path': path, 'blob': combined[path]} for path in
        ['AGENTS.md', 'docs/15-issue-workflow.md', 'docs/09-frontend-and-pwa.md',
         'docs/decisions/ADR-0083-swift-native-coverage.md', 'docs/decisions/README.md',
         'docs/diagrams/06-aidlc-delivery.drawio.svg', 'docs/diagrams/README.md', 'apps/web/e2e/pwa.spec.ts']],
    'preservedOwnEvidenceTrees': preserved,
    'previousPreparation': {'head': OLD, 'target': BASE, 'inputSha256': prep_manifest['sha256'],
        'checksumEntriesVerified': len(checksums), 'checksumListSha256': sha((old_prep / 'SHA256SUMS.txt').read_bytes()),
        'status': 'Immutable historical preparation; no formal scan dispatched.'},
    'previousCI': {'run': 46357202584, 'head': OLD, 'target': BASE, 'allSevenJobs': 'success',
        'receiptSha256': sha((ci / 'receipt.json').read_bytes()),
        'macThresholdVerificationSha256': sha((ci / 'mac-threshold-verification.json').read_bytes()),
        'jobLogHashesVerified': 7, 'status': 'Historical only; does not qualify this new head/target.'},
    'newHeadCI': 'REQUIRED; not run/claimed in this stage', 'formalScan': False,
    'nativeBuildOrTestReplay': False, 'libsql': 'INCONCLUSIVE; #601 remains open',
}
out = W / '601-integration-v2' / 'integration-verification.json'
out.write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps({'overlap': overlap, 'textualConflicts': [], 'unchangedIncomingPaths': len(unchanged_incoming),
                  'preservedEvidenceTrees': len(preserved), 'oldPrepChecksumsVerified': len(checksums),
                  'runtimePatchIdentical': True, 'historicalCILogHashesVerified': 7}, indent=2))
