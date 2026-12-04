"""Offline documentation QA; writes only checks.json beside this script.
Run from repository root: python work/visionQA/verify.py
Public issue snapshots were obtained separately through connected GitHub reads.
No application, package manager, browser, native editor or product test is run.
"""
from pathlib import Path
import base64
import copy
import datetime
import hashlib
import html
import json
import re
import subprocess
import urllib.parse
import xml.etree.ElementTree as ET
import zlib

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
BASE = '9413bec42'
HEAD = '3b240a3ba2456a4158fe7e8ac170fdcdcc51f53e'
DOCS = ['AGENTS.md', 'README.md', 'docs/01-vision-and-scope.md', 'docs/15-issue-workflow.md']

def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)

def text(path):
    return (ROOT / path).read_text(encoding='utf-8')

def sha(data):
    return hashlib.sha256(data).hexdigest()

def clean_label(value):
    return ' '.join(html.unescape(re.sub(r'<[^>]+>', ' ', value)).split())

def parsed(path):
    svg = ET.fromstring((ROOT / path).read_bytes())
    mxfile = ET.fromstring(svg.attrib['content'])
    pages = []
    for diagram in mxfile.findall('diagram'):
        model = diagram.find('mxGraphModel')
        if model is None:
            model = ET.fromstring(urllib.parse.unquote(zlib.decompress(base64.b64decode(diagram.text), -15).decode()))
        pages.append((diagram, model))
    return svg, mxfile, pages

head = git('rev-parse', 'HEAD').decode().strip()
base = git('rev-parse', BASE).decode().strip()
assert head == HEAD, f'Head changed: {head}'
changed = git('diff', '--name-only', BASE, HEAD).decode().splitlines()
assert sorted(changed) == sorted(DOCS), changed
issues_raw = json.loads((OUT / 'live-issues.json').read_text(encoding='utf-8'))
issues = {i['number']: i for i in issues_raw['issues']}
approved = issues[624]['body'].split('## Owner-approved product vision — 2026-12-03\n\n', 1)[1].split('\n\nProduct wording', 1)[0].split('\n\n')
vision = text(DOCS[2])
purpose = vision.split('## Purpose (Decided)\n\n', 1)[1]
paragraph_checks = [{'ordinal': i + 1, 'exact_match': p in purpose, 'sha256_utf8': sha(p.encode())} for i, p in enumerate(approved)]
assert len(approved) == 3 and all(x['exact_match'] for x in paragraph_checks)
uptake = lambda b: b.split('## Apply the approved vision during AIDLC — 2026-12-03\n\n', 1)[1].split('\n## ', 1)[0]
assert uptake(issues[624]['body']) == uptake(issues[625]['body'])

def strip_fences(md):
    return re.sub(r'(?ms)^([`~]{3,})[^\n]*\n.*?^\1[^\n]*(?:\n|$)', '', md)

def anchors(md):
    values, counts = [], {}
    for line in strip_fences(md).splitlines():
        m = re.match(r'^#{1,6}\s+(.+?)\s*#*$', line)
        if not m:
            continue
        s = html.unescape(re.sub(r'<[^>]+>', '', m[1])).lower()
        s = ''.join(c for c in s if c.isalnum() or c in ' _-').replace(' ', '-')
        count = counts.get(s, 0)
        counts[s] = count + 1
        values.append(s + (f'-{count}' if count else ''))
    return values

links = []
for path in DOCS + ['docs/README.md', 'docs/diagrams/README.md']:
    md = strip_fences(text(path))
    for dest in re.findall(r'!?\[[^\]\n]+\]\(([^\s)]+)(?:\s+"[^"]*")?\)', md):
        if re.match(r'[a-zA-Z]+:', dest):
            continue
        target, _, fragment = urllib.parse.unquote(dest.strip('<>')).partition('#')
        resolved = (ROOT / path).parent / target if target else ROOT / path
        exists = resolved.exists()
        fragment_ok = not fragment or not resolved.is_file() or resolved.suffix.lower() != '.md' or fragment in anchors(resolved.read_text(encoding='utf-8'))
        links.append({'source': path, 'destination': dest, 'exists': exists, 'anchor_exists': fragment_ok})
assert all(x['exists'] and x['anchor_exists'] for x in links), [x for x in links if not x['exists'] or not x['anchor_exists']]
entry_points = [p for p in git('ls-files').decode().splitlines() if Path(p).name in ('AGENTS.md', 'CLAUDE.md', 'GEMINI.md') and not p.startswith('docs/qa/')]
assert entry_points == ['AGENTS.md'], entry_points
workflow = text(DOCS[3])
before_workflow = git('show', f'{BASE}:{DOCS[3]}').decode().replace('\r\n', '\n')
new_without_guidance = workflow.split('## Apply the product vision', 1)[0] + '## Gates' + workflow.split('## Gates', 1)[1]
assert new_without_guidance == before_workflow

