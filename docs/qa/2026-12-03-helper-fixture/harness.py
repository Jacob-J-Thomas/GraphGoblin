#!/usr/bin/env python3
"""One paired #794 delayed case0 check and one unmodified Windows helper run.

Only Git reads the source checkout. Builds and execution use disposable copies,
an allowlisted environment, and an outer kill-on-close Windows job. No network,
provider, service, browser, store, privilege change or process enumeration.
"""
import argparse
import datetime
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

BASE = "c89e6b79db458d5f2a2e398dce2d9671db330e3e"
CANDIDATE = "fc982ac20d9c56661aba7d3326ccefe7e583c12b"
NATIVE = "apps/windows-launcher/NativeChecks.cs"
LAUNCHER = "apps/windows-launcher/Launcher.cs"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def environment(node, directory):
    # Do not copy ambient provider settings, NODE_OPTIONS, credentials or user paths.
    env = {name: os.environ[name] for name in ("SystemRoot", "WINDIR") if name in os.environ}
    env.update({"PATH": str(node.parent), "HOME": str(directory), "USERPROFILE": str(directory),
                "APPDATA": str(directory), "LOCALAPPDATA": str(directory),
                "TMP": str(directory), "TEMP": str(directory)})
    return env


def execute(argv, *, cwd, env, timeout=30):
    return subprocess.run([str(arg) for arg in argv], cwd=cwd, env=env,
                          capture_output=True, timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW)


