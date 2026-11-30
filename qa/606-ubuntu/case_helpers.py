import json
import re
from pathlib import Path

WITNESS = "import { appendFileSync } from 'node:fs';\nappendFileSync(process.env.GG_QA606_WITNESS, JSON.stringify({script:process.argv[2]})+'\\n');\n"

def repository_step(raw):
    # Deliberately narrow reader of the actual simple step, not a replacement general YAML parser.
    # Fail closed if this exact structure grows conditions, aliases, multiline commands or suppression.
    lines = raw.decode("utf-8-sig").splitlines()
    starts = [i for i, line in enumerate(lines) if line == "  repository-checks:"]
    if len(starts) != 1: raise ValueError("Cannot unambiguously select actual repository-checks job")
    start = starts[0]
    end = next((i for i in range(start + 1, len(lines)) if re.match(r"^  [^ #][^:]*:", lines[i])), len(lines))
    if any(re.match(r"^    (if|continue-on-error):", line) for line in lines[start:end]):
        raise ValueError("Job-level condition/suppression needs separate assessment")
    indices = [i for i in range(start, end) if lines[i].startswith("      - ")]
    matches = []
    for n, pos in enumerate(indices):
        stop = indices[n + 1] if n + 1 < len(indices) else end
        block = lines[pos:stop]
        relevant = [line for line in block if "check:decisions" in line]
        if not relevant: continue
        if any(re.match(r"^        (if|continue-on-error|shell|working-directory):", line) for line in block):
            raise ValueError("Relevant step has additional execution semantics requiring explicit assessment")
        run_lines = [line for line in block if line.startswith("        run: ")]
        if len(run_lines) != 1 or run_lines[0] != "        run: pnpm check:decisions":
            raise ValueError("Relevant actual run scalar differs from supported exact command")
        nonblank = [line for line in block if line.strip()]
        if len(nonblank) != 2 or not nonblank[0].startswith("      - name: "):
            raise ValueError("Relevant actual step structure expanded; do not reconstruct it silently")
        matches.append({"first_line": pos + 1, "last_line": stop, "name": nonblank[0].split(": ", 1)[1], "run": run_lines[0][13:], "source_block": "\n".join(block) + "\n"})
    if len(matches) != 1: raise ValueError("Missing or duplicate actual decision-index CI step")
    return matches[0]

def aggregate_fixture(relative, run, name):
    fixture = clone_fixture(relative, run, name)
    pkg = json.loads((fixture / "package.json").read_text(encoding="utf-8"))
    original = pkg["scripts"]["check"]
    segments = [segment.strip() for segment in original.split("&&")]
    script_names = []
    for segment in segments:
        match = re.fullmatch(r"pnpm ([\w:-]+)", segment)
        if not match: raise ValueError("Aggregate command expanded beyond the frozen simple chain")
        script_names.append(match[1])
    if script_names.count("check:decisions") != 1: raise ValueError("Aggregate omits or repeats the actual checker")
    for name in script_names:
        if name != "check:decisions": pkg["scripts"][name] = "node tooling/scripts/qa606-witness.mjs " + name
    (fixture / "package.json").write_text(json.dumps(pkg, indent=2) + "\n", encoding="utf-8")
    (fixture / "tooling/scripts/qa606-witness.mjs").write_text(WITNESS, encoding="utf-8")
    return fixture, script_names, original

def witness_names(fixture):
    path = fixture / "witness.jsonl"
    return [json.loads(line)["script"] for line in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []
