from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,os,platform,subprocess
import psutil

ROOT=Path(__file__).resolve().parent
REPO=Path(r'G:\ggq\gg-741-qa\GraphGoblin')
GIT=r'C:\Program Files\Git\cmd\git.exe'
HEAD='94d18910804942932b5f1e97151818e3795b5226'
BASE='1e5d71515c6c1b5456276fcba897bd0df3defec3'
def git(*args):return subprocess.run([GIT,*args],cwd=REPO,text=True,capture_output=True,check=True).stdout.strip()
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
bindings=json.loads((ROOT/'preserved-input-bindings.json').read_text())
for entry in bindings:assert sha(Path(entry['path']))==entry['sha256'],entry['path']
receipts={name:json.loads((ROOT/name/'receipt.json').read_text()) for name in ['install','build','focused','observer','observer-module-loader-recovery-1']}
assert [receipts[name]['exit_code'] for name in receipts]==[0,0,0,1,0]
all_remaining=[]
for name,r in receipts.items():
    for identity in r['observed_children']:
        try:
            proc=psutil.Process(identity['pid'])
            if proc.create_time()==identity['created_at'] and proc.is_running():all_remaining.append({'stage':name,**identity})
        except psutil.Error:pass
assert not all_remaining,all_remaining
assert git('rev-parse','HEAD')==HEAD
assert not git('status','--porcelain')
assert git('diff','--name-only',BASE,HEAD)=='apps/web/e2e/routing-toolbar.spec.ts'
assert git('rev-parse',f'{BASE}:apps/web/src')==git('rev-parse',f'{HEAD}:apps/web/src')
assert receipts['focused']['built_web_inventory']==receipts['observer-module-loader-recovery-1']['built_web_inventory']
current=[{'path':str(p.relative_to(REPO/'apps/web/dist')),'sha256':sha(p)} for p in sorted((REPO/'apps/web/dist').rglob('*')) if p.is_file()]
assert current==receipts['focused']['built_web_inventory']
result=json.loads((ROOT/'focused/results.json').read_text())
assert result['stats']['expected']==8 and result['stats']['unexpected']==0 and result['stats']['flaky']==0 and result['stats']['skipped']==0
tests=[]
def walk(s):
    for spec in s.get('specs',[]):
        for test in spec['tests']:
            tests.append({'title':spec['title'],'status':test['status'],'results':[{'status':r['status'],'retry':r['retry']} for r in test['results']]})
    for child in s.get('suites',[]):walk(child)
walk(result)
assert len(tests)==8 and all(len(t['results'])==1 and t['results'][0]['retry']==0 and t['results'][0]['status']=='passed' for t in tests)
observer=json.loads((ROOT/'observer-module-loader-recovery-1/observations.json').read_text())
assert observer['outcome']=='pass' and len(observer['observations'])==13 and len(observer['controls'])==2 and not observer['writes']
final={'sealed_at':datetime.now(timezone.utc).isoformat(),'candidate':HEAD,'base':BASE,'checkout':str(REPO),'clean':True,
       'changed_paths':git('diff','--name-only',BASE,HEAD).splitlines(),
       'production_web_source_tree':git('rev-parse',f'{HEAD}:apps/web/src'),
       'test_blob':git('rev-parse',f'{HEAD}:apps/web/e2e/routing-toolbar.spec.ts'),
       'server_blob':git('rev-parse',f'{HEAD}:apps/web/e2e/server.ts'),
       'package_lock_blob':git('rev-parse',f'{HEAD}:pnpm-lock.yaml'),
       'platform':platform.platform(),'node':'v22.23.4','browser':observer['browser'],
       'playwright':json.loads((REPO/'apps/web/node_modules/@playwright/test/package.json').read_text())['version'],
       'built_web_asset_count':len(current),'built_web_inventory_unchanged':True,
       'focused_stats':result['stats'],'focused_tests':tests,
       'observer_startup_failure_preserved':True,'observer_recovery_authorized_by_root':True,
       'observer_observations':len(observer['observations']),'artificial_controls':observer['controls'],
       'owned_processes_remaining':all_remaining,'preserved_inputs_verified':bindings,
       'formal_scan_consumed':False,'candidate_edits':False,'github_mutations':False,
       'owner_environment_changes':False,'live_provider_inference':False,'browser_work_finished':True}
(ROOT/'final-receipt.json').write_text(json.dumps(final,indent=2)+'\n',encoding='utf-8')
assert (ROOT/'qa-report.md.txt').is_file()
files=[{'path':p.relative_to(ROOT).as_posix(),'bytes':p.stat().st_size,'sha256':sha(p)} for p in sorted(ROOT.rglob('*')) if p.is_file() and p.name!='manifest.json']
manifest={'sealed_at':final['sealed_at'],'candidate':HEAD,'base':BASE,'qa_agent':'qa_741','files':files,
          'report':'qa-report.md.txt','report_sha256':sha(ROOT/'qa-report.md.txt'),
          'note':'All paths are relative to packet root; preserve raw bytes. Prior failure packets are hash-bound in preserved-input-bindings.json.'}
(ROOT/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'files':len(files),'report_sha256':manifest['report_sha256'],'manifest_sha256':sha(ROOT/'manifest.json'),'candidate':HEAD,'owned_processes_remaining':all_remaining,'clean':True},indent=2))
