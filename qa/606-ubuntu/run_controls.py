"""QA606's six fixed Ubuntu controls. Toolchain provisioning is workflow-only.

No dependency install/build, provider, Windows probe, generic command interface or retry.
"""
from pathlib import Path
import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time

import case_helpers as helpers

KIT=Path(__file__).resolve().parent
REPO=KIT.parents[1]
EVIDENCE=Path(os.environ["QA606_EVIDENCE"]).resolve()
SOURCE="2b55114b0c06061693efd18638c7e7a745e23088"
TARGET="4bc0e7aa8f042d3e2642653ab47328414e76f076"
COMPLETED=[]

def sha(data): return hashlib.sha256(data).hexdigest()
def write(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(obj,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
def git(*args): return subprocess.check_output(["git","-C",str(REPO),*args])
def now(): return datetime.datetime.now(datetime.timezone.utc).isoformat()

def verify_kit():
    manifest_bytes=(KIT / "KIT-MANIFEST.json").read_bytes()
    if sha(manifest_bytes)!=(KIT / "KIT-MANIFEST.sha256").read_text().split()[0]: raise RuntimeError("QA kit manifest seal mismatch")
    manifest=json.loads(manifest_bytes)
    for row in manifest["files"]:
        if sha((KIT / row["path"]).read_bytes())!=row["sha256"]: raise RuntimeError("Sealed QA input changed: "+row["path"])
    if manifest["source"]!=SOURCE or manifest["target"]!=TARGET: raise RuntimeError("QA source tuple mismatch")
    if git("rev-parse","HEAD^").decode().strip()!=SOURCE: raise RuntimeError("QA commit must have the exact product source as its parent")
    actual=git("rev-parse","HEAD").decode().strip()
    if actual!=os.environ.get("GITHUB_SHA"): raise RuntimeError("Checked-out QA commit differs from dispatch event")
    if os.environ.get("GITHUB_EVENT_NAME")!="workflow_dispatch" or not os.environ.get("GITHUB_REF","").startswith("refs/heads/qa/606-ubuntu-"):
        raise RuntimeError("QA-only dispatch/ref guard refused")
    changed=git("diff-tree","--no-commit-id","--name-only","-r",SOURCE,"HEAD").decode().splitlines()
    forbidden=[p for p in changed if p!=".github/workflows/routing-perf.yml" and not p.startswith("qa/606-ubuntu/")]
    if forbidden: raise RuntimeError("QA branch changed product paths: "+repr(forbidden))
    for row in manifest["product_pins"]:
        if git("rev-parse",SOURCE+":"+row["path"]).decode().strip()!=row["git_blob_sha1"]: raise RuntimeError("Source blob mismatch")
        if git("rev-parse","HEAD:"+row["path"]).decode().strip()!=row["git_blob_sha1"]: raise RuntimeError("QA branch altered product blob")
    return manifest,actual,changed

def initialize():
    EVIDENCE.mkdir(parents=True,exist_ok=True)
    manifest,actual,changed=verify_kit()
    shutil.copytree(KIT,EVIDENCE/"sealed-kit",ignore=shutil.ignore_patterns("__pycache__"))
    registration=json.loads((KIT / "source-context.json").read_text())["registration"]
    write(EVIDENCE / "initial-binding.json",{"created_at_utc":now(),"source":SOURCE,"target":TARGET,"qa_commit":actual,"qa_branch_delta":changed,"kit_manifest_sha256":sha((KIT / "KIT-MANIFEST.json").read_bytes()),"registration":registration,"runner":{k:os.environ.get(k) for k in ["RUNNER_OS","RUNNER_ARCH","ImageOS","ImageVersion","GITHUB_RUN_ID","GITHUB_RUN_ATTEMPT","GITHUB_REF","GITHUB_SHA"]},"source_pins":manifest["product_pins"],"scope":"six Ubuntu controls only; Windows aggregate remains unqualified; prior outcomes unchanged"})
    write(EVIDENCE / "state.json",{"state":"INITIALIZED_NO_CASE_EXECUTED","completed":[]})

def cheap_tree(root):
    result={}
    for folder,dirs,files in os.walk(root,followlinks=False):
        for name in dirs:
            path=Path(folder)/name
            result[path.relative_to(root).as_posix()+"/"]="directory"
        # Never traverse an unexpected dependency payload while handling a stop.
        dirs[:]=[name for name in dirs if name!="node_modules"]
        for name in files:
            path=Path(folder)/name
            if path.relative_to(root).as_posix()=="witness.jsonl": continue
            stat=path.stat()
            result[path.relative_to(root).as_posix()]=[stat.st_size,stat.st_mtime_ns]
        if len(result)>2000: raise RuntimeError("Unexpected input tree exceeds bounded fixture inventory")
    return result

def hashes(root,known=None):
    paths=known if known is not None else [p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file() and p.name!="witness.jsonl"]
    return {name:sha((root/name).read_bytes()) if (root/name).is_file() else None for name in sorted(paths)}

def proc_stat(pid):
    try:
        folder=Path("/proc")/str(pid)
        raw=(folder/"stat").read_text()
        values=raw[raw.rfind(")")+2:].split()
        return {"pid":int(pid),"ppid":int(values[1]),"pgid":int(values[2]),"sid":int(values[3]),"state":values[0],"start_ticks":int(values[19]),"uid":folder.stat().st_uid}
    except (FileNotFoundError,ProcessLookupError): return None

def owned_members(group,start):
    members=[]
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit(): continue
        row=proc_stat(int(entry.name))
        if row and row["pgid"]==group:
            if row["sid"]!=group or row["uid"]!=os.getuid() or row["start_ticks"]<start:
                raise RuntimeError("Process group ownership cannot be established")
            members.append(row)
    return members

def echo_new(reader,target):
    data=reader.read()
    if data:
        target.buffer.write(data)
        target.buffer.flush()

def stop_owned(proc,start):
    members=owned_members(proc.pid,start)
    if members:
        # The fresh session/group and creation bounds prove these are this invocation's members.
        try: os.killpg(proc.pid,signal.SIGKILL)
        except ProcessLookupError: pass  # Still require the actual empty-group readback below.
    deadline=time.monotonic()+3
    while time.monotonic()<deadline:
        proc.poll()
        members=owned_members(proc.pid,start)
        if not members: return []
        time.sleep(0.05)
    return members

def invoke(label,fixture,scalar,env):
    folder=EVIDENCE/"cases"/label
    folder.mkdir(parents=True,exist_ok=False)
    script=folder/"actual-command.sh"
    script.write_bytes((scalar+"\n").encode())
    before=hashes(fixture)
    cheap=cheap_tree(fixture)
    home=Path(env["HOME"])
    home_before=cheap_tree(home)
    if (fixture/"node_modules").exists(): raise RuntimeError("Unexpected installed fixture")
    command=["/usr/bin/timeout","--verbose","--signal=TERM","--kill-after=2s","30s","/bin/bash","-e",str(script)]
    started=time.monotonic()
    guard=None
    observed={}
    result={"label":label,"started_at_utc":now(),"command":command,"scalar":scalar,"cwd":str(fixture),"command_timeout_seconds":30,"stock_kill_after_seconds":2,"closure_budget_seconds":3,"before_hashes":before,"process_env":{"PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN":env.get("PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN"),"PATH":env["PATH"],"HOME":env["HOME"]}}
    write(folder/"invocation-start.json",result)
    stdout_path,stderr_path=folder/"stdout.log.txt",folder/"stderr.log.txt"
    with stdout_path.open("wb") as stdout,stderr_path.open("wb") as stderr:
        proc=subprocess.Popen(command,cwd=fixture,env=env,stdout=stdout,stderr=stderr,start_new_session=True)
        root=proc_stat(proc.pid)
        if not root or root["pgid"]!=proc.pid or root["sid"]!=proc.pid or root["uid"]!=os.getuid():
            proc.kill(); proc.wait(timeout=1)
            raise RuntimeError("Immediate timeout process/session identity unavailable; stop without next case")
        start=root["start_ticks"]
        result["owned_root_at_admission"]=root
        with stdout_path.open("rb") as out_reader,stderr_path.open("rb") as err_reader:
            try:
                while proc.poll() is None:
                    echo_new(out_reader,sys.stdout); echo_new(err_reader,sys.stderr)
                    for row in owned_members(proc.pid,start):
                        try: row["argv"]=(Path("/proc")/str(row["pid"])/"cmdline").read_bytes().split(b"\0")[:-1]
                        except (FileNotFoundError,ProcessLookupError): row["argv"]=[]; row["argv_limit"]="member exited between stat and argv read"
                        row["argv"]=[value.decode(errors="replace") for value in row["argv"]]
                        observed[(row["pid"],row["start_ticks"])]=row
                        if row["argv"] and "pnpm" in Path(row["argv"][0]).name and any(value in ["install","add"] or "verify-deps-before-run-install" in value for value in row["argv"][1:]):
                            guard="Unexpected install command in the owned session"; break
                    if guard: break
                    if cheap_tree(fixture)!=cheap or cheap_tree(home)!=home_before:
                        guard="First unexpected fixture/lock/dependency/home mutation"; break
                    text=stdout_path.read_bytes()+stderr_path.read_bytes()
                    if re.search(rb"verify-deps-before-run-install|(?m:^Progress: resolved )|(?m:^Packages: \+)",text):
                        guard="Unexpected installation output"; break
                    if time.monotonic()-started>35:
                        guard="Stock timeout did not close within its bounded allowance"; break
                    time.sleep(0.05)
            except Exception as error: guard="Owned group/input observation unavailable: "+repr(error)
            if guard: remaining=stop_owned(proc,start)
            else:
                remaining=owned_members(proc.pid,start)
                if remaining:
                    guard="Owned descendants remained after immediate command exit"
                    remaining=stop_owned(proc,start)
            echo_new(out_reader,sys.stdout); echo_new(err_reader,sys.stderr)
    try: code=proc.wait(timeout=1)
    except subprocess.TimeoutExpired: code=None; guard=guard or "Owned root wait unconfirmed"
    out,err=stdout_path.read_bytes(),stderr_path.read_bytes()
    after=hashes(fixture,before)
    unchanged=after==before and cheap_tree(fixture)==cheap and cheap_tree(home)==home_before
    if not unchanged: guard=guard or "Input hashes/context changed"
    if code in [124,125,126,127,137] or code is None: guard=guard or "Timeout/setup outcome, not product/mutant proof"
    if re.search(rb"verify-deps-before-run-install|(?m:^Progress: resolved )|(?m:^Packages: \+)",out+err): guard=guard or "Installation evidence"
    result.update(ended_at_utc=now(),elapsed_seconds=time.monotonic()-started,exit_code=code,guard_failure=guard,inputs_unchanged=unchanged,after_hashes=after,observed_owned_members=list(observed.values()),remaining_owned_members=remaining,stdout_sha256=sha(out),stderr_sha256=sha(err),no_node_modules=not (fixture/"node_modules").exists(),closure_readback_at_utc=now(),observation_limit="Owned session/group stat+argv samples at50ms; short-lived members may exit between samples. Literal command/source/runtime resolution plus output/input guards remain required.")
    write(folder/"result.json",result)
    if guard or remaining: raise RuntimeError("STOP: first invocation/input/closure guard; retained "+str(folder/"result.json"))
    result["text"]=(out+b"\n"+err).decode(errors="replace")
    return result

def clone(relative,run,name):
    destination=run/"fixtures"/name
    destination.parent.mkdir(parents=True,exist_ok=True)
    shutil.copytree(KIT/relative,destination)
    for item in json.loads((KIT/"fixture-input-pins.json").read_text())["files"]:
        if sha((destination/item["path"]).read_bytes())!=item["sha256"]: raise RuntimeError("Provisioned product context mismatch")
    with (EVIDENCE/"fixture-provisioning.jsonl").open("a") as log:
        log.write(json.dumps({"fixture":str(destination),"source":SOURCE,"full_lock_sha256":sha((destination/"pnpm-lock.yaml").read_bytes()),"timing":"before baseline hashing/process launch"})+"\n")
    return destination

def retain(row,ok):
    COMPLETED.append(row)
    write(EVIDENCE/"state.json",{"state":"RUNNING","completed":COMPLETED})
    if not ok: raise RuntimeError("STOP: first unexpected exit/diagnostic/witness/mutant outcome")

def capture_timeout_identity():
    # Three fixed read-only identity commands, before any venue/toolchain refusal.
    folder=EVIDENCE/"timeout-identity"
    folder.mkdir(parents=True,exist_ok=False)
    path=Path("/usr/bin/timeout")
    record={"captured_at_utc":now(),"path":str(path),"commands":{},"errors":[],"runner":{k:os.environ.get(k) for k in ["RUNNER_OS","RUNNER_ARCH","ImageOS","ImageVersion"]},"locale_before":{k:os.environ.get(k) for k in ["LANG","LC_ALL","LC_MESSAGES"]},"identity_command_locale":"C"}
    write(folder/"identity.json",record)
    try:
        stat=path.lstat()
        resolved=path.resolve(strict=True)
        record.update(resolved_path=str(resolved),is_symlink=path.is_symlink(),mode=stat.st_mode,uid=stat.st_uid,gid=stat.st_gid,bytes=resolved.stat().st_size,sha256=sha(resolved.read_bytes()))
    except Exception as error: record["errors"].append("timeout path: "+repr(error))
    try: record["os_release"]=(Path("/etc/os-release")).read_text()
    except Exception as error: record["errors"].append("os-release: "+repr(error))
    write(folder/"identity.json",record)
    commands=[("version",["/usr/bin/timeout","--version"]),("owner",["/usr/bin/dpkg-query","--search","/usr/bin/timeout"]),("package",["/usr/bin/dpkg-query","--show","--showformat=${binary:Package}\t${Version}\t${Status}\n","coreutils"])]
    for label,command in commands:
        row={"command":command,"started_at_utc":now(),"timeout_seconds":10,"exit_code":None}
        record["commands"][label]=row
        write(folder/"identity.json",record)
        stdout,stderr=b"",b""
        try:
            result=subprocess.run(command,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10,check=False,env=dict(os.environ,LC_ALL="C",LANG="C"))
            stdout,stderr=result.stdout,result.stderr
            row["exit_code"]=result.returncode
        except subprocess.TimeoutExpired as error:
            stdout,stderr=error.stdout or b"",error.stderr or b""
            row["error"]=repr(error)
        except Exception as error: row["error"]=repr(error)
        (folder/(label+".stdout.log.txt")).write_bytes(stdout)
        (folder/(label+".stderr.log.txt")).write_bytes(stderr)
        row.update(ended_at_utc=now(),stdout=stdout.decode(errors="replace"),stderr=stderr.decode(errors="replace"),stdout_sha256=sha(stdout),stderr_sha256=sha(stderr))
        write(folder/"identity.json",record)
        print("QA606 timeout identity "+label+": "+json.dumps(row,ensure_ascii=False),flush=True)
    return record

def run():
    verify_kit()
    timeout_identity=capture_timeout_identity()
    if os.environ.get("PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN")!="false": raise RuntimeError("Canonical no-auto-install setting missing")
    commands=timeout_identity["commands"]
    if timeout_identity["errors"] or any(row.get("error") or row["exit_code"]!=0 for row in commands.values()): raise RuntimeError("Recorded timeout identity unavailable; no control started")
    release={line.split("=",1)[0]:line.split("=",1)[1].strip('"') for line in timeout_identity["os_release"].splitlines() if "=" in line}
    if release.get("ID")!="ubuntu" or release.get("VERSION_ID")!="24.04" or timeout_identity["runner"].get("RUNNER_OS")!="Linux" or timeout_identity["runner"].get("RUNNER_ARCH")!="X64" or timeout_identity["runner"].get("ImageOS")!="ubuntu24": raise RuntimeError("Reviewed stock Ubuntu24 x64 venue unavailable")
    if timeout_identity.get("resolved_path")!="/usr/bin/timeout" or timeout_identity.get("is_symlink") or timeout_identity.get("uid")!=0 or timeout_identity["mode"] & 0o170000 != 0o100000 or timeout_identity["mode"] & 0o022: raise RuntimeError("Stock timeout path/ownership/mode binding unavailable")
    timeout_version=commands["version"]["stdout"].splitlines()[0] if commands["version"]["stdout"].splitlines() else ""
    if not timeout_version.startswith("timeout (GNU coreutils)"): raise RuntimeError("Reviewed stock GNU timeout unavailable")
    if timeout_version!="timeout (GNU coreutils) 9.4": raise RuntimeError("Reviewed Ubuntu24 GNU timeout version unavailable")
    if not re.fullmatch(r"coreutils(?::amd64)?: /usr/bin/timeout\n?",commands["owner"]["stdout"]): raise RuntimeError("Recorded timeout package owner differs from coreutils")
    package=commands["package"]["stdout"].strip().split("\t")
    if len(package)!=3 or package[0] not in ["coreutils","coreutils:amd64"] or not package[1].startswith("9.4-") or package[2]!="install ok installed": raise RuntimeError("Reviewed installed coreutils9.4 package unavailable")
    node_lookup,pnpm_lookup=shutil.which("node"),shutil.which("pnpm")
    if not node_lookup or not pnpm_lookup: raise RuntimeError("Exact toolchain launchers unavailable")
    node=Path(node_lookup).resolve(strict=True)
    # Retain the installed launcher directory for nested `pnpm` script commands.
    pnpm=Path(pnpm_lookup).absolute()
    pnpm_target=pnpm.resolve(strict=True)
    versions={"node":subprocess.check_output([str(node),"--version"],timeout=10).decode().strip(),"pnpm":subprocess.check_output([str(pnpm),"--version"],timeout=10).decode().strip()}
    if versions!={"node":"v22.23.4","pnpm":"12.8.1"}: raise RuntimeError("Exact toolchain unavailable")
    write(EVIDENCE/"toolchain.json",{"versions":versions,"node_path":str(node),"node_sha256":sha(node.read_bytes()),"pnpm_launcher":str(pnpm),"pnpm_resolved_target":str(pnpm_target),"pnpm_target_sha256":sha(pnpm_target.read_bytes()),"timeout_version":timeout_version,"timeout_sha256":timeout_identity["sha256"],"timeout_identity_record":"timeout-identity/identity.json","timeout_package_version":package[1],"runtime_resolution":"sealed node commands + canonical inherited PATH; no Windows image observer"})
    env={k:v for k,v in os.environ.items() if not k.upper().startswith("GG_") and k.upper() not in ["NODE_OPTIONS","NODE_V8_COVERAGE","BASH_ENV","ENV","GITHUB_TOKEN","NODE_AUTH_TOKEN","JEV_API_KEY"]}
    env.update(PATH=str(node.parent)+":"+str(pnpm.parent)+":/usr/local/bin:/usr/bin:/bin",PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN="false",HOME=str(EVIDENCE/"empty-runtime-home"))
    Path(env["HOME"]).mkdir()
    helpers.clone_fixture=clone
    try:
        for case,expected in [("F01",0),("F02",1)]:
            fixture,names,chain=helpers.aggregate_fixture("fixtures/"+case,EVIDENCE,"aggregate-"+case)
            r=invoke("aggregate-"+case,fixture,"pnpm check",dict(env,GG_QA606_WITNESS=str(fixture/"witness.jsonl")))
            required=[name for name in (names if expected==0 else names[:names.index("check:decisions")]) if name!="check:decisions"]
            actual=helpers.witness_names(fixture)
            diagnostic=expected==0 or "not indexed: ADR-0038-fixture-decided.md" in r["text"]
            retain({"case":"aggregate-"+case,"exit":r["exit_code"],"expected_exit":expected,"exact_original_chain":chain,"expected_witnesses":required,"actual_witnesses":actual,"checker_diagnostic":diagnostic},r["exit_code"]==expected and actual==required and diagnostic)
        fixture,names,chain=helpers.aggregate_fixture("fixtures/F02",EVIDENCE,"mutation-aggregate-removed")
        pkg=json.loads((fixture/"package.json").read_text())
        pkg["scripts"]["check"]=" && ".join("pnpm "+name for name in names if name!="check:decisions")
        (fixture/"package.json").write_text(json.dumps(pkg,indent=2)+"\n")
        r=invoke("mutation-aggregate-removed",fixture,"pnpm check",dict(env,GG_QA606_WITNESS=str(fixture/"witness.jsonl")))
        witnesses=helpers.witness_names(fixture)
        expected_witnesses=[name for name in names if name!="check:decisions"]
        retain({"case":"mutation-aggregate-removed","exit":r["exit_code"],"negative_oracle_rejects_deliberately_invalid_success":r["exit_code"]==0,"expected_witnesses":expected_witnesses,"actual_witnesses":witnesses},r["exit_code"]==0 and witnesses==expected_witnesses)
        workflow=(KIT/"source-ci.yml").read_bytes()
        step=helpers.repository_step(workflow)
        write(EVIDENCE/"actual-ci-step.json",step)
        for case,expected in [("F01",0),("F02",1)]:
            fixture=clone("fixtures/"+case,EVIDENCE,"ci-scalar-"+case)
            r=invoke("ci-scalar-"+case,fixture,step["run"],env)
            diagnostic=expected==0 or "not indexed: ADR-0038-fixture-decided.md" in r["text"]
            retain({"case":"ci-scalar-"+case,"exit":r["exit_code"],"expected_exit":expected,"source_lines":[step["first_line"],step["last_line"]],"checker_diagnostic":diagnostic},r["exit_code"]==expected and diagnostic)
        mutant=workflow.decode().replace("\r\n","\n").replace(step["source_block"],"")
        (EVIDENCE/"ci-step-removed.yml").write_bytes(mutant.encode())
        try: helpers.repository_step(mutant.encode()); caught=False
        except ValueError as error: caught=True; write(EVIDENCE/"ci-removal-mutant.json",{"reader_refused":True,"reason":str(error)})
        retain({"case":"mutation-ci-step-removed","reader_refused_removed_gate":caught},caught)
        write(EVIDENCE/"state.json",{"state":"PASS_SIX_UBUNTU_CONTROLS_ONLY","source":SOURCE,"target":TARGET,"completed":COMPLETED,"windows_aggregate":"unqualified; all V1-V5 originals retained","full_required_CI":"separate gate"})
    except Exception as error:
        write(EVIDENCE/"state.json",{"state":"STOPPED_INCOMPLETE","completed":COMPLETED,"error":repr(error),"no_retry":True})
        raise

def seal():
    EVIDENCE.mkdir(parents=True,exist_ok=True)
    artifact=Path(os.environ["QA606_ARTIFACT"]).resolve()
    artifact.mkdir(parents=True,exist_ok=True)
    rows=[]
    excluded=[]
    for folder,dirs,files in os.walk(EVIDENCE,followlinks=False):
        for name in list(dirs):
            if name in ["node_modules","empty-runtime-home"]:
                excluded.append((Path(folder)/name).relative_to(EVIDENCE).as_posix())
                dirs.remove(name)
        for name in sorted(files):
            path=Path(folder)/name
            if name in ["MANIFEST.json","MANIFEST.sha256"]: continue
            relative=path.relative_to(EVIDENCE).as_posix()
            target=artifact/relative
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(path,target)
            rows.append({"path":relative,"bytes":path.stat().st_size,"sha256":sha(path.read_bytes())})
    data=(json.dumps({"sealed_at_utc":now(),"source":SOURCE,"target":TARGET,"files":rows,"excluded_payloads":excluded,"scope":"Raw outcomes/inputs retained; unexpected dependency/home payloads are not recursively archived. Ubuntu only; Windows limitation/full CI gates retained."},indent=2)+"\n").encode()
    (artifact/"MANIFEST.json").write_bytes(data)
    (artifact/"MANIFEST.sha256").write_text(sha(data)+"  MANIFEST.json\n")
    print("QA606 inner evidence manifest "+sha(data),flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--initialize",action="store_true")
    parser.add_argument("--run",action="store_true")
    parser.add_argument("--seal",action="store_true")
    args=parser.parse_args()
    if sum([args.initialize,args.run,args.seal])!=1: raise SystemExit("Choose exactly one bounded workflow phase")
    try:
        if args.initialize: initialize()
        elif args.run: run()
        else: seal()
    except Exception as error:
        write(EVIDENCE/"state.json",{"state":"STOPPED_INCOMPLETE","phase":"initialize" if args.initialize else "run" if args.run else "seal","completed":COMPLETED,"error":repr(error),"no_retry":True})
        raise