diagrams = []
for f in sorted((ROOT / 'docs/diagrams').glob('*.drawio.svg')):
    path = f.relative_to(ROOT).as_posix()
    data = f.read_bytes()
    baseline = git('show', f'{BASE}:{path}')
    svg, mxfile, pages = parsed(path)
    visible = ' '.join(' '.join(svg.itertext()).split())
    page_results = []
    for page, model in pages:
        cells = list(model.iter('mxCell'))
        ids = [c.attrib['id'] for c in cells]
        labels = [clean_label(c.attrib['value']) for c in cells if c.attrib.get('value')]
        missing = [label for label in labels if label not in visible]
        bad_edges = [c.attrib['id'] for c in cells if any(c.attrib.get(k) and c.attrib[k] not in ids for k in ('source', 'target'))]
        assert len(ids) == len(set(ids)) and not bad_edges and not missing
        edited = copy.deepcopy(model)
        edit_cell = next(c for c in edited.iter('mxCell') if c.attrib.get('value'))
        original = edit_cell.attrib['value']
        edit_cell.set('value', 'QA temporary in-memory edit')
        reopened = ET.fromstring(ET.tostring(edited, encoding='utf-8'))
        recovered = next(c for c in reopened.iter('mxCell') if c.attrib['id'] == edit_cell.attrib['id'])
        assert recovered.attrib['value'] == 'QA temporary in-memory edit'
        recovered.set('value', original)
        # Parsing a standalone element drops whitespace belonging to its mxfile envelope.
        reopened.tail = model.tail
        assert ET.tostring(reopened) == ET.tostring(model)
        page_results.append({'name': page.attrib.get('name'), 'cell_count': len(cells), 'label_count': len(labels), 'all_labels_present_in_visible_svg': not missing, 'unique_ids': len(ids) == len(set(ids)), 'valid_edge_endpoints': not bad_edges, 'xml_serialize_edit_reparse_restore_equal': True})
    assert data == baseline
    diagrams.append({'path': path, 'bytes': len(data), 'sha256': sha(data), 'unchanged_from_base': True, 'pages': page_results})
assert len(diagrams) == 6

historical_root = 'docs/qa/2026-11-29-642-closeout/'
hist_export = historical_root + '642-diagram-application/render/candidate-export.drawio.svg'
hist_render = historical_root + '642-diagram-application/render-verification.json'
hist_receipt = json.loads(text(hist_render))
_, _, current_pages = parsed('docs/diagrams/06-aidlc-delivery.drawio.svg')
_, _, historical_pages = parsed(hist_export)
historical_model_equal = ET.tostring(current_pages[0][1]) == ET.tostring(historical_pages[0][1])
historical_bytes_equal = (ROOT / hist_export).read_bytes() == (ROOT / 'docs/diagrams/06-aidlc-delivery.drawio.svg').read_bytes()
assert historical_model_equal and historical_bytes_equal
assert sha((ROOT / hist_export).read_bytes()) == hist_receipt['artifacts'][0]['sha256']

