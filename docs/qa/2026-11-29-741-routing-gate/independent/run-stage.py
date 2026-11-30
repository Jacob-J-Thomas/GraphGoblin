"""Bounded QA stage; never overwrite an earlier attempt or touch owner processes."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, os, shutil, subprocess, sys, time
import psutil

sys.stdout.reconfigure(encoding='utf-8')
ROOT = Path(__file__).resolve().parent
REPO = Path(r'G:\ggq\gg-741-qa\GraphGoblin')
GIT = r'C:\Program Files\Git\cmd\git.exe'
NODE = Path(r'C:\Users\98jak\.claude\codex-runs\GraphGoblin\runtime\node-v22.23.4-win-x64')
stage, expected = sys.argv[1:3]
label = sys.argv[3] if len(sys.argv)>3 else stage
assert label.replace('-','').isalnum(), 'Safe scratch output folder only'
assert stage in ('install', 'build', 'focused', 'observer')
assert len(expected) == 40 and all(c in '0123456789abcdef' for c in expected)
def git(*args):
    return subprocess.run([GIT, *args], cwd=REPO, text=True, capture_output=True, check=True).stdout.strip()
assert git('rev-parse', 'HEAD') == expected
assert not git('status', '--porcelain'), 'QA requires unchanged tracked/untracked source'
out = ROOT / label
assert not out.exists(), 'Do not overwrite or silently retry'
out.mkdir()
env = os.environ.copy()
env['PATH'] = str(NODE) + os.pathsep + env['PATH']
for key in list(env):
    if key.startswith('GG_') or key == 'LIVE':
        env.pop(key)
env.update({'CI':'1', 'LIVE':'0', 'GG_E2E_BROWSER_CHANNEL':'msedge',
            'GG_E2E_WEB_DIST':str(REPO/'apps/web/dist'), 'PLAYWRIGHT_HTML_OPEN':'never',
            'PLAYWRIGHT_JSON_OUTPUT_FILE':str(out/'results.json'),
            'PLAYWRIGHT_HTML_OUTPUT_DIR':str(out/'html')})
pnpm = shutil.which('pnpm.cmd', path=env['PATH'])
assert pnpm
version = subprocess.run([str(NODE/'node.exe'), '--version'], capture_output=True, text=True, check=True).stdout.strip()
assert version == 'v22.23.4'
argv = {
    'install':[pnpm, 'install', '--frozen-lockfile'],
    'build':[pnpm, 'build', '--force'],
    'focused':[pnpm, '--filter', '@graphgoblin/web', 'exec', 'playwright', 'test',
               'e2e/routing-toolbar.spec.ts', '--project=chromium', '--workers=1', '--retries=0',
               '--output='+str(out/'test-results'), '--reporter=list,json'],
    'observer':[str(NODE/'node.exe'), str(ROOT/'public-observer.cjs'), str(REPO), str(out), expected],
}[stage]
receipt = {'stage':stage, 'label':label, 'started_at':datetime.now(timezone.utc).isoformat(),
           'source_commit':expected, 'checkout':str(REPO), 'argv':argv, 'cwd':str(REPO),
           'node_version':version, 'node_path':str(NODE), 'web_tree':git('rev-parse','HEAD:apps/web'),
           'test_blob':git('rev-parse','HEAD:apps/web/e2e/routing-toolbar.spec.ts'),
           'lock_blob':git('rev-parse','HEAD:pnpm-lock.yaml'), 'zero_retries':True,
           'formal_scan':False, 'browser_channel':'msedge', 'provider_inference':False}
if stage in ('focused','observer'):
    receipt['built_web_inventory'] = [{'path':str(f.relative_to(REPO/'apps/web/dist')), 'sha256':hashlib.sha256(f.read_bytes()).hexdigest()}
        for f in sorted((REPO/'apps/web/dist').rglob('*')) if f.is_file()]
identities = {}
budget = {'install':600,'build':900,'focused':300,'observer':180}[stage]
with (out/'run.log').open('w',encoding='utf-8') as log:
    child = subprocess.Popen(argv,cwd=REPO,env=env,stdout=log,stderr=subprocess.STDOUT)
    started = time.monotonic()
    while child.poll() is None:
        try:
            for proc in psutil.Process(child.pid).children(recursive=True):
                try: identities[proc.pid] = {'pid':proc.pid,'created_at':proc.create_time(),'name':proc.name()}
                except psutil.Error: pass
        except psutil.Error: pass
        if time.monotonic()-started > budget:
            receipt['timeout'] = True
            for identity in reversed(list(identities.values())):
                try:
                    proc = psutil.Process(identity['pid'])
                    if proc.create_time() == identity['created_at']: proc.terminate()
                except psutil.Error: pass
            child.terminate()
            break
        time.sleep(.2)
    try: code = child.wait(timeout=10)
    except subprocess.TimeoutExpired:
        child.kill(); code = child.wait(timeout=5)
remaining = []
for identity in identities.values():
    try:
        proc = psutil.Process(identity['pid'])
        if proc.create_time() == identity['created_at'] and proc.is_running(): remaining.append(identity)
    except psutil.Error: pass
receipt.update({'finished_at':datetime.now(timezone.utc).isoformat(), 'exit_code':code,
                'observed_children':list(identities.values()), 'remaining_owned_processes':remaining,
                'source_status_after':git('status','--porcelain')})
(out/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'stage':stage,'exit_code':code,'remaining_owned_processes':remaining,'log':str(out/'run.log')},indent=2))
print((out/'run.log').read_text(encoding='utf-8')[-7000:])
sys.exit(code)
