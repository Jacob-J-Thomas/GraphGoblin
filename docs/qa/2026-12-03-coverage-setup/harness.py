#!/usr/bin/env python3
"""Offline #794 QA: execute the committed Coverage step with deterministic stubs.

Uses Python's standard library, an already-installed supported Node 22, and Bash.
Reads the selected checkout through Git only. No pnpm, browser, package install,
network request, owner store, or provider credential is used by the fixture.
"""

import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


WORKFLOW = ".github/workflows/ci.yml"
HELPER = "tooling/perf/common.mjs"
MEASUREMENT = "tooling/perf/browser.mjs"
DOC = "docs/10-testing-and-quality.md"
SUCCESS = "Coverage Chromium headless startup and shutdown passed."
NEW_STEP = "Install and verify Chromium for tooling browser measurements"
OLD_STEP = "Install Chromium for tooling browser measurements"

PACKAGE = r"""import { appendFileSync, existsSync } from 'node:fs';
const event = (value) => appendFileSync(process.env.QA_TRACE, JSON.stringify(value) + '\n');
event({ event: 'web-package', environmentKeys: Object.keys(process.env).sort() });
if (!existsSync(process.env.QA_INSTALLED)) throw new Error('QA_INSTALL_NOT_COMPLETED');
export const chromium = {
  async launch(options) {
    event({ event: 'launch', options });
    if (process.env.QA_MODE === 'missing-executable') throw new Error('QA_MISSING_EXECUTABLE');
    if (process.env.QA_MODE === 'missing-library') throw new Error('QA_MISSING_SHARED_LIBRARY');
    return {
      async close() {
        event({ event: 'close-start' });
        if (process.env.QA_MODE === 'close-failure') throw new Error('QA_CLOSE_FAILED');
        await Promise.resolve();
        event({ event: 'close-complete' });
      },
    };
  },
};
"""

PNPM = r"""#!/usr/bin/bash
printf '%s\n' '{"event":"install"}' >> "$QA_TRACE"
if [ "$*" != '--filter @graphgoblin/web exec playwright install chromium' ]; then
  printf '%s\n' 'QA_UNEXPECTED_INSTALL_ARGUMENTS' >&2
  exit 89
fi
if [ "$QA_MODE" = install-failure ]; then
  printf '%s\n' 'QA_INSTALL_FAILED' >&2
  exit 47
fi
printf '%s\n' installed > "$QA_INSTALLED"
"""


def digest(value):
    return hashlib.sha256(value).hexdigest()


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value, encoding="utf-8", newline="\n")


def limited_env(node, bash, home):
    # Construct a new allowlist; never copy ambient credentials or provider settings.
    env = {}
    for name in ("SystemRoot", "WINDIR"):
        if name in os.environ:
            env[name] = os.environ[name]
    bash_tools = bash.parent.parent / "usr" / "bin" if os.name == "nt" else bash.parent
    env.update({
        "PATH": os.pathsep.join([str(node.parent), str(bash_tools)]),
        "HOME": home.as_posix(),
        "USERPROFILE": home.as_posix(),
        "TMP": home.as_posix(),
        "TEMP": home.as_posix(),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
    })
    return env


def run(args, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=30, **kwargs)


