"""One focused independent Edge font/content measurement; 60s plus30s owned closure."""
import importlib.util
import json
from pathlib import Path
import sys
import time

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('fresh668', HERE / 'run_fresh.v8.py')
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
backend_root = HERE.parent / 'qa668-runtime-preparation-v1/owned-backend'
sys.path.insert(0, str(backend_root))
from win32_backend import WindowsBackend
packet = helper.load(HERE / 'PREPARED.v8.json')
root = Path('D:/ggq-20261130-implementation/qa668-id-measurement-tabular-20261203')
root.mkdir()
labels = {}
for role in ['baseline', 'candidate']:
    semantic = helper.load(Path(packet['output']) / role / 'measurements/public-semantics.json')
    command = next(row['receipt'] for row in semantic['checks'] if row['id'] == 'run.pause-once')
    labels[role] = 'Resume continues run ' + command['path'].split('/')[2] + '.'
input_data = {'labels': labels, 'edge': packet['edge']['path'],
    'font': str(Path(packet['roles']['baseline']['checkout']) / 'apps/web/public/fonts/Geist-Variable.woff2'),
    'webPackage': str(Path(packet['roles']['candidate']['checkout']) / 'apps/web/package.json'),
    'purpose': 'Independent text width and equal-content control; no served-product substitution', 'network': 'about:blank only'}
helper.save(root / 'input.json', input_data)
home, temp = root / 'home', root / 'temp'
home.mkdir();temp.mkdir()
for name in ['AppData/Local', 'AppData/Roaming']:
    (home / name).mkdir(parents=True)
overrides = {'HOME': str(home), 'USERPROFILE': str(home), 'LOCALAPPDATA': str(home / 'AppData/Local'),
    'APPDATA': str(home / 'AppData/Roaming'), 'TEMP': str(temp), 'TMP': str(temp), 'TMPDIR': str(temp),
    'OPENAI_API_KEY': '', 'ANTHROPIC_API_KEY': '', 'AZURE_OPENAI_API_KEY': '', 'JEV_API_KEY': '', 'GG_JEV_API_KEY': ''}
backend = WindowsBackend();job = child = None;assigned = False
started = time.monotonic();deadline = started + 10
row = {'phase': 'focused-independent-id-width', 'capSeconds': 10, 'closureSeconds': 30, 'errors': [],
       'startedMonotonic': started, 'node': packet['node'], 'scriptSha256': helper.sha(HERE / 'measure_ids_edge.tabular.cjs')}
before = helper.native()
try:
    helper.verify(packet['edge'])
    job = backend.create_kill_on_close_job()
    helper.require(backend.kill_on_close_verified(job), 'Kill-on-close/no-breakaway Job missing')
    child = helper.scoped_child(backend, packet['node'], [str(HERE / 'measure_ids_edge.tabular.cjs'), str(root)], HERE, overrides, row)
    backend.assign(job, child);assigned = True
    row['identity'] = vars(backend.identity(child))
    helper.save(root / 'started.json', row)
    backend.resume(child)
    while backend.accounting(job)['active'] or not backend.exited(child):
        measurement = root / 'measurement.json'
        if measurement.exists():
            row.setdefault('measurementObservedSeconds', time.monotonic() - started)
            helper.require(row['measurementObservedSeconds'] <= 10 and time.monotonic() < deadline + 30, 'Focused measurement/closure cap reached')
        else:
            helper.require(time.monotonic() < deadline, 'Focused measurement cap reached')
        time.sleep(.05)
    row['exitCode'] = backend.exit_code(child)
    helper.require(row['exitCode'] == 0, 'Focused measurement failed')
except BaseException as error:
    row['errors'].append(type(error).__name__ + ': ' + str(error))
finally:
    if child is None and backend.created:
        child = next(iter(backend.created.values()))
    try:
        if child is not None:
            if assigned and backend.accounting(job)['active']:
                backend.terminate_job(job)
            elif not assigned:
                backend.terminate_created_suspended(child)
            end = min(time.monotonic() + 30, deadline + 30)
            while (not backend.exited(child) or assigned and backend.accounting(job)['active']) and time.monotonic() < end:
                time.sleep(.02)
            row['rootSignaled'] = backend.wait_created_exit(child, min(1000, max(0, int((end - time.monotonic()) * 1000))))
        row['finalJobAccounting'] = backend.accounting(job) if job else None
    finally:
        for item, closer in [(child, backend.close_created), (job, backend.close_job)]:
            if item is not None:
                try:closer(item)
                except BaseException as error:row['errors'].append('Closure: ' + str(error))
        row.update(jobsRemaining=len(backend.jobs), handlesRemaining=len(backend.created),
            parentNativeRestored=helper.native() == before, elapsedSeconds=time.monotonic() - started)
        helper.save(root / 'result.json', row)
helper.require(not row['errors'] and row['rootSignaled'] and row['finalJobAccounting']['active'] == row['jobsRemaining'] == row['handlesRemaining'] == 0 and row['parentNativeRestored'], 'Measurement/closure incomplete')
print(json.dumps(row))
