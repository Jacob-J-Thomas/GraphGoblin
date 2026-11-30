import datetime
import hashlib
import json
import pathlib
import subprocess

out=pathlib.Path(__file__).resolve().parent
repo=pathlib.Path('G:/ggq/gg-642-qa/GraphGoblin')
head='268d3df048f88c54ea0cd4fdfd93f513f006ead3'
parent='b97f33bb6053babea9c2147292f8b022d46aea76'
prior='b68c7a10bc066da72c26b53f718a3680dd12c079'
target='c910c30f1cc91b7c52915bc4c25d9e45d4853fa4'
sha=lambda b:hashlib.sha256(b).hexdigest()
def git(*args):
    return subprocess.check_output(['git',*args],cwd=repo)

preservation=[]
for directory,expected_manifest in [('qa642','979492a90c9f8a093bbcc3210db9506b2f327a7d1d6f66e66b4f4d6490d872ea'),('qa642-v2','066a842845304dc08645b88f37087244fccd93861326700bf73918af672b5265')]:
    packet=out.parent/directory
    mp=packet/'artifact-manifest.json'
    m=json.loads(mp.read_text(encoding='utf-8'))
    artifacts=[]
    for a in m['artifacts']:
        p=packet/a['path']
        actual=sha(p.read_bytes()) if p.exists() else None
        artifacts.append({'path':a['path'],'expected_sha256':a['sha256'],'actual_sha256':actual,'match':actual==a['sha256']})
    preservation.append({'packet':directory,'verdict':m['verdict'],'manifest_sha256':sha(mp.read_bytes()),'expected_manifest_sha256':expected_manifest,'manifest_matches':sha(mp.read_bytes())==expected_manifest,'all_artifacts_match':all(a['match'] for a in artifacts),'artifacts':artifacts})
(out/'prior-evidence-preservation.json').write_text(json.dumps(preservation,indent=2)+'\n',encoding='utf-8')

paths=git('diff','--name-only',target,prior).decode().splitlines()
binding={
 'observed_at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'qa_role':'/root/qa_642 (independent behavior/documentation QA)',
 'head':head,'parent':parent,'prior_qa_head':prior,'target':target,
 'tree':git('rev-parse',f'{head}^{{tree}}').decode().strip(),
 'actual_parents':git('show','-s','--format=%P',head).decode().strip().split(),
 'status_porcelain':git('status','--porcelain=v1').decode(),
 'changed_from_parent':git('diff','--name-only',parent,head).decode().splitlines(),
 'changed_from_prior_qa':git('diff','--name-only',prior,head).decode().splitlines(),
 'prior_seven_source_paths':{},
 'index':{},
 'published_qa_paths':{},
}
for p in paths:
    a,b=git('show',f'{prior}:{p}'),git('show',f'{head}:{p}')
    binding['prior_seven_source_paths'][p]={'prior_blob':git('rev-parse',f'{prior}:{p}').decode().strip(),'candidate_blob':git('rev-parse',f'{head}:{p}').decode().strip(),'prior_sha256':sha(a),'candidate_sha256':sha(b),'exact_bytes_unchanged':a==b}
for label,ref in [('parent',parent),('candidate',head)]:
    data=git('show',f'{ref}:docs/decisions/README.md')
    lines=data.decode().splitlines()
    binding['index'][label]={'sha256':sha(data),'excerpt':[{'line':n,'text':lines[n-1]} for n in range(101,109)]}
for p in git('ls-tree','-r','--name-only',parent,'docs/qa').decode().splitlines():
    if '642' in p:
        a,b=git('rev-parse',f'{parent}:{p}').decode().strip(),git('rev-parse',f'{head}:{p}').decode().strip()
        binding['published_qa_paths'][p]={'parent_blob':a,'candidate_blob':b,'exact_blob_unchanged':a==b}
(out/'source-binding.json').write_text(json.dumps(binding,indent=2)+'\n',encoding='utf-8')
(out/'index-correction.diff.txt').write_bytes(git('diff','--no-ext-diff',parent,head))
patterns=[
 'branch[- ]outcome|branch[- ]behaviou?r|behavior tests.{0,30}branch|native Swift|Swift.{0,80}branch|Swift.{0,80}coverage|coverage.{0,80}Swift',
 'ADR-0083|test:macos-coverage|90%.{0,40}region',
]
search_results=[]
for i,pattern in enumerate(patterns,1):
    args=['grep','-n','-i','-E',pattern,head,'--','AGENTS.md','docs',':(exclude)docs/qa/**',':(exclude)docs/delivery/**',':(exclude)docs/research/**']
    result=subprocess.run(['git',*args],cwd=repo,capture_output=True)
    (out/f'current-policy-search-{i}.log.txt').write_bytes(result.stdout+result.stderr)
    search_results.append({'args':['git',*args],'exit':result.returncode,'match_lines':len(result.stdout.decode().splitlines())})
(out/'search-scope.json').write_text(json.dumps({'candidate':head,'scope':'AGENTS.md and docs excluding historical QA/delivery/research trees; both searches are targeted evidence, not a guarantee over arbitrary alternate wording','searches':search_results},indent=2)+'\n',encoding='utf-8')
print(json.dumps({'head':head,'tree':binding['tree'],'changed_from_parent':binding['changed_from_parent'],'prior_seven_source_bytes_unchanged':all(a['exact_bytes_unchanged'] for a in binding['prior_seven_source_paths'].values()),'published_qa_artifact_count':len(binding['published_qa_paths']),'published_qa_blobs_unchanged':all(a['exact_blob_unchanged'] for a in binding['published_qa_paths'].values()),'prior_packets_intact':all(p['manifest_matches'] and p['all_artifacts_match'] for p in preservation),'search_results':search_results,'status_porcelain':binding['status_porcelain']}))
