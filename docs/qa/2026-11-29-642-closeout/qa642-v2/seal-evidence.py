import datetime
import hashlib
import json
import pathlib
import subprocess

out=pathlib.Path(__file__).resolve().parent
repo=pathlib.Path('G:/ggq/gg-642-qa/GraphGoblin')
sha=lambda b:hashlib.sha256(b).hexdigest()
head='b68c7a10bc066da72c26b53f718a3680dd12c079'
target='c910c30f1cc91b7c52915bc4c25d9e45d4853fa4'
status=subprocess.check_output(['git','status','--porcelain=v1'],cwd=repo).decode()
limits={'candidate':head,'target':target,'verdict':'PASS','scope':'independent bounded behavior/documentation QA under original frozen plan','original_verdict_preserved':'FAIL at 4ed25bca3b87305b04b294fb2ca4408eca6f1204','unchanged_diagram_rerendered':False,'unperformed':['browser/GitHub rendering','owner visual/native/platform acceptance','full application/unit/coverage tests','formal review scan','author-provider provenance validation','signed merge authority and external CI validation','publication/deployment'],'original_console_failure_raw_output':'tool transcript only; no separate local raw failed-console log; separate addendum records limitation','qa_checkout_clean':status==''}
(out/'observed-limits.json').write_text(json.dumps(limits,indent=2)+'\n',encoding='utf-8')
(out/'final-state.json').write_text(json.dumps({'head':subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo).decode().strip(),'status_porcelain':status},indent=2)+'\n',encoding='utf-8')
paths=[p for p in out.rglob('*') if p.is_file() and p.name not in ['artifact-manifest.json','artifact-manifest.sha256']]
manifest={'created_at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'qa_role':'/root/qa_642','verdict':'PASS','candidate':head,'target':target,'prior_qa_head':'4ed25bca3b87305b04b294fb2ca4408eca6f1204','frozen_plan_sha256':'11c420efbc550c16734bbe6d4af0187eb91725071fc534875b9c8048da326e30','original_packet_manifest_sha256':'979492a90c9f8a093bbcc3210db9506b2f327a7d1d6f66e66b4f4d6490d872ea','raw_report':'REPORT.md.txt','raw_report_sha256':sha((out/'REPORT.md.txt').read_bytes()),'artifacts':[{'path':str(p.relative_to(out)).replace('\\','/'),'bytes':p.stat().st_size,'sha256':sha(p.read_bytes())} for p in sorted(paths)]}
mp=out/'artifact-manifest.json'
mp.write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
mh=sha(mp.read_bytes())
(out/'artifact-manifest.sha256').write_text(mh+'  artifact-manifest.json\n',encoding='utf-8')
print(json.dumps({'verdict':manifest['verdict'],'raw_report_sha256':manifest['raw_report_sha256'],'manifest_sha256':mh,'artifact_count':len(paths),'qa_checkout_clean':status==''}))
