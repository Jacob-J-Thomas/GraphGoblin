import hashlib
import json
import os
import pathlib
import subprocess
import zipfile
from datetime import datetime, timezone

root=pathlib.Path(__file__).resolve().parent
repo=pathlib.Path(r'G:\ggq\gg-601-qa\GraphGoblin')
head='418e6f81373de4af7bf3b0aec25191279ee5b1b8'
target='c910c30f1cc91b7c52915bc4c25d9e45d4853fa4'
def git(*args):return subprocess.check_output(['git','-C',str(repo),*args])
def digest(data):return hashlib.sha256(data).hexdigest()
source=[]
for path in ['apps/api/src/data-dir-lock.ts','apps/api/src/history-cleanup.test.ts','docs/10-testing-and-quality.md','docs/11-security-and-distribution.md','CHANGELOG.md']:
    data=git('show',f'{head}:{path}')
    output=root/'candidate-source'/path
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_bytes(data)
    source.append({'commit':head,'path':path,'blob':git('rev-parse',f'{head}:{path}').decode().strip(),'sha256':digest(data)})
versions=[]
for relative in ['packages/infrastructure/node_modules/@libsql/client/package.json','node_modules/.pnpm/libsql@0.5.29/node_modules/libsql/package.json','node_modules/.pnpm/@libsql+win32-x64-msvc@0.5.29/node_modules/@libsql/win32-x64-msvc/package.json']:
    path=repo/relative
    pkg=json.loads(path.read_bytes())
    versions.append({'name':pkg['name'],'version':pkg['version'],'resolved':str(path.resolve()),'sha256':digest(path.read_bytes())})
(root/'dependency-versions.json').write_text(json.dumps(versions,indent=2)+'\n',encoding='utf-8',newline='\n')
temporary=root/'temp'
entries=[]
with zipfile.ZipFile(root/'disposable-fixtures-before-cleanup.zip','w',compression=zipfile.ZIP_DEFLATED) as archive:
    for current,dirs,files in os.walk(temporary,followlinks=False):
        for name in list(dirs):
            path=pathlib.Path(current)/name
            junction=getattr(os.path,'isjunction',lambda _:False)(path)
            if path.is_symlink() or junction:
                dirs.remove(name)
                entries.append({'path':str(path.relative_to(temporary)),'kind':'link','target':os.readlink(path)})
        for name in files:
            path=pathlib.Path(current)/name
            data=path.read_bytes()
            relative=path.relative_to(temporary).as_posix()
            archive.writestr(relative,data)
            entries.append({'path':relative,'kind':'file','bytes':len(data),'sha256':digest(data)})
(root/'disposable-inventory.json').write_text(json.dumps(entries,indent=2)+'\n',encoding='utf-8',newline='\n')
plan=root.parent/'qa601-plan'/'acceptance-plan.md'
manifest={
 'sealedAtUtc':datetime.now(timezone.utc).isoformat(),'candidate':head,'qaTarget':target,
 'candidateTree':git('rev-parse',f'{head}^{{tree}}').decode().strip(),
 'clone':str(repo),'planSha256':digest(plan.read_bytes()),'formalReview':False,'currentMainCI':False,
 'trackedCheckoutChanges':git('status','--porcelain','--untracked-files=no').decode(),
 'independentResults':{'primaryIdentityPassed':35,'shapeAndGuardPassed':5,'ownIdentityFailurePassed':1,'historyScenariosPassed':3},
 'focusedVitest':{'passed':1,'skippedByFilter':24},'libsql':'INCONCLUSIVE; open under #601; no dependency or isolation change',
 'sources':source,
 'harnessSequence':'Identity/history harnesses written from frozen baseline plan before candidate tests/source diffs were inspected; supplemental shape/self-failure controls completed before candidate source access. No author report opened.',
 'nonProductAdaptations':[
   'A status read ran before asynchronous checkout had finished; waited for completion, then verified clean exact HEAD before install/build or execution. Only file names were exposed.',
   'Before execution, split shared-workspace negative approval from the unshared acceptance phase and enabled BigInt-safe JSON serialization in history harness; immutable v1 snapshots preserve executed scripts.',
   'An installed libsql version lookup guessed a nested pnpm path and failed; resolved the actual .pnpm package paths. No runtime/test failure occurred.'
 ],
 'limits':[
   'Native exit controls gate the normal execFile boundary after successful native liveness, let only that registered child exit, then run actual PowerShell/CIM. This establishes the asynchronous observation race, not an uninstrumented probabilistic OS interleaving.',
   'Denied/malformed/timeout and foreign-marker controls are scoped fault injection, distinct from native evidence.',
   'History boundary counters establish bounded polls/reaps/refresh/inventory/removal; they do not claim an independent census of every internal SQLite statement.',
   'No speed SLA, arbitrary-load-independent wall time, full regression, coverage, current-target CI, libsql safety, owner acceptance or deployment claim.'
 ]
}
(root/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8',newline='\n')
print(json.dumps({'candidate':head,'sources':len(source),'disposableEntries':len(entries),'trackedChanges':manifest['trackedCheckoutChanges']},indent=2))
