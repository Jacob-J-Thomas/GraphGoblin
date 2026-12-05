"""One prospective QA episode. Execute only after the parent releases the heavy slot."""
import sys
sys.dont_write_bytecode = True
import argparse
import ctypes
import hashlib
import json
import os
import re
from pathlib import Path
import socket
import subprocess
import time
from types import SimpleNamespace
import uuid

HERE = Path(__file__).resolve().parent
WORK = HERE.parent
sha = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
load = lambda p: json.loads(Path(p).read_bytes())
FILES = ['src/components/ui/ui.test.tsx', 'src/forms/JsonSchemaForm.test.tsx', 'src/runs/recovery-controls.test.tsx', 'src/runs/HistoryEligibility.test.tsx', 'src/runs/ScriptRecovery.test.tsx', 'src/runs/inspector/SessionRecoveryControls.test.tsx', 'src/runs/inspector/Timeline.test.tsx']

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def save(path, value):
    with Path(path).open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, indent=2)
        stream.write('\n')

def verify(row):
    p = Path(row['path'])
    require(p.is_file() and not p.lstat().st_file_attributes & 0x400, 'Ordinary pinned file required: ' + str(p))
    require(p.stat().st_size == row['bytes'] and sha(p) == row['sha256'], 'Pinned bytes changed: ' + str(p))

def native():
    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.GetEnvironmentStringsW.restype = ctypes.c_void_p
    k.FreeEnvironmentStringsW.argtypes = [ctypes.c_void_p]
    block = k.GetEnvironmentStringsW()
    require(bool(block), 'Native environment unavailable')
    result = {}
    try:
        offset = 0
        while True:
            item = ctypes.wstring_at(block + offset)
            if not item:
                break
            offset += (len(item) + 1) * ctypes.sizeof(ctypes.c_wchar)
            split = item.find('=', 1 if item.startswith('=') else 0)
            require(split > 0 and item[:split] not in result, 'Malformed native environment; values withheld')
            result[item[:split]] = item[split + 1:]
    finally:
        require(bool(k.FreeEnvironmentStringsW(block)), 'Environment release failed')
    return result