def step_block(workflow, name):
    pattern = r"^      - name: " + re.escape(name) + r"\n.*?(?=^      - |^  [a-z][a-z0-9-]*:|\Z)"
    matches = list(re.finditer(pattern, workflow, re.M | re.S))
    if len(matches) != 1:
        raise AssertionError("Expected exactly one selected workflow step")
    return matches[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("repo", "git", "node", "bash", "out"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--source", required=True)
    parser.add_argument("--base", required=True)
    args = parser.parse_args()
    assert re.fullmatch(r"[0-9a-f]{40}", args.source)
    assert re.fullmatch(r"[0-9a-f]{40}", args.base)
    args.out.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="gg794-qa-") as temporary:
        scratch = Path(temporary)
        git_env = limited_env(args.node, args.bash, scratch)
        git_env.update({"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                        "GIT_OPTIONAL_LOCKS": "0"})

        def git(*commands):
            result = subprocess.run([str(args.git), "-C", str(args.repo), *commands],
                                    capture_output=True, timeout=30, env=git_env)
            if result.returncode:
                raise AssertionError("Read-only source Git command failed")
            return result.stdout

        sources = {name: git("show", args.source + ":" + name)
                   for name in (WORKFLOW, HELPER, MEASUREMENT, DOC)}
        base_workflow = git("show", args.base + ":" + WORKFLOW).decode().replace("\r\n", "\n")
        workflow = sources[WORKFLOW].decode().replace("\r\n", "\n")
        changed = git("diff", "--name-only", args.base, args.source).decode().splitlines()
        new_match = step_block(workflow, NEW_STEP)
        old_match = step_block(base_workflow, OLD_STEP)
        block = new_match.group()
        script_lines = block.split("        run: |\n", 1)[1].rstrip("\n").splitlines()
        assert all(line.startswith("          ") for line in script_lines)
        script = "\n".join(line[10:] for line in script_lines) + "\n"
        write(args.out / "source-step.sh", script)

        static = []

        def check(name, condition, detail):
            static.append({"name": name, "passed": bool(condition), "detail": detail})

        check("bounded product diff", sorted(changed) == sorted([WORKFLOW, DOC]), changed)
        reconstructed = workflow[:new_match.start()] + old_match.group() + workflow[new_match.end():]
        check("all other workflow bytes unchanged", reconstructed == base_workflow,
              "Replacing only the Chromium step restores the entire baseline workflow.")
        check("measurement helper unchanged", sources[HELPER] == git("show", args.base + ":" + HELPER),
              "The exact production dependency helper is copied into each isolated fixture.")
        check("measurement implementation unchanged", sources[MEASUREMENT] == git("show", args.base + ":" + MEASUREMENT),
              "Mandatory measurement implementation and workload are unchanged.")
        check("identical measurement dependency lookup",
              "dependency('@playwright/test', 'web')" in script and
              "dependency('@playwright/test', 'web')" in sources[MEASUREMENT].decode(),
              "Both resolve @playwright/test relative to apps/web/package.json.")
        check("unconditional failure propagation", not re.search(r"\bif:|continue-on-error|catch|\|\||\btry\b|channel|executablePath", block),
              "No skip, catch, alternate channel/executable, or ignored error exists in the new step.")
        check("runner and budget preserved", all(token in workflow for token in (
              "  coverage:\n    name: Coverage\n    runs-on: ubuntu-latest\n    timeout-minutes: 30",
              "        timeout-minutes: 25\n", "pnpm exec turbo run test:coverage --concurrency=1 --log-order=stream --log-prefix=task")),
              "Coverage remains 30 minutes with the unchanged mandatory serial coverage command capped at 25 minutes.")
        check("browser selection matches Linux measurements",
              "headless: true" in script and "GG_E2E_BROWSER_CHANNEL" not in workflow[workflow.index("  coverage:"):workflow.index("  gates:")]
              and "process.platform === 'win32' ? 'msedge' : undefined" in sources[MEASUREMENT].decode(),
              "Coverage on Linux uses default Chromium without the separate Browser job's Edge channel.")

        version_env = limited_env(args.node, args.bash, scratch)
        node_version = run([str(args.node), "--version"], env=version_env).stdout.strip()
        bash_version = run([str(args.bash), "--version"], env=version_env).stdout.splitlines()[0]
        version_match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", node_version)
        assert version_match, "Cannot determine Node version"
        version_tuple = tuple(map(int, version_match.groups()))
        assert version_tuple[0] == 22 and version_tuple >= (22, 22, 2), "Supported Node 22 required"
        cases = []
        modes = ["success", "install-failure", "missing-dependency", "missing-executable", "missing-library", "close-failure"]
        for mode in modes:
            fixture = scratch / mode
            fixture.mkdir()
            for directory in ("home", "bin", "apps/web", "tooling/perf"):
                (fixture / directory).mkdir(parents=True, exist_ok=True)
            write(fixture / "apps/web/package.json", '{"type":"module"}\n')
            (fixture / HELPER).write_bytes(sources[HELPER])
            write(fixture / "step.sh", script)
            write(fixture / "bin/pnpm", PNPM)
            (fixture / "bin/pnpm").chmod(0o755)

            def package(directory, content):
                target = fixture / directory / "node_modules/@playwright/test"
                write(target / "package.json", '{"name":"@playwright/test","type":"module","exports":"./index.mjs"}\n')
                write(target / "index.mjs", content)

            if mode != "missing-dependency":
                package("apps/web", PACKAGE)
                # Wrong parent lookup must fail even though a root package exists.
                package("", "throw new Error('QA_WRONG_ROOT_DEPENDENCY');\n")
                package("apps/api", "throw new Error('QA_WRONG_API_DEPENDENCY');\n")
            trace = fixture / "trace.jsonl"
            env = limited_env(args.node, args.bash, fixture / "home")
            env["PATH"] = str(fixture / "bin") + os.pathsep + env["PATH"]
            env.update({"QA_MODE": mode, "QA_TRACE": trace.as_posix(),
                        "QA_INSTALLED": (fixture / "installed").as_posix()})
            result = run([str(args.bash), "--noprofile", "--norc", "-e", (fixture / "step.sh").as_posix()],
                         cwd=fixture, env=env)
            events = [json.loads(line) for line in trace.read_text().splitlines()] if trace.exists() else []
            names = [value["event"] for value in events]
            expected_events = {
                "success": ["install", "web-package", "launch", "close-start", "close-complete"],
                "install-failure": ["install"],
                "missing-dependency": ["install"],
                "missing-executable": ["install", "web-package", "launch"],
                "missing-library": ["install", "web-package", "launch"],
                "close-failure": ["install", "web-package", "launch", "close-start"],
            }[mode]
            expected_marker = {
                "success": SUCCESS,
                "install-failure": "QA_INSTALL_FAILED",
                "missing-dependency": "ERR_MODULE_NOT_FOUND",
                "missing-executable": "QA_MISSING_EXECUTABLE",
                "missing-library": "QA_MISSING_SHARED_LIBRARY",
                "close-failure": "QA_CLOSE_FAILED",
            }[mode]
            expected_code = 0 if mode == "success" else 47 if mode == "install-failure" else 1
            no_credentials = all(not re.search(r"TOKEN|API_KEY|SECRET|CREDENTIAL|ANTHROPIC|OPENAI|AZURE|GITHUB|CODEX|CLAUDE", name, re.I)
                                 for event in events for name in event.get("environmentKeys", []))
            options_ok = all(event.get("options") == {"headless": True} for event in events if event["event"] == "launch")
            passed = (result.returncode == expected_code and names == expected_events
                      and expected_marker in result.stdout + result.stderr
                      and (SUCCESS in result.stdout) == (mode == "success")
                      and no_credentials and options_ok)

            def redact(value):
                # Preserve diagnostic content while removing fixture/system paths.
                for candidate in (fixture.as_uri(), fixture.as_posix(), str(fixture), str(fixture).replace("\\", "\\\\")):
                    value = value.replace(candidate, "<fixture>")
                return value

            cases.append({"name": mode, "passed": passed, "exit_code": result.returncode,
                          "expected_exit_code": expected_code, "events": events,
                          "expected_events": expected_events, "credential_environment_absent": no_credentials,
                          "launch_options_correct": options_ok, "stdout": redact(result.stdout),
                          "stderr": redact(result.stderr)})

        checks = {
            "issue": "https://github.com/Jacob-J-Thomas/GraphGoblin/issues/794",
            "source_sha": args.source, "base_sha": args.base,
            "generated_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "evidence_tier": "Real installed Bash and Node executing extracted committed step; deterministic pnpm and Playwright package stubs",
            "toolchain": {"node": node_version, "bash": bash_version, "host": "Windows", "bash_invocation": "bash --noprofile --norc -e step.sh"},
            "environment": {"construction": "New allowlist; ambient environment is not copied", "keys": sorted(env),
                            "provider_credentials_used": False, "network_used": False,
                            "live_browser_used": False, "package_installs_performed": False},
            "source_sha256": {name: digest(value) for name, value in sources.items()},
            "harness_sha256": digest(Path(__file__).read_bytes()),
            "extracted_step_sha256": digest(script.encode()),
            "static_checks": static, "cases": cases,
            "local_result": "pass" if all(x["passed"] for x in static + cases) else "fail",
            "hosted_linux_result": "pending",
            "hosted_linux_required": ["Real Chromium headless startup and completed shutdown on current head",
                                       "All mandatory Coverage tooling browser measurements and package thresholds",
                                       "Coverage 30-minute job / 25-minute test-step budgets and normal artifact retention"],
            "limitations": ["Browser APIs and pnpm are deterministic stubs; this is not installed-browser or hosted-image qualification.",
                            "Shared-library availability, real browser executable, real downloads and hosted timings require current hosted Linux CI.",
                            "A missing executable/library is represented by a launch rejection, not an actual missing platform library."]}
        write(args.out / "checks.json", json.dumps(checks, indent=2) + "\n")
        rows = "\n".join("| " + case["name"] + " | " + str(case["exit_code"]) + " | " + ("Pass" if case["passed"] else "FAIL") + " |" for case in cases)
        report = f"""# Independent QA for #794

Local result: **{checks['local_result'].upper()}**. Hosted Linux qualification remains **pending**.

Source: `{args.source}`. Baseline: `{args.base}`. Scope: the committed Coverage Chromium step and its testing documentation, checked against the live issue requirements.

## Executed behavior

The exact committed Bash step ran under installed Node {node_version} and {bash_version} with an isolated temporary fixture and a newly constructed environment. The unmodified production `tooling/perf/common.mjs` resolved the web Playwright package. Deliberately conflicting root and API packages make an incorrect lookup fail. No provider credentials, live browser, network, real package installation, owner store, or product-checkout mutation was used.

| Case | Actual exit | Result |
| --- | --- | --- |
{rows}

Success records installation, web-package loading, `launch({{ headless: true }})`, and completed close before the success message. Every failure omits the success message; failed installation prevents Node execution, failed launch prevents close, and rejected close fails the step. Exact traces, sanitized diagnostics, source hashes and environment key names are retained in [checks.json](checks.json).

## Preserved contracts

Replacing only the new Chromium step with its baseline version restores the complete original workflow byte for byte after newline normalization. Thus all other jobs, the 30-minute Coverage budget, 25-minute coverage cap, mandatory serial test command, coverage upload and Gates behavior remain unchanged. The browser measurement implementation and dependency helper also match baseline bytes. The new step has no skip condition, error suppression, alternate browser/channel, or fallback executable.

## Required hosted proof

These are deterministic package and executable stubs, not real browser qualification. Current-head hosted Linux CI must still prove the locked Chromium download, real headless startup and shutdown, available shared libraries, mandatory tooling browser measurements, coverage thresholds, job timing and artifact retention. A modeled launch rejection establishes error propagation only.

## Reproduction

Run the standard-library [harness.py](harness.py) with `--repo`, `--git`, `--node`, `--bash`, `--out`, `--source` and `--base`. Supply an existing supported Node 22 and Bash; all dependency behavior is supplied inside temporary fixtures. [source-step.sh](source-step.sh) preserves the extracted committed commands. No source edits, staging, commits, publication, or installation are performed by this QA harness.
"""
        write(args.out / "report.md", report)
        print(json.dumps({"local_result": checks["local_result"], "static_checks": len(static),
                          "executed_cases": len(cases), "source_sha": args.source}))
        if checks["local_result"] != "pass":
            raise SystemExit(1)


if __name__ == "__main__":
    main()
