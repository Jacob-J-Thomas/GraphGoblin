import hashlib
import json
import pathlib
import shutil
import subprocess
from datetime import datetime, timezone

workspace = pathlib.Path(r'C:\Users\98jak\Documents\Codex\2026-11-29\begin-graphgoblin-implementation-using-this-handoff')
root = workspace / 'work' / 'qa601-plan'
repo = pathlib.Path(r'G:\ggq\gg-618\GraphGoblin')
commit = 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4'
packet = pathlib.Path(r'C:\Users\98jak\Documents\Codex\2026-11-28\ca\outputs')

def git(*args):
    return subprocess.check_output(['git', '-C', str(repo), *args])

baseline_paths = [
    'AGENTS.md', 'docs/README.md', 'docs/15-issue-workflow.md',
    'docs/10-testing-and-quality.md', 'docs/11-security-and-distribution.md',
    'docs/research/sqlite-libsql.md', 'apps/api/package.json',
    'apps/api/vitest.config.ts', 'apps/api/src/windows-process-identity.ts',
    'apps/api/src/data-dir-lock.ts', 'apps/api/src/history-cleanup.ts',
    'apps/api/src/history-cleanup.test.ts', 'apps/api/src/testing/test-app.ts',
    'packages/infrastructure/src/sqlite/history-cleanup.ts',
    'packages/infrastructure/src/sqlite/workspace-references.ts',
    'packages/infrastructure/src/sqlite/db.ts',
]
records = []
for relative in baseline_paths:
    content = git('show', f'{commit}:{relative}')
    output = root / 'sources' / 'baseline' / relative
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(content)
    records.append({'kind':'baseline', 'repository':str(repo), 'commit':commit,
                    'path':relative, 'blob':git('rev-parse', f'{commit}:{relative}').decode().strip(),
                    'sha256':hashlib.sha256(content).hexdigest(),
                    'snapshot':str(output.relative_to(root))})
for name in ['GraphGoblin-Codex-handoff-2026-11-29.md',
             'GraphGoblin-technical-grooming-2026-11-29.md',
             'GraphGoblin-implementation-plans-2026-11-29.md',
             'GraphGoblin-delivery-manifest-2026-11-29.json',
             'GraphGoblin-grooming-audit-2026-11-29.json']:
    origin = packet / name
    output = root / 'sources' / 'handoff' / name
    output.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(origin, output)
    records.append({'kind':'handoff', 'origin':str(origin),
                    'sha256':hashlib.sha256(output.read_bytes()).hexdigest(),
                    'snapshot':str(output.relative_to(root))})
for path in sorted((root / 'sources').glob('live-*.json')):
    records.append({'kind':'live-github-connector-snapshot', 'snapshot':str(path.relative_to(root)),
                    'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
manifest = {
    'frozenAtUtc':datetime.now(timezone.utc).isoformat(),
    'baseline':commit,
    'baselineTree':git('rev-parse', f'{commit}^{{tree}}').decode().strip(),
    'remote':git('config', '--get', 'remote.origin.url').decode().strip(),
    'candidateAccessed':False,
    'candidateHead':None,
    'formalScan':False,
    'plan':'acceptance-plan.md',
    'planSha256':hashlib.sha256((root / 'acceptance-plan.md').read_bytes()).hexdigest(),
    'sources':records,
    'readScopes':{
        'AGENTS/docsREADME/docs15':'complete baseline text',
        'baselineOwnership':'public identity/data-dir/database lock sources; no candidate source',
        'baselineHistory':'target fixture/test and real cleanup/reference/test-app sources',
        'baselineLibsql':'research and database boundary plus API pool configuration',
        'handoff':'complete handoff/context, manifest #601, audit, register decisions/batch/admission and #601 row; plans introduction/decision context and search found no #601 plan',
        'github':'live #601 and all two comments, including owner comment7235014782; register278 comment7261201104 context',
    },
    'excluded':'candidate checkout/diff/tests/author report; no execution or source modification',
}
(root / 'provenance.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8', newline='\n')
checksums = []
for path in sorted(root.rglob('*')):
    if path.is_file() and path.name != 'SHA256SUMS.txt':
        checksums.append(hashlib.sha256(path.read_bytes()).hexdigest() + '  ' + path.relative_to(root).as_posix())
(root / 'SHA256SUMS.txt').write_text('\n'.join(checksums) + '\n', encoding='utf-8', newline='\n')
print(json.dumps({'plan':str(root/'acceptance-plan.md'), 'sha256':manifest['planSha256'],
                  'provenance':str(root/'provenance.json'), 'sources':len(records),
                  'frozenAtUtc':manifest['frozenAtUtc']}, indent=2))
