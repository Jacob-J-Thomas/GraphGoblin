"""External Windows *test facility*, not a GraphGoblin runtime or PID killer.

Only newly created suspended children are owned. Cleanup uses kernel handles
from that creation and a private Job Object, never a caller-provided PID.
"""
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parent
SCRATCH = ROOT/'scratch'
NODE = Path(r'C:\Users\98jak\.claude\codex-runs\GraphGoblin\runtime\node-v22.23.4-win-x64\node.exe')
MAX_DEADLINE_MS = 900000
KNOWN_BROWSERS = tuple(Path(path) for path in [
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
])

@dataclass(frozen=True)
class Plan:
    kind: str
    executable: str
    args: tuple
    cwd: str
    deadline_ms: int
    nonce: str
    profile: str = ''
    fixture_url: str = ''

@dataclass(frozen=True)
class Identity:
    pid: int
    creation_filetime: int

class EnforcementError(RuntimeError):
    pass

class CleanupUnconfirmed(EnforcementError):
    """A backend still owns an unclosed resource even if acquisition raised."""
    pass

def node_plan(mode, deadline_ms):
    if mode not in ('exit', 'wait', 'descendant'):
        raise ValueError('Only the harmless bundled Node exit/wait/descendant fixture is allowed.')
    nonce = uuid.uuid4().hex
    cwd = SCRATCH/nonce
    args = (str(ROOT/'child-fixture.mjs'), mode, str(cwd/'child-pids.json'))
    return Plan('node-'+mode, str(NODE), args, str(cwd), deadline_ms, nonce)

def browser_plan(executable, fixture_url, deadline_ms):
    """Prepare only. No profile, process, server, permission or browser is opened."""
    executable = Path(executable).resolve(strict=True)
    if executable not in KNOWN_BROWSERS or not executable.is_file():
        raise ValueError('An explicit installed Chrome/Edge executable is required.')
    url = urlsplit(fixture_url)
    if url.scheme != 'http' or url.hostname != '127.0.0.1' or url.username or url.password or url.port in (None, 4747, 4748) or url.path != '/' or url.query or url.fragment:
        raise ValueError('Only an explicit disposable 127.0.0.1 fixture root, excluding owner ports, is allowed.')
    nonce = uuid.uuid4().hex
    cwd = SCRATCH/nonce
    profile = cwd/'fresh-profile'
    args = (f'--user-data-dir={profile}', '--no-first-run', '--no-default-browser-check', '--new-window', fixture_url)
    return Plan('browser', str(executable), args, str(cwd), deadline_ms, nonce, str(profile), fixture_url)

def validate_plan(plan, allow_browser):
    if type(plan) is not Plan or type(plan.args) is not tuple:
        raise ValueError('A frozen prepared plan with immutable argument strings is required.')
    if type(plan.deadline_ms) is not int or not 50 <= plan.deadline_ms <= MAX_DEADLINE_MS:
        raise ValueError('Total launched-process budget must be 50–900000 ms.')
    if len(plan.nonce) != 32 or any(c not in '0123456789abcdef' for c in plan.nonce):
        raise ValueError('Invalid private run identity.')
    expected_cwd = SCRATCH/plan.nonce
    if SCRATCH.resolve() != ROOT.resolve()/'scratch':
        raise ValueError('Scratch aliases outside its exact private root are refused.')
    if Path(plan.cwd) != expected_cwd or expected_cwd.exists():
        raise ValueError('Only a new private scratch run is allowed; profile/workdir reuse is refused.')
    if not all(type(x) is str and '\x00' not in x for x in (plan.executable, *plan.args)):
        raise ValueError('Arguments must be immutable strings without NUL.')
    if plan.kind in ('node-exit','node-wait','node-descendant'):
        mode = plan.kind.removeprefix('node-')
        expected = (str(ROOT/'child-fixture.mjs'), mode, str(expected_cwd/'child-pids.json'))
        if plan.executable != str(NODE) or plan.args != expected or plan.profile or plan.fixture_url:
            raise ValueError('Node validation may run only the bundled harmless child.')
    elif plan.kind == 'browser':
        if not allow_browser:
            raise ValueError('Browser execution is held; this preparation exposes no browser CLI.')
        rebuilt = browser_plan(plan.executable, plan.fixture_url, plan.deadline_ms)
        expected_profile = str(expected_cwd/'fresh-profile')
        expected_args = (f'--user-data-dir={expected_profile}', '--no-first-run', '--no-default-browser-check', '--new-window', plan.fixture_url)
        if plan.profile != expected_profile or plan.args != expected_args or rebuilt.executable != plan.executable:
            raise ValueError('Only the exact fresh-profile browser plan is allowed.')
    elif plan.kind in ('chrome-blank-complete', 'chrome-blank-hold'):
        if not allow_browser:
            raise ValueError('Chrome blank execution is held for separate QA, delta review and root admission.')
        from chrome_containment import validate_closed_plan
        validate_closed_plan(plan)
    else:
        raise ValueError('Unknown test facility purpose.')

