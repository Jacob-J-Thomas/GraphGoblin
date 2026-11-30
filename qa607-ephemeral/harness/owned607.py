"""QA607-only command adapter around the unchanged existing WindowsBackend.

Prepared only. No PID attachment, process scan, general service or broad kill.
Every command is created suspended, assigned to this adapter's private Job, then
resumed; ordinary files receive output as it is written by the child.
"""
from pathlib import Path
from types import SimpleNamespace
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent / 'backend'))
from win32_backend import WindowsBackend


def save(path, value):
    Path(path).write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')


def below(path, parent):
    path = Path(path).resolve()
    parent = Path(parent).resolve()
    return path == parent or parent in path.parents


def token(value):
    # These are frozen QA arguments, not an arbitrary shell interface. Encoded
    # PowerShell scripts avoid command metacharacter interpolation. Reject the
    # expansion/quote forms that cmd would interpret even inside double quotes.
    value = str(value)
    if any(x in value for x in ('\0', '\r', '\n', '"', '%', '!')):
        raise ValueError('Unsupported command token; do not relax quoting for a venue.')
    trailing = len(value) - len(value.rstrip('\\'))
    return '"' + value[:-trailing] + '\\' * (2 * trailing) + '"' if trailing else '"' + value + '"'


def run_owned(request, *, coordinator=False):
    if os.name != 'nt' or request.get('purpose') not in ('qa607-child', 'qa607-fixed-phase'):
        raise ValueError('Only the admitted Windows QA607 adapter route is supported.')
    if request['purpose'] == 'qa607-fixed-phase' and not coordinator:
        raise ValueError('Fixed phases belong to the sealed coordinator.')
    destination = Path(request['destination']).resolve()
    cwd = Path(request['cwd']).resolve(strict=True)
    repo = Path(request['repo']).resolve(strict=True)
    evidence = Path(request['evidence']).resolve(strict=True)
    if not below(destination, evidence) or not (below(cwd, repo) or below(cwd, evidence)):
        raise ValueError('Command paths escaped the two owned QA roots.')
    destination.mkdir(parents=False, exist_ok=False)
    budget = int(request['budget_ms'])
    if not 1000 <= budget <= (1_800_000 if coordinator else 180_000):
        raise ValueError('Command budget outside this route.')
    executable = shutil.which(request['executable']) or request['executable']
    executable = Path(executable).resolve(strict=True)
    system = Path(os.environ['SystemRoot']).resolve()
    permitted = {
        (system / 'System32/WindowsPowerShell/v1.0/powershell.exe').resolve(),
        (system / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe').resolve(),
        Path(request['node']).resolve(strict=True),
        Path(shutil.which('git')).resolve(strict=True),
    }
    if coordinator:
        permitted.add((system / 'System32/cmd.exe').resolve())
    if executable not in permitted and not (executable.name == 'fixture.exe' and below(executable, evidence)):
        raise ValueError('Executable outside the fixed QA607 tool/fixture set.')
    arguments = request['arguments']
    if not isinstance(arguments, list) or not all(isinstance(x, str) for x in arguments):
        raise ValueError('Arguments must be sealed strings.')
    command = ' '.join(token(x) for x in [str(executable), *arguments])
    stdout, stderr = destination / 'stdout.txt', destination / 'stderr.txt'
    stdout.touch(exist_ok=False); stderr.touch(exist_ok=False)
    script = destination / 'command.cmd'
    # /d /v:off disables AutoRun and delayed expansion. Only the private cmd
    # wrapper redirects handles; neither Python nor Node waits for a pipe EOF.
    script.write_text('@echo off\r\n' + command + ' 1>' + token(stdout) + ' 2>' + token(stderr) + '\r\nexit /b %errorlevel%\r\n', encoding='utf-8', newline='')
    backend = WindowsBackend()
    job = process = None
    assigned = resumed = False
    row = {'purpose': request['purpose'], 'budget_ms': budget, 'code': None, 'errors': [], 'timed_out': False, 'cancelled': False, 'overflow': False, 'forced_cleanup': False, 'stdout': str(stdout), 'stderr': str(stderr)}
    start = time.monotonic()
    try:
        job = backend.create_kill_on_close_job()
        assert backend.kill_on_close_verified(job)
        process = backend.create_suspended(SimpleNamespace(executable=str(system / 'System32/cmd.exe'), args=['/d', '/v:off', '/c', str(script)], cwd=str(cwd), kind='node-qa607-owned'))
        row['identity'] = vars(backend.identity(process))
        backend.assign(job, process); assigned = True
        assert backend.contains(job, process)
        backend.resume(process); resumed = True
        save(destination / 'started.json', row)
        while not backend.exited(process):
            if time.monotonic() - start >= budget / 1000:
                row['timed_out'] = True
                raise TimeoutError('Owned QA607 command deadline reached')
            if Path(request['cancel_file']).exists():
                row['cancelled'] = True
                raise RuntimeError('Coordinator requested cancellation')
            if stdout.stat().st_size + stderr.stat().st_size > 8 * 1024 * 1024:
                row['overflow'] = True
                raise RuntimeError('QA607 output exceeded its finite evidence allowance')
            time.sleep(0.05)
        row['code'] = backend.exit_code(process)
        natural = time.monotonic() + 2.0
        while backend.accounting(job)['active'] and time.monotonic() < natural:
            time.sleep(0.05)
        row['accounting_before_cleanup'] = backend.accounting(job)
        if row['accounting_before_cleanup']['active']:
            raise RuntimeError('Root exited with active owned descendants')
    except BaseException as error:
        row['errors'].append(repr(error))
    finally:
        # Cleanup has its own finite 5-second observation window. Job timeout or
        # kill-on-close alone is not accepted as an observed zero-member proof.
        try:
            if job is not None and backend.accounting(job)['active']:
                backend.terminate_job(job); row['forced_cleanup'] = True
            if process is not None and not assigned:
                assert not resumed
                backend.terminate_created_suspended(process)
            cleanup_end = time.monotonic() + 5.0
            if process is not None:
                row['root_signaled'] = backend.wait_created_exit(process, max(0, int((cleanup_end - time.monotonic()) * 1000)))
            if job is not None:
                while backend.accounting(job)['active'] and time.monotonic() < cleanup_end:
                    time.sleep(0.05)
                row['final_job_accounting'] = backend.accounting(job)
                if row['final_job_accounting']['active']:
                    raise RuntimeError('Owned descendant closure unconfirmed')
        except BaseException as error:
            row['errors'].append('cleanup: ' + repr(error))
        # Close each exact retained resource even after an observation failure.
        if process is not None:
            try: backend.close_created(process)
            except BaseException as error: row['errors'].append('close-created: ' + repr(error))
        if job is not None:
            try: backend.close_job(job)
            except BaseException as error: row['errors'].append('close-job: ' + repr(error))
        row.update(elapsed_ms=round((time.monotonic() - start) * 1000), remaining_owned_jobs=len(backend.jobs), remaining_owned_handles=len(backend.created))
        row['closure_observed'] = row.get('root_signaled') is True and row.get('final_job_accounting', {}).get('active') == 0 and not backend.jobs and not backend.created
        row['normal_completion'] = row['closure_observed'] and not row['errors'] and not row['timed_out'] and not row['cancelled'] and not row['forced_cleanup']
        row['streams'] = {}
        for stream in (stdout, stderr):
            digest = hashlib.sha256()
            with stream.open('rb') as data:
                for block in iter(lambda: data.read(64 * 1024), b''): digest.update(block)
            row['streams'][stream.name] = {'bytes': stream.stat().st_size, 'sha256': digest.hexdigest()}
        save(destination / 'result.json', row)
    return row


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', type=Path, required=True)
    args = parser.parse_args()
    request = json.loads(args.request.read_text(encoding='utf-8'))
    # No keys or provider state are requested, logged or added by this adapter.
    result = run_owned(request)
    raise SystemExit(0 if result['normal_completion'] else 1)
