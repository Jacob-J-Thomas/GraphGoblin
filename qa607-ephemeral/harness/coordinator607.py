"""Sealed QA607 hosted route: five fixed phases, existing owned Job backend.

Preparation only. This adapter is carried by the disposable hosted payload, never
installed as a GraphGoblin runtime or general process-supervision service.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import time
from owned607 import run_owned, save, token

HEAD = '4a4138722baf9200833f8174c42f4452f7adb7b5'
TARGET = '4bc0e7aa8f042d3e2642653ab47328414e76f076'
CONTEXT_NAMES = {'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs', 'pnpmfile.cjs', '.nvmrc', 'npm-shrinkwrap.json', 'package-lock.json', 'yarn.lock', 'turbo.json'}
sha = lambda value: hashlib.sha256(value).hexdigest()
RUN = {}


def git(repo, *args):
    # Even local metadata uses the existing owned Job route and ordinary files.
    RUN['serial'] += 1
    destination = RUN['evidence'] / 'metadata' / ('%04d' % RUN['serial'])
    destination.parent.mkdir(exist_ok=True)
    request = {'purpose': 'qa607-fixed-phase', 'destination': str(destination), 'executable': str(RUN['git']), 'arguments': ['--no-pager', '-C', str(repo), *args], 'cwd': str(repo), 'repo': str(repo), 'evidence': str(RUN['evidence']), 'node': str(RUN['node']), 'budget_ms': 30_000, 'cancel_file': str(destination) + '.cancel'}
    row = run_owned(request, coordinator=True)
    if not row['normal_completion'] or row['code'] != 0:
        raise RuntimeError('Read-only Git metadata failed or lacked closure: ' + repr(args))
    if Path(row['stdout']).stat().st_size > 8 * 1024 * 1024:
        raise RuntimeError('Metadata output exceeded bounded reader')
    return Path(row['stdout']).read_bytes()


def verify_context(repo, binding):
    if git(repo, 'rev-parse', 'HEAD').decode().strip() != HEAD:
        raise RuntimeError('Candidate HEAD differs')
    if git(repo, 'status', '--porcelain=v1', '--untracked-files=no'):
        raise RuntimeError('Committed checkout context changed')
    patterns = [pattern for name in sorted(CONTEXT_NAMES) for pattern in (name, '**/' + name)] + ['.pnpm*', '**/.pnpm*']
    paths = git(repo, 'ls-files', '-z', '--', *patterns).decode().split('\0')
    selected = sorted(x for x in paths if x and (Path(x).name in CONTEXT_NAMES or Path(x).name.startswith('.pnpm')))
    expected = binding['committed_dependency_context']
    if selected != sorted(x['path'] for x in expected):
        raise RuntimeError('Complete committed dependency-context inventory differs')
    observed = []
    for row in expected:
        raw = (repo / row['path']).read_bytes()
        committed = git(repo, 'show', HEAD + ':' + row['path'])
        if raw != committed or sha(raw) != row['sha256']:
            raise RuntimeError('Committed lock/context bytes changed: ' + row['path'])
        observed.append({'path': row['path'], 'bytes': len(raw), 'sha256': sha(raw), 'matches_committed': True})
    return {'complete_tracked_context_clean': True, 'dependency_inventory_count': len(observed), 'files': observed}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--payload', type=Path, required=True)
    parser.add_argument('--evidence', type=Path, required=True)
    args = parser.parse_args()
    repo, payload, evidence = (x.resolve(strict=True) for x in (args.repo, args.payload, args.evidence))
    if os.name != 'nt': raise RuntimeError('Hosted Windows route only')
    binding = json.loads((payload / 'source-binding.json').read_text(encoding='utf-8'))
    if binding['head'] != HEAD or binding['target'] != TARGET:
        raise RuntimeError('Payload source binding differs')
    # Workflow verifies the complete payload manifest before this file executes.
    # Repeat it here to bind later phases to those same exact ordinary-file bytes.
    manifest = json.loads((payload / 'PAYLOAD-SHA256-MANIFEST.json').read_text(encoding='utf-8'))
    for row in manifest['files']:
        path = (payload / row['path']).resolve(strict=True)
        if payload not in path.parents or path.is_symlink() or path.stat().st_size != row['bytes'] or sha(path.read_bytes()) != row['sha256']:
            raise RuntimeError('Prepared payload byte binding failed')
    clean = {k: v for k, v in os.environ.items() if not re.search(r'^(GG_|JEV_API_KEY$)|TOKEN|SECRET|API_KEY|PASSWORD', k, re.I)}
    os.environ.clear(); os.environ.update(clean)
    os.environ['QA607_PYTHON'] = sys.executable
    os.environ.pop('PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN', None)
    node = Path(shutil.which('node')).resolve(strict=True)
    pnpm = Path(shutil.which('pnpm.cmd')).resolve(strict=True)
    RUN.update(repo=repo, evidence=evidence, node=node, git=Path(shutil.which('git')).resolve(strict=True), serial=0)
    git(repo, 'merge-base', '--is-ancestor', TARGET, HEAD)
    system_cmd = Path(os.environ['SystemRoot']) / 'System32/cmd.exe'
    phases = [
        ('01-capability', [str(node), str(payload / 'harness/independent607.mjs'), '--repo', str(repo), '--out', str(evidence / 'capability'), '--baseline-installer', str(payload / 'baseline-installer.ps1'), '--capability-only'], 90_000),
        ('02-frozen-install', [str(pnpm), 'install', '--frozen-lockfile'], 600_000),
        ('03-build', [str(pnpm), 'build'], 600_000),
        ('04-independent', [str(node), str(payload / 'harness/independent607.mjs'), '--repo', str(repo), '--out', str(evidence / 'independent'), '--baseline-installer', str(payload / 'baseline-installer.ps1'), '--full'], 900_000),
        ('05-suite-sensitivity', [str(node), str(payload / 'harness/suite-sensitivity607.mjs'), '--repo', str(repo), '--out', str(evidence / 'suite-sensitivity')], 1_800_000),
    ]
    results = []
    started = time.monotonic()
    aggregate_ms = 2_400_000
    save(evidence / 'coordinator-admission.json', {'head': HEAD, 'target': TARGET, 'aggregate_ms': aggregate_ms, 'python': sys.version, 'python_executable': sys.executable, 'node': str(node), 'pnpm': str(pnpm), 'formal_scans': '0/3', 'normal_child_closure_requires': 'retained root signaled, observed Job active=0, exact owned handles/jobs closed; no forced cleanup'})
    try:
        for name, command, maximum in phases:
            before = verify_context(repo, binding)
            save(evidence / (name + '.context-before.json'), before)
            remaining = aggregate_ms - int((time.monotonic() - started) * 1000)
            if remaining <= 15_000: raise TimeoutError('Finite aggregate route budget exhausted')
            budget = min(maximum, remaining - 10_000)
            script = evidence / (name + '.cmd')
            script.write_text('@echo off\r\ncall ' + ' '.join(token(x) for x in command) + '\r\nexit /b %errorlevel%\r\n', encoding='utf-8', newline='')
            request = {'purpose': 'qa607-fixed-phase', 'destination': str(evidence / name), 'executable': str(system_cmd), 'arguments': ['/d', '/v:off', '/c', str(script)], 'cwd': str(repo), 'repo': str(repo), 'evidence': str(evidence), 'node': str(node), 'budget_ms': budget, 'cancel_file': str(evidence / (name + '.cancel'))}
            row = run_owned(request, coordinator=True)
            row['name'] = name
            row['PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN'] = os.environ.get('PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN')
            try: row['context_after'] = verify_context(repo, binding)
            except BaseException as error: row['context_error'] = repr(error)
            row['pass'] = row['normal_completion'] and row['code'] == 0 and 'context_error' not in row
            results.append(row)
            save(evidence / 'coordinator-summary.json', {'state': 'RUNNING' if row['pass'] else 'STOPPED_FIRST_FAILURE', 'head': HEAD, 'target': TARGET, 'phases': results, 'formal_scans': '0/3'})
            if not row['pass']: raise RuntimeError('Stopped at first failed/incomplete phase: ' + name)
            if name == '02-frozen-install':
                # Explicit frozen setup succeeded and complete committed context
                # was reverified. Disable implicit verification only after that.
                os.environ['PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN'] = 'false'
        save(evidence / 'coordinator-summary.json', {'state': 'COMPLETE_PENDING_RAW_QA_ADJUDICATION', 'head': HEAD, 'target': TARGET, 'phases': results, 'final_context': verify_context(repo, binding), 'elapsed_ms': round((time.monotonic() - started) * 1000), 'formal_scans': '0/3'})
    except BaseException as error:
        save(evidence / 'coordinator-failure.json', {'error': repr(error), 'head': HEAD, 'target': TARGET, 'elapsed_ms': round((time.monotonic() - started) * 1000), 'phases': results, 'job_timeout_is_not_closure_proof': True})
        return 1
    return 0


if __name__ == '__main__': raise SystemExit(main())