def supervise(plan, backend, *, allow_browser=False, now=None, sleep=None, should_stop=None):
    """Bound one explicit owned launch; browser permission is a separate gate.

    allow_browser is only an explicit library admission switch, not proof of
    review/QA/owner consent. No browser-launch CLI is supplied or exercised.
    """
    validate_plan(plan, allow_browser)
    now = now or (lambda: time.monotonic()*1000)
    sleep = sleep or time.sleep
    should_stop = should_stop or (lambda: False)
    started = now()
    result = {'kind':plan.kind,'run_nonce':plan.nonce,'deadline_ms':plan.deadline_ms,'execution_started':False,'resumed':False,'identity':None,'outcome':'refused','cleanup_confirmed':False,'events':[]}
    job = process = expected = None
    assigned = False
    reason = None
    backend_cleanup_unconfirmed = False
    def event(code, **values):
        result['events'].append({'at_ms':round(now()-started,3),'code':code,**values})
    def accounting():
        values = backend.accounting(job)
        if values['active'] < 0 or values['total'] < values['active']:
            raise EnforcementError('invalid-accounting')
        result['peak_active'] = max(result.get('peak_active',0),values['active'])
        result['total_processes'] = max(result.get('total_processes',0),values['total'])
        return values
    try:
        backend.prepare_run(plan)
        job = backend.create_kill_on_close_job()
        if not backend.kill_on_close_verified(job):
            raise EnforcementError('kill-on-close-not-confirmed')
        event('private-job-kill-on-close-verified')
        process = backend.create_suspended(plan)
        result['execution_started'] = True
        observed = backend.identity(process)
        if observed.pid != process.pid or observed.creation_filetime <= 0:
            raise EnforcementError('created-identity-mismatch')
        expected = observed
        result['identity'] = {'pid':expected.pid,'creation_filetime':expected.creation_filetime}
        backend.assign(job,process)
        assigned = True
        if not backend.contains(job,process) or not backend.kill_on_close_verified(job):
            raise EnforcementError('job-containment-not-confirmed')
        if backend.identity(process) != expected:
            raise EnforcementError('pre-resume-identity-mismatch')
        if now()-started >= plan.deadline_ms:
            reason = 'deadline-before-resume'
            event(reason)
        else:
            backend.resume(process)
            result['resumed'] = True
            event('owned-process-resumed')
            while True:
                counts = accounting()
                if counts['active'] == 0:
                    reason = 'natural-exit'
                    break
                if not result.get('root_exited_while_job_active') and backend.exited(process):
                    result['root_exited_while_job_active'] = True
                    event('root-exited-private-descendants-remain',active=counts['active'])
                if backend.identity(process) != expected:
                    raise EnforcementError('running-identity-mismatch')
                if should_stop():
                    reason = 'operator-stop'
                    break
                if now()-started >= plan.deadline_ms:
                    reason = 'deadline'
                    break
                sleep(min(.05, max(0, plan.deadline_ms-(now()-started))/1000))
    except KeyboardInterrupt:
        reason = 'operator-interrupt'
        event(reason)
    except Exception as error:
        reason = 'enforcement-failed'
        backend_cleanup_unconfirmed = isinstance(error,CleanupUnconfirmed)
        # Closed type/code only; no arbitrary native exception/command/URL text.
        result['failure_type'] = type(error).__name__
        result['failure_code'] = str(error) if isinstance(error,EnforcementError) else 'native-operation-failed'
        event('enforcement-refused',failure_type=result['failure_type'],failure_code=result['failure_code'])
    finally:
        try:
            if process is not None:
                if assigned:
                    if reason != 'natural-exit':
                        # The private job is authoritative ownership even if a
                        # metadata check failed; no PID is opened or killed.
                        backend.terminate_job(job)
                        event('private-job-termination-requested')
                    drain_started = now()
                    while True:
                        counts = accounting()
                        if counts['active'] == 0 and backend.exited(process):
                            result['cleanup_confirmed'] = True
                            break
                        if now()-drain_started >= 2000:
                            break
                        sleep(.02)
                else:
                    # This handle came directly from this backend's own
                    # CreateProcessW, is still suspended, and was never attached
                    # from a PID. Refuse execution, clean that created object.
                    backend.terminate_created_suspended(process)
                    result['cleanup_confirmed'] = backend.wait_created_exit(process,2000)
                    event('unresumed-created-process-cleaned')
                result['root_exit_code'] = backend.exit_code(process) if backend.exited(process) else None
            else:
                result['cleanup_confirmed'] = True
        except Exception as error:
            result['cleanup_confirmed'] = False
            result['cleanup_failure_type'] = type(error).__name__
            event('cleanup-unconfirmed',failure_type=type(error).__name__)
        finally:
            # Closing the last private, non-inherited job handle is a kernel
            # kill-on-close fallback. Missing observation remains unconfirmed.
            for resource, close in [(process,backend.close_created),(job,backend.close_job)]:
                if resource is not None:
                    try: close(resource)
                    except Exception as error:
                        result['cleanup_confirmed'] = False
                        result['handle_close_failure_type'] = type(error).__name__
            result['elapsed_ms'] = round(now()-started,3)
            result['reason'] = reason
            if backend_cleanup_unconfirmed:
                result['cleanup_confirmed'] = False
            if not result['cleanup_confirmed']:
                result['outcome'] = 'cleanup-unconfirmed'
            elif reason == 'natural-exit':
                result['outcome'] = 'completed' if result.get('root_exit_code') == 0 else 'child-failed-cleanly'
            elif reason in ('deadline','deadline-before-resume'):
                result['outcome'] = 'deadline-cleaned'
            elif reason in ('operator-stop','operator-interrupt'):
                result['outcome'] = 'operator-cleaned'
            else:
                result['outcome'] = 'refused-cleaned'
    return result
