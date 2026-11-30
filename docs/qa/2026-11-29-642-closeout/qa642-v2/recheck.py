import datetime
import hashlib
import json
import pathlib
import subprocess

out=pathlib.Path(__file__).resolve().parent
old=out.parent/'qa642'
repo=pathlib.Path('G:/ggq/gg-642-qa/GraphGoblin')
head='b68c7a10bc066da72c26b53f718a3680dd12c079'
prior='4ed25bca3b87305b04b294fb2ca4408eca6f1204'
target='c910c30f1cc91b7c52915bc4c25d9e45d4853fa4'
sha=lambda b:hashlib.sha256(b).hexdigest()
def git(*args):
    return subprocess.check_output(['git',*args],cwd=repo)
prior_manifest_path=old/'artifact-manifest.json'
prior_manifest=json.loads(prior_manifest_path.read_text(encoding='utf-8'))
preservation=[]
for artifact in prior_manifest['artifacts']:
    p=old/artifact['path']
    actual=sha(p.read_bytes()) if p.exists() else None
    preservation.append({'path':artifact['path'],'expected_sha256':artifact['sha256'],'actual_sha256':actual,'match':actual==artifact['sha256']})
preservation_result={
 'original_manifest_sha256':sha(prior_manifest_path.read_bytes()),
 'expected_original_manifest_sha256':'979492a90c9f8a093bbcc3210db9506b2f327a7d1d6f66e66b4f4d6490d872ea',
 'original_raw_report_sha256':sha((old/'REPORT.md.txt').read_bytes()),
 'original_plan_sha256':sha((old/'independent-qa-plan.md').read_bytes()),
 'all_27_original_artifacts_match':all(p['match'] for p in preservation),
 'artifacts':preservation,
}
(out/'original-evidence-preservation.json').write_text(json.dumps(preservation_result,indent=2)+'\n',encoding='utf-8')
prior_paths=git('diff','--name-only',target,prior).decode().splitlines()
binding={
 'observed_at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'qa_role':'/root/qa_642 (independent behavior/documentation QA)',
 'repository':str(repo),'head':head,'target':target,'prior_qa_head':prior,
 'tree':git('rev-parse','HEAD^{tree}').decode().strip(),
 'head_parents':git('show','-s','--format=%P',head).decode().strip().split(),
 'status_porcelain':git('status','--porcelain=v1').decode(),
 'changed_from_prior':git('diff','--name-only',prior,head).decode().splitlines(),
 'changed_from_target':git('diff','--name-only',target,head).decode().splitlines(),
 'prior_six_paths':{},
 'doc10':{},
}
for p in prior_paths:
    a=git('show',f'{prior}:{p}')
    b=git('show',f'{head}:{p}')
    binding['prior_six_paths'][p]={'prior_blob':git('rev-parse',f'{prior}:{p}').decode().strip(),'candidate_blob':git('rev-parse',f'{head}:{p}').decode().strip(),'prior_sha256':sha(a),'candidate_sha256':sha(b),'exact_bytes_unchanged':a==b}
for label,ref in [('prior',prior),('candidate',head)]:
    data=git('show',f'{ref}:docs/10-testing-and-quality.md')
    binding['doc10'][label]={'sha256':sha(data),'excerpt':[{'line':i+1,'text':text} for i,text in enumerate(data.decode().splitlines()) if 270<=i+1<=315]}
(out/'source-binding.json').write_text(json.dumps(binding,indent=2)+'\n',encoding='utf-8')
(out/'correction.diff.txt').write_bytes(git('diff','--no-ext-diff',prior,head))
print(json.dumps({'head':head,'tree':binding['tree'],'changed_from_prior':binding['changed_from_prior'],'prior_six_bytes_unchanged':all(p['exact_bytes_unchanged'] for p in binding['prior_six_paths'].values()),'original_artifacts_preserved':preservation_result['all_27_original_artifacts_match'],'original_manifest_sha256':preservation_result['original_manifest_sha256'],'status_porcelain':binding['status_porcelain']}))
