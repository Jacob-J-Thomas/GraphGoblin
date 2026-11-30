import datetime
import hashlib
import json
import pathlib
import subprocess
from PIL import Image

out = pathlib.Path(__file__).resolve().parent
repo = pathlib.Path('G:/ggq/gg-642-qa/GraphGoblin')
head = '4ed25bca3b87305b04b294fb2ca4408eca6f1204'
target = 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4'
path = 'docs/10-testing-and-quality.md'
sha = lambda data: hashlib.sha256(data).hexdigest()
def git(*args):
    return subprocess.check_output(['git',*args], cwd=repo)
observation = {'finding':'Q642-1','path':path,'current_normative_section':True,'candidate':head,'target':target,'evidence':{}}
for label,ref in [('target',target),('candidate',head)]:
    data = git('show',f'{ref}:{path}')
    lines = data.decode().splitlines()
    observation['evidence'][label] = {'sha256':sha(data),'excerpt':[{'line':n,'text':lines[n-1]} for n in range(276,284)]}
(out/'doc10-policy-observation.json').write_text(json.dumps(observation,indent=2)+'\n',encoding='utf-8')
status = git('status','--porcelain=v1').decode()
(out/'final-state.json').write_text(json.dumps({'head':git('rev-parse','HEAD').decode().strip(),'tree':git('rev-parse','HEAD^{tree}').decode().strip(),'status_porcelain':status,'png_size':Image.open(out/'candidate-independent.png').size},indent=2)+'\n',encoding='utf-8')
limits = {
 'verdict':'FAIL', 'candidate':head, 'target':target, 'failure':'Q642-1: doc10 current policy retains the removed extra Swift branch-outcome requirement',
 'unperformed':['browser/GitHub rendering','owner visual approval','native microphone/platform/application testing','full application/unit/coverage suites','signed merge/current-target CI validation','author-provider provenance validation'],
 'render_limit':'draw.io PNG renders embedded model; committed visible SVG labels/structure/geometry were separately compared programmatically',
 'no_claim':['owner acceptance','formal review scan','merge approval','deployment'],
 'qa_checkout_clean':status == ''
}
(out/'observed-limits.json').write_text(json.dumps(limits,indent=2)+'\n',encoding='utf-8')
files = [p for p in out.rglob('*') if p.is_file() and p.name not in ['artifact-manifest.json','artifact-manifest.sha256']]
manifest = {
 'created_at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'qa_role':'/root/qa_642', 'verdict':'FAIL', 'candidate':head, 'target':target,
 'plan_sha256':sha((out/'independent-qa-plan.md').read_bytes()),
 'raw_report':'REPORT.md.txt','raw_report_sha256':sha((out/'REPORT.md.txt').read_bytes()),
 'artifacts':[{'path':str(p.relative_to(out)).replace('\\','/'),'bytes':p.stat().st_size,'sha256':sha(p.read_bytes())} for p in sorted(files)]
}
manifest_path=out/'artifact-manifest.json'
manifest_path.write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
manifest_hash=sha(manifest_path.read_bytes())
(out/'artifact-manifest.sha256').write_text(manifest_hash+'  artifact-manifest.json\n',encoding='utf-8')
print(json.dumps({'verdict':manifest['verdict'],'raw_report_sha256':manifest['raw_report_sha256'],'manifest_sha256':manifest_hash,'artifact_count':len(files),'qa_checkout_clean':status == ''}))