hash_paths = DOCS + ['docs/README.md', 'docs/diagrams/README.md', 'packages/infrastructure/src/sqlite/chat.ts', 'apps/mcp/src/config.ts', 'apps/mcp/src/server.ts', 'apps/mcp/src/draft-tools.ts', 'apps/mcp/src/tools.ts', 'apps/api/src/container.ts', 'packages/infrastructure/src/claude/harness.ts', 'apps/api/src/routes/chat.ts', historical_root + '642-application/drawio-route-detection.json', hist_render, hist_export, historical_root + '642-diagram-application/render/svg-export-launch.json', historical_root + '642-diagram-application/render/png-export-receipt.json', historical_root + '642-diagram-application/geometry-and-mirror-verification.json', '.github/ISSUE_TEMPLATE/work-item.yml']
hashes = [{'path': p, 'bytes': len((ROOT / p).read_bytes()), 'sha256': sha((ROOT / p).read_bytes())} for p in hash_paths]
hashes.extend({'path': f'work/visionQA/{name}', 'bytes': len((OUT / name).read_bytes()), 'sha256': sha((OUT / name).read_bytes())} for name in ('verify.py', 'live-issues.json'))
results = {
    'schema': 1, 'observed_at_utc': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'qa_role': 'Independent approved-artifact QA; not a formal review scan',
    'head': head, 'base': base, 'changed_paths': changed,
    'verdict': 'PASS for bounded documentation; actual six-file draw.io open/edit qualification remains unperformed',
    'approved_paragraphs': paragraph_checks, 'live_624_625_uptake_text_identical': True,
    'issue_snapshots': [{'number': n, 'url': i['url'], 'updated_at': i['updated_at'], 'state': i['state'], 'labels': i['labels'], 'body_sha256_utf8': sha(i['body'].encode())} for n, i in issues.items()],
    'agent_repository_entry_points_excluding_archived_qa': entry_points,
    'existing_workflow_after_removing_added_guidance_equals_base': True,
    'relative_link_checks': links,
    'new_external_issue_targets': {'624': 'live read', '625': 'live read', '718': 'live read, open and implementation pending', '685': 'live read, open and implementation pending'},
    'diagrams': diagrams,
    'historical_642_export': {'source': hist_render, 'candidate_06_bytes_equal_historical_drawio_export': historical_bytes_equal, 'candidate_06_model_equal_historical_drawio_export': historical_model_equal, 'historical_export_hash_matches_receipt': True, 'historical_receipt_says_svg_exit_code_not_retained': True, 'historical_receipt_says_png_exit_code': hist_receipt['pngExportExitCode'], 'new_application_run': False, 'limit': 'Historical mechanical exporter evidence covers diagram 06 only. It is not an independent six-diagram edit roundtrip or owner signoff.'},
    'manual_source_findings': [
        {'claim': 'Current pairing uses the published gateway loop, clones it and binds its copy to one device', 'source': 'packages/infrastructure/src/sqlite/chat.ts:273-351', 'observed': 'gateway binding, currentVersionId plus published status, structuredClone(version.definition), insertLoopWithVersion, device audience binding'},
        {'claim': 'Current credentials and revocation are already per device; shared-Goblin selection is still future behavior', 'source': 'packages/infrastructure/src/sqlite/chat.ts:354-439', 'observed': 'tokenHash/nonrevoked lookup; device audience selects its loop; owner-scoped device revoke; no selected existing Goblin parameter in claim'},
        {'claim': 'MCP already supports draft design and run inspection', 'source': 'apps/mcp/src/server.ts:38-48; draft-tools.ts:23-78; tools.ts:98-188,326-351; config.ts:86-87', 'observed': 'Authoring tools conditional on --draft-tools, supported only over stdio. No claim of MCP publishing or authoring over HTTP.'},
        {'claim': 'Claude Code harness has shipped source and is wired to the gateway', 'source': 'packages/infrastructure/src/claude/harness.ts:225; apps/api/src/container.ts:391-393', 'observed': 'ClaudeHarness implements HarnessPort and is composed as the claude harness. Roadmap now explicitly marked historical.'},
        {'claim': 'Workflow criteria carry owner promises through planning, implementation, independent review and QA', 'source': 'docs/15-issue-workflow.md:9-31', 'observed': 'Independent A/B loops, canonical template isolation, shared A across two devices, unchanged identities, retry, revocation, permissions, authorization and preservation are explicit. Existing gates and review budgets preserved.'}
    ],
    'nonblocking_baseline_observations': ['Unchanged .github/ISSUE_TEMPLATE/work-item.yml still says aidlc-ready cannot combine with human-in-the-loop; the existing issue 624 comments already flag this historical mismatch. This bounded patch does not change it.'],
    'unperformed': ['No current native draw.io editor/exporter launch, GUI open/edit or six-diagram native roundtrip', 'No browser/GitHub rendered-page inspection', 'No pnpm repository gate, build, application run or runtime pairing test', 'No owner acceptance, formal review, CI, merge, deployment or ticket closure'],
    'reproduce': 'From repository root run: python work/visionQA/verify.py. Offline; public issue snapshot is retained in live-issues.json. Script asserts exact candidate head, four-file diff, approved paragraph identity, relative links/anchors, baseline workflow preservation, and six diagram structure/model preservation. Manual source findings are independently readable at the cited lines.',
    'hash_algorithm': 'sha256 over exact file bytes, except explicit UTF-8 body/paragraph hashes', 'input_hashes': hashes,
}
(OUT / 'checks.json').write_text(json.dumps(results, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
print(json.dumps({'verdict': results['verdict'], 'head': head, 'relative_links': len(links), 'diagrams': len(diagrams), 'approved_paragraphs': len(paragraph_checks), 'hashes': len(hashes), 'historical_06_native_export_byte_match': historical_bytes_equal}, ensure_ascii=False))