def scoped_child(backend, program, args, cwd, overrides, row):
    before = native()
    for key, value in before.items():
        require(not value or key.upper() not in ['NODE_OPTIONS', 'NODE_PATH', 'NODE_V8_COVERAGE', 'NODE_COMPILE_CACHE', 'TURBO_BINARY_PATH'], 'Inherited execution control; values withheld: ' + key)
    git = sorted((k.upper(), v) for k, v in before.items() if k.upper().startswith('GIT_'))
    overrides = dict(overrides, QA668_GIT_CONTEXT_SHA256=hashlib.sha256(json.dumps(git, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest())
    require(not any(k.startswith('=') or k.upper().startswith('GIT_') for k in overrides), 'Git/drive overrides refused')
    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.SetEnvironmentVariableW.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
    k.SetEnvironmentVariableW.restype = ctypes.c_int
    value_of = lambda env, name: next((v for a, v in env.items() if a.upper() == name.upper()), None)
    def put(name, value):
        actual = next((a for a in before if a.upper() == name.upper()), name)
        if value is None and value_of(native(), name) is None:
            return
        require(bool(k.SetEnvironmentVariableW(actual, value)), 'Child environment operation failed; values withheld')
    try:
        for name, value in overrides.items():
            put(name, value)
        during = native()
        touched = {a.upper() for a in overrides}
        require(all(value_of(during, a) == b for a, b in overrides.items()), 'Child overrides differ; values withheld')
        require({a: b for a, b in before.items() if a.upper() not in touched} == {a: b for a, b in during.items() if a.upper() not in touched}, 'Untouched environment changed; values withheld')
        child = backend.create_suspended(SimpleNamespace(executable=program, args=args, cwd=str(cwd), kind='node-qa668-fresh'))
    finally:
        for name in overrides:
            put(name, value_of(before, name))
        require(native() == before, 'Full native environment restoration failed')
    row.update(parentEnvironmentRestoredBeforeResume=True, fullNativeBlockComparedIncludingDriveEntries=True,
               overrideNames=sorted(overrides), gitControlNames=[a for a, _ in git], gitContextSha256=overrides['QA668_GIT_CONTEXT_SHA256'])
    return child

def phase(packet, role, name, binding, campaign_end):
    from win32_backend import WindowsBackend
    root = Path(binding['commandRoot']) / ('command-' + name)
    root.mkdir()
    temp = Path(binding['privateTemp']) / name
    home = Path(binding['privateHome']) / name
    temp.mkdir()
    home.mkdir()
    for relative in ['AppData/Local', 'AppData/Roaming', 'cache', 'turbo-config', 'vercel-config']:
        (home / relative).mkdir(parents=True)
    for relative in ['user.npmrc', 'global.npmrc']:
        (home / relative).write_bytes(b'')
    if name == 'unit':
        secret = home / 'AppData/Local/vitest/.vitest-secret-token'
        secret.parent.mkdir()
        secret.write_text(str(uuid.uuid4()) + '\n', encoding='ascii')
    if name == 'capture':
        require(role != 'candidate' or (Path(packet['output']) / 'baseline-capture-seal.json').is_file(), 'Baseline capture must finish before candidate')
        port = binding['native']['nativePort']
        require(port not in packet['forbiddenPorts'], 'Forbidden owner port')
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', port))
        Path(binding['native']['nativeRoot']).mkdir()
        binding['native']['apiSha256'] = sha(binding['native']['apiEntry'])
        save(Path(binding['output']) / 'capture-binding.json', binding)
        binding_path = str(Path(binding['output']) / 'capture-binding.json')
    else:
        binding_path = str(Path(binding['output']) / 'role-binding.json')
    commands = {
        'list': [packet['pnpm'], 'exec', 'playwright', 'test', '--config', 'playwright.qa668.config.ts', '--project=qa668-edge', '--list', '--reporter=list'],
        'build': [packet['pnpm'], 'build'],
        'unit': [packet['pnpm'], '--filter', '@graphgoblin/web', 'exec', 'vitest', 'run', *FILES, '--maxWorkers=1', '--reporter=default', '--reporter=json', '--outputFile=' + str(Path(binding['output']) / 'focused-unit.json')],
        'capture': [packet['pnpm'], 'exec', 'playwright', 'test', '--config', 'playwright.qa668.config.ts', '--project=qa668-edge', '--retries=0', '--workers=1', '--max-failures=1'],
    }
    command = commands[name]
    text = subprocess.list2cmdline(command)
    require(not any(a in text for a in '%&|<>^!\r\n'), 'Unsafe fixed command spelling')
    script = root / 'command.cmd'
    stdout, stderr = root / 'stdout.txt', root / 'stderr.txt'
    script.write_text('@echo off\r\ncall ' + text + ' 1>"' + str(stdout) + '" 2>"' + str(stderr) + '"\r\nexit /b %errorlevel%\r\n', encoding='ascii', newline='')
    inherited = native()
    path = next(v for a, v in inherited.items() if a.upper() == 'PATH')
    overrides = {'PATH': str(Path(packet['node']).parent) + os.pathsep + str(Path(packet['pnpm']).parent) + os.pathsep + path,
                 'TEMP': str(temp), 'TMP': str(temp), 'TMPDIR': str(temp), 'HOME': str(home), 'USERPROFILE': str(home),
                 'LOCALAPPDATA': str(home / 'AppData/Local'), 'APPDATA': str(home / 'AppData/Roaming'), 'XDG_CACHE_HOME': str(home / 'cache'),
                 'NPM_CONFIG_USERCONFIG': str(home / 'user.npmrc'), 'NPM_CONFIG_GLOBALCONFIG': str(home / 'global.npmrc'),
                 'PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN': 'false', 'PNPM_CONFIG_UPDATE_NOTIFIER': 'false', 'LIVE': '0', 'CI': 'true',
                 'GG_OLLAMA_ENABLED': 'false', 'GG_E2E_BROWSER_CHANNEL': 'msedge', 'QA668_BINDING': binding_path,
                 'TURBO_CONFIG_DIR_PATH': str(home / 'turbo-config'), 'VERCEL_CONFIG_DIR_PATH': str(home / 'vercel-config'),
                 'GG_JEV_API_KEY': '', 'JEV_API_KEY': '', 'OPENAI_API_KEY': '', 'ANTHROPIC_API_KEY': '', 'AZURE_OPENAI_API_KEY': ''}
    # Refuse inherited app settings instead of accidentally pointing at an owner's store/service.
    require(not any(v and a.upper().startswith('GG_') and a.upper() != 'GG_OLLAMA_ENABLED' for a, v in inherited.items()), 'Inherited app setting; values withheld')
    started = time.monotonic()
    cap = packet['phaseSeconds'][name]
    require(started + cap + packet['closureSeconds'] <= campaign_end, 'Whole phase cannot fit fresh campaign; no extension')
    deadline = started + cap
    backend = WindowsBackend()
    job = child = None
    assigned = False
    row = {'role': role, 'phase': name, 'argv': command, 'candidate': packet['candidate'], 'target': packet['target'],
           'phaseSeconds': cap, 'startedMonotonic': started, 'cleanupConfirmed': False, 'errors': []}
    try:
        job = backend.create_kill_on_close_job()
        require(backend.kill_on_close_verified(job), 'Kill-on-close/no-breakaway Job missing')
        cwd = Path(binding['checkout']) / ('apps/web' if name in ('capture', 'list') else '')
        child = scoped_child(backend, packet['cmd'], ['/d', '/c', str(script)], cwd, overrides, row)
        identity = backend.identity(child)
        row['identity'] = vars(identity)
        backend.assign(job, child)
        assigned = True
        require(backend.contains(job, child) and backend.kill_on_close_verified(job), 'Owned containment differs')
        save(root / 'started.json', row)
        backend.resume(child)
        while backend.accounting(job)['active'] or not backend.exited(child):
            require(not (HERE / 'CANCEL.v8').exists(), 'Coordinator requested cooperative cancellation')
            require(time.monotonic() < deadline, 'Fresh phase deadline reached')
            require(backend.identity(child) == identity, 'Created root identity changed')
            time.sleep(.05)
        row['exitCode'] = backend.exit_code(child)
        require(row['exitCode'] == 0, 'QA command failed; zero retries')
        for item in packet['roles'][role]['source44'] + packet['roles'][role]['context19'] + packet['roles'][role]['overlays6'] + packet['tools']:
            verify(item)
    except BaseException as error:
        row['errors'].append(type(error).__name__ + ': ' + str(error))
    finally:
        if child is None and backend.created:
            require(len(backend.created) == 1, 'Unexpected retained handles')
            child = next(iter(backend.created.values()))
        try:
            if child is not None:
                if assigned and backend.accounting(job)['active']:
                    backend.terminate_job(job)
                    row['ownedJobTerminationRequested'] = True
                elif not assigned:
                    backend.terminate_created_suspended(child)
                end = min(time.monotonic() + packet['closureSeconds'], deadline + packet['closureSeconds'], campaign_end)
                while (not backend.exited(child) or assigned and backend.accounting(job)['active']) and time.monotonic() < end:
                    time.sleep(.02)
                row['rootSignaled'] = backend.wait_created_exit(child, min(1000, max(0, int((end - time.monotonic()) * 1000))))
                row['cleanupConfirmed'] = row['rootSignaled'] and (not assigned or backend.accounting(job)['active'] == 0)
                if 'exitCode' not in row:
                    row['exitCode'] = backend.exit_code(child)
            else:
                row['cleanupConfirmed'] = True
            row['finalJobAccounting'] = backend.accounting(job) if job is not None else None
        except BaseException as error:
            row['errors'].append('Closure: ' + type(error).__name__ + ': ' + str(error))
        finally:
            for item, closer in [(child, backend.close_created), (job, backend.close_job)]:
                if item is not None:
                    try:
                        closer(item)
                    except BaseException as error:
                        row['errors'].append('Handle closure: ' + type(error).__name__)
            row.update(jobsRemaining=len(backend.jobs), handlesRemaining=len(backend.created),
                       elapsedSeconds=time.monotonic() - started, parentNativeRestored=native() == inherited,
                       stdoutSha256=sha(stdout) if stdout.exists() else None, stderrSha256=sha(stderr) if stderr.exists() else None)
            save(root / 'result.json', row)
    require(not row['errors'] and row['cleanupConfirmed'] and row['jobsRemaining'] == row['handlesRemaining'] == 0 and row['parentNativeRestored'], 'Phase/cleanup incomplete; no next phase')
    if name == 'list':
        listed = stdout.read_text(encoding='utf-8-sig')
        require(re.search(r'Total: 9 tests in 1 file', listed) is not None, 'Exactly nine selected independent cases required before capture')
        save(Path(binding['output']) / 'selected-tests.json', {'project': 'qa668-edge', 'tests': 9, 'stdoutSha256': sha(stdout), 'noBrowserOrGlobalSetup': True})
    if name == 'capture':
        output = Path(binding['output'])
        save(Path(packet['output']) / (role + '-capture-seal.json'), {a: sha(output / a) for a in ['geometry.json', 'expected.json', 'visits.json', 'mutations.json', 'playwright.json', 'public-network.json', 'public-semantics.json']})
    print(json.dumps({'role': role, 'phase': name, 'exitCode': row['exitCode'], 'elapsedSeconds': row['elapsedSeconds'], 'active': row['finalJobAccounting']['active']}), flush=True)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--grant', required=True)
    args = parser.parse_args()
    require(os.name == 'nt' and sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode, 'Windows Python -I -S -B required')
    packet = load(HERE / 'PREPARED.v8.json')
    grant = load(args.grant)
    require(grant.get('authorized') is True and grant.get('candidate') == packet['candidate'] and grant.get('target') == packet['target'] and grant.get('packetSha256') == sha(HERE / 'PREPARED.v8.json') and grant.get('runnerSha256') == sha(__file__) and grant.get('campaignSeconds') == 3000 and grant.get('retries') == 0, 'Exact fresh heavy-slot release absent')
    root = Path(packet['output'])
    require(root == Path('D:/ggq-20261130-implementation/qa668-resume-20261203-v8') and not root.exists(), 'Fresh output only; zero retry/adoption')
    for role in packet['roles'].values():
        for item in role['source44'] + role['context19'] + role['overlays6'] + [role['lock'], role['modulesMetadata']]:
            verify(item)
    for item in packet['tools'] + [packet['edge'], packet['backend'], packet['watchdog'], packet['acceptance'], packet['adjudicator'], packet['sourceVerdict'], packet['priorExpiry']]:
        verify(item)
    sys.path.insert(0, str(Path(packet['backend']['path']).parent))
    verify(packet['reusedBaselineBuild'])
    for item in load(packet['reusedBaselineBuild']['path'])['files']:
        verify(item)
    root.mkdir()
    started = time.monotonic()
    end = started + packet['campaignSeconds']
    save(root / 'campaign-started.json', {'candidate': packet['candidate'], 'target': packet['target'], 'startedMonotonic': started, 'deadlineMonotonic': end, 'retries': 0, 'grantSha256': sha(args.grant), 'packetSha256': sha(HERE / 'PREPARED.v8.json'), 'runnerSha256': sha(__file__)})
    bindings = {}
    for index, (role, source) in enumerate(packet['roles'].items()):
        owned = root / role
        owned.mkdir()
        for name in ['measurements', 'commands', 'playwright', 'temp', 'home']:
            (owned / name).mkdir()
        checkout = Path(source['checkout'])
        binding = {'status': 'ROOT_GRANTED', 'role': role, 'candidate': packet['candidate'], 'target': packet['target'],
                   'checkout': str(checkout), 'edge': packet['edge']['path'], 'output': str(owned / 'measurements'),
                   'commandRoot': str(owned / 'commands'), 'playwrightOutput': str(owned / 'playwright'),
                   'privateTemp': str(owned / 'temp'), 'privateHome': str(owned / 'home'),
                   'nativeChildSpawnGranted': True, 'inheritedJobNoBreakawayVerified': True,
                   'native': {'node': packet['node'], 'nativeRoot': str(owned / 'temp/capture/native-uncertain-script'),
                              'nativePort': packet['nativePorts'][index], 'nativeOrigin': 'http://127.0.0.1:' + str(packet['nativePorts'][index]),
                              'apiRoot': str(checkout / 'apps/api'), 'apiEntry': str(checkout / 'apps/api/dist/main.js'),
                              'webDist': str(checkout / 'apps/web/dist'), 'markerScript': str(checkout / 'apps/api/scripts/uncertain-script-marker.mjs'),
                              'childPreload': str(checkout / 'apps/web/e2e/child-startup668.cjs'), 'nonce': str(uuid.uuid4())}}
        save(owned / 'measurements/role-binding.json', binding)
        bindings[role] = binding
    for role, name in packet['sequence']:
        phase(packet, role, name, bindings[role], end)
    save(root / 'campaign-complete.json', {'status': 'ALL_PLANNED_COMMANDS_COMPLETE_PENDING_INDEPENDENT_ADJUDICATION', 'elapsedSeconds': time.monotonic() - started, 'candidate': packet['candidate'], 'target': packet['target'], 'retries': 0})

if __name__ == '__main__':
    main()
