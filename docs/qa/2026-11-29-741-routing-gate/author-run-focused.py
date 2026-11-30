from pathlib import Path
import hashlib,json,os,shutil,subprocess,sys,time
from datetime import datetime,timezone
import psutil
sys.stdout.reconfigure(encoding='utf-8')
ROOT=Path(__file__).resolve().parent
REPO=Path(r'G:\ggq\gg-741\GraphGoblin')
NODE=Path(r'C:\Users\98jak\.claude\codex-runs\GraphGoblin\runtime\node-v22.23.4-win-x64')
out=ROOT/'attempt-1'
assert not out.exists(), 'Never overwrite an earlier attempt'
out.mkdir()
head=subprocess.run(['git','rev-parse','HEAD'],cwd=REPO,capture_output=True,text=True,check=True).stdout.strip()
assert head=='1e5d71515c6c1b5456276fcba897bd0df3defec3'
paths=subprocess.run(['git','diff','--name-only'],cwd=REPO,capture_output=True,text=True,check=True).stdout.splitlines()
assert paths==['apps/web/e2e/routing-toolbar.spec.ts'], paths
env=os.environ.copy();env['PATH']=str(NODE)+os.pathsep+env['PATH']
env.update({'CI':'1','LIVE':'0','GG_E2E_BROWSER_CHANNEL':'msedge','GG_E2E_WEB_DIST':str(REPO/'apps/web/dist'),'PLAYWRIGHT_HTML_OPEN':'never','PLAYWRIGHT_JSON_OUTPUT_FILE':str(out/'results.json'),'PLAYWRIGHT_HTML_OUTPUT_DIR':str(out/'html')})
for name in ['GG_E2E_BASE_URL','GG_E2E_CONTROL_URL','GG_ROUTING_SCREENSHOTS','GG_ROUTING_PROFILE','GG_ROUTING_STRICT_PERF','GG_FORMS_QA_PHASE']:
 env.pop(name,None)
pnpm=shutil.which('pnpm.cmd',path=env['PATH']);assert pnpm
version=subprocess.run([str(NODE/'node.exe'),'--version'],capture_output=True,text=True,check=True).stdout.strip();assert version=='v22.23.4'
argv=[pnpm,'--filter','@graphgoblin/web','exec','playwright','test','e2e/routing-toolbar.spec.ts','--project=chromium','--workers=1','--retries=0','--trace=on','--output='+str(out/'test-results'),'--reporter=list,json']
receipt={'started_at':datetime.now(timezone.utc).isoformat(),'checkout':str(REPO),'base_commit':head,'working_spec_sha256':hashlib.sha256((REPO/paths[0]).read_bytes()).hexdigest(),'web_tree':subprocess.run(['git','rev-parse','HEAD:apps/web'],cwd=REPO,capture_output=True,text=True,check=True).stdout.strip(),'node_version':version,'playwright_version':json.loads((REPO/'apps/web/node_modules/@playwright/test/package.json').read_text())['version'],'argv':argv,'zero_retries':True,'browser_window_release':'Root explicitly released after QA615 stopped','formal_scan':False,'provider_calls':False,'built_web_inventory':[{'path':str(p.relative_to(REPO/'apps/web/dist')),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted((REPO/'apps/web/dist').rglob('*')) if p.is_file()]}
identities={}
with (out/'run.log').open('w',encoding='utf-8') as log:
 child=subprocess.Popen(argv,cwd=REPO,env=env,stdout=log,stderr=subprocess.STDOUT)
 started=time.monotonic()
 while child.poll() is None:
  try:
   for p in psutil.Process(child.pid).children(recursive=True):
    try:identities[p.pid]={'pid':p.pid,'created_at':p.create_time(),'name':p.name()}
    except psutil.Error:pass
  except psutil.Error:pass
  if time.monotonic()-started>600:
   receipt['outer_timeout']=True
   for item in reversed(list(identities.values())):
    try:
     p=psutil.Process(item['pid'])
     if p.create_time()==item['created_at']:p.terminate()
    except psutil.Error:pass
   child.terminate();break
  time.sleep(.2)
 try:code=child.wait(timeout=10)
 except subprocess.TimeoutExpired:child.kill();code=child.wait(timeout=5)
remaining=[]
for item in identities.values():
 try:
  p=psutil.Process(item['pid'])
  if p.create_time()==item['created_at'] and p.is_running():remaining.append(item)
 except psutil.Error:pass
receipt.update({'finished_at':datetime.now(timezone.utc).isoformat(),'exit_code':code,'observed_child_processes':list(identities.values()),'remaining_owned_processes':remaining})
(out/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'exit_code':code,'remaining_owned_processes':remaining,'log':str(out/'run.log')},indent=2))
print((out/'run.log').read_text(encoding='utf-8')[-9000:])
sys.exit(code)