def paired_copy(data):
    text = data.decode("utf-8")
    positive = '        string expiredMarker = Path.Combine(work, "expired-helper-must-not-start");'
    scripts = "        string[] scripts = {"
    a, b = text.index(positive), text.index(scripts, text.index(positive))
    text = text[:a] + '        Console.WriteLine("qa-positive-control passed");\n' + text[b:]
    old = '            "process.stdout.write(Buffer.from([0xff]))",'
    assert text.count(old) == 1
    text = text.replace(old, '            "setTimeout(()=>process.stdout.write(Buffer.from([0xff])),1500)",')
    old = "        for (int i = 0; i < scripts.Length; i++) {"
    assert text.count(old) == 1
    text = text.replace(old, "        for (int i = 0; i < 1; i++) {")
    old = '            catch (LauncherFailure refused) {\n                Check(refused.Code == codes[i],'
    assert text.count(old) == 1
    new = '            catch (LauncherFailure refused) {\n                Console.WriteLine("qa-case0 " + new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new { code = refused.Code, observation = refused.Observation, childExit = refused.ChildExit }));\n                Check(refused.Code == codes[i],'
    text = text.replace(old, new)
    a = text.index("        // The same executable survives outside the helper's private job.")
    b = text.index('    /// <summary>The same immutable cutoff', a)
    return (text[:a] + "    }\n\n" + text[b:]).encode("utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--node", type=Path, required=True)
    parser.add_argument("--git", type=Path, required=True)
    parser.add_argument("--prior-log", type=Path, required=True)
    args = parser.parse_args()
    out = Path(__file__).resolve().parent
    assert os.name == "nt" and args.node.name.lower() == "node.exe"
    checks = {"source": CANDIDATE, "baseline": BASE, "timestampUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
              "scope": "NativeChecks.HelperChecks only; delayed paired case0 then one unmodified candidate run", "executions": []}
    node_before = digest(args.node.read_bytes())
    with tempfile.TemporaryDirectory(prefix="gg-qa794-native-") as scratch:
        scratch = Path(scratch)
        env = environment(args.node, scratch)
        compiler = Path(env["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
        checks["environmentKeys"] = sorted(env)
        checks["runtime"] = {"sha256Before": node_before, "fileSize": args.node.stat().st_size}
        version = execute([args.node, "--version"], cwd=scratch, env=env)
        assert version.returncode == 0 and version.stdout.strip() == b"v22.23.4"
        checks["runtime"]["version"] = version.stdout.decode().strip()

        def git(*argv):
            result = execute([args.git, "-C", args.repo, *argv], cwd=scratch, env=env)
            assert result.returncode == 0, result.stderr.decode("utf-8", "replace")
            return result.stdout

        before = git("status", "--porcelain")
        checks["checkoutStatusBefore"] = before.decode()
        assert before == b""
        checks["checkoutHeadBefore"] = git("rev-parse", "HEAD").decode().strip()
        launcher = git("show", CANDIDATE + ":" + LAUNCHER)
        assert launcher == git("show", BASE + ":" + LAUNCHER)
        native_old, native_new = (git("show", sha + ":" + NATIVE) for sha in (BASE, CANDIDATE))
        paths = git("diff", "--name-only", BASE, CANDIDATE).decode().splitlines()
        assert paths == [NATIVE]
        checks["runtimeSourceUnchanged"] = {"Launcher.csSha256": digest(launcher), "onlyChangedPath": NATIVE,
                                          "baselineNativeSha256": digest(native_old), "candidateNativeSha256": digest(native_new)}
        prior = args.prior_log.read_bytes()
        lines = prior.decode("utf-8", "replace").splitlines()
        relevant = [line for line in lines if "Unexpected closed helper outcome at case 0: helper-timeout" in line]
        assert len(relevant) == 1
        (out / "prior-hosted-failure.txt").write_text(relevant[0] + "\n", encoding="utf-8", newline="\n")
        checks["priorHostedFailure"] = {"fullLogSha256": digest(prior), "retainedExcerpt": relevant[0],
                                        "source": "https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/47243445676/job/144739841610"}
        (out / "checks.json").write_text(json.dumps(checks, indent=2) + "\n", encoding="utf-8", newline="\n")

        supervisor = scratch / "Supervisor.exe"
        result = execute([compiler, "/nologo", "/target:exe", "/platform:x64", "/reference:System.Web.Extensions.dll",
                          "/out:" + str(supervisor), out / "Supervisor.cs"], cwd=scratch, env=env)
        assert result.returncode == 0, result.stdout.decode() + result.stderr.decode()
        checks["supervisorSourceSha256"] = digest((out / "Supervisor.cs").read_bytes())
        builds = [("baseline-delayed-case0", native_old, True), ("candidate-delayed-case0", native_new, True),
                  ("candidate-unmodified-helper-checks", native_new, False)]
        for name, native, paired in builds:
            case = scratch / name
            case.mkdir()
            home = case / "isolated-environment"
            home.mkdir()
            case_env = environment(args.node, home)
            work = case / "work"
            work.mkdir()
            source = paired_copy(native) if paired else native
            (case / "NativeChecks.cs").write_bytes(source)
            (case / "Launcher.cs").write_bytes(launcher)
            if paired:
                patch = "".join(difflib.unified_diff(native.decode().splitlines(True), source.decode().splitlines(True),
                                                   fromfile=name + "/committed", tofile=name + "/diagnostic-copy"))
                (out / (name + ".patch")).write_text(patch, encoding="utf-8", newline="\n")
            executable = case / "NativeChecks.exe"
            build = execute([compiler, "/nologo", "/target:exe", "/platform:x64", "/main:NativeChecks",
                             "/reference:System.Windows.Forms.dll", "/reference:System.Web.Extensions.dll",
                             "/out:" + str(executable), case / "Launcher.cs", case / "NativeChecks.cs"], cwd=case, env=case_env)
            assert build.returncode == 0, build.stdout.decode() + build.stderr.decode()
            started = time.monotonic()
            result = execute([supervisor, executable, work, args.node], cwd=case, env=case_env, timeout=80)
            record = {"name": name, "pairedDiagnosticCopy": paired, "nativeSourceSha256": digest(source),
                      "executableSha256": digest(executable.read_bytes()), "supervisorExit": result.returncode,
                      "wallElapsedMs": round((time.monotonic() - started) * 1000)}
            raw = result.stdout.decode("utf-8", "replace")
            record["supervisorStderr"] = result.stderr.decode("utf-8", "replace")
            if result.returncode == 0:
                record.update(json.loads(raw.strip()))
                record["stdout"] = record["stdout"].replace(str(scratch), "<disposable-fixture>")
                record["stderr"] = record["stderr"].replace(str(scratch), "<disposable-fixture>")
            else:
                record["raw"] = raw.replace(str(scratch), "<disposable-fixture>")
            checks["executions"].append(record)
            (out / "checks.json").write_text(json.dumps(checks, indent=2) + "\n", encoding="utf-8", newline="\n")
            print(json.dumps(record), flush=True)
            assert result.returncode == 0, "Supervisor containment failed"
            assert record["exactHandleSettled"] and record["withinBound"] and record["outerActiveAfter"] == 1
            if paired:
                assert "qa-positive-control passed" in record["stdout"]
                found = re.search(r"^qa-case0 (.+)$", record["stdout"], re.M)
                assert found
                observed = json.loads(found.group(1))
                record["case0"] = observed
                expected = "helper-timeout" if name.startswith("baseline") else "helper-invalid"
                assert observed["code"] == expected
                assert record["childExit"] == (1 if name.startswith("baseline") else 0)
                assert ("1200 ms allowance" if name.startswith("baseline") else "3000 ms allowance") in observed["observation"]
            else:
                assert record["nativeSourceSha256"] == digest(native_new)
                assert record["childExit"] == 0 and "Native helper job, pipe and deadline checks passed." in record["stdout"]
        checks["checkoutStatusAfter"] = git("status", "--porcelain").decode()
        checks["checkoutHeadAfter"] = git("rev-parse", "HEAD").decode().strip()
        assert checks["checkoutStatusAfter"] == checks["checkoutStatusBefore"]
        assert checks["checkoutHeadAfter"] == checks["checkoutHeadBefore"]
    checks["runtime"]["sha256After"] = digest(args.node.read_bytes())
    assert checks["runtime"]["sha256After"] == node_before
    checks["result"] = "pass"
    (out / "checks.json").write_text(json.dumps(checks, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("QA794_NATIVE_PASS", flush=True)


if __name__ == "__main__":
    main()
