import base64
import collections
import datetime
import hashlib
import html
import json
import pathlib
import re
import subprocess
import urllib.parse
import xml.etree.ElementTree as ET
import zlib

REPO = pathlib.Path('G:/ggq/gg-642-qa/GraphGoblin')
OUT = pathlib.Path(__file__).resolve().parent
TARGET = 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4'
HEAD = '4ed25bca3b87305b04b294fb2ca4408eca6f1204'
DIAGRAM = 'docs/diagrams/06-aidlc-delivery.drawio.svg'
PATHS = ['AGENTS.md', 'docs/09-frontend-and-pwa.md', 'docs/15-issue-workflow.md', 'docs/decisions/ADR-0083-swift-native-coverage.md', DIAGRAM, 'docs/diagrams/README.md']

def git(*args):
    return subprocess.check_output(['git', *args], cwd=REPO)

def show(ref, path):
    return git('show', f'{ref}:{path}')

def sha(b):
    return hashlib.sha256(b).hexdigest()

def model(svg):
    mxfile = ET.fromstring(svg.attrib['content'])
    page = mxfile.find('diagram')
    embedded = page.find('mxGraphModel')
    if embedded is not None:
        return embedded
    return ET.fromstring(urllib.parse.unquote(zlib.decompress(base64.b64decode(page.text), -15).decode()))

def words(value):
    value = re.sub(r'<br\s*/?>|</(?:div|p)>', '\n', value, flags=re.I)
    value = re.sub(r'<[^>]*>', '', value)
    return ' '.join(html.unescape(value).split())

def canonical(el):
    return [el.tag, sorted(el.attrib.items()), (el.text or '').strip(), [canonical(c) for c in el]]

binding = {
    'observed_at_utc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    'qa_role': '/root/qa_642 (independent behavior/documentation QA)',
    'plan_sha256': sha((OUT/'independent-qa-plan.md').read_bytes()),
    'repository': str(REPO), 'head': HEAD, 'target': TARGET,
    'source_commit_supplied': '9e5b88433c235f796ac181b2057350e3ec5d1835',
    'head_tree': git('rev-parse', f'{HEAD}^{{tree}}').decode().strip(),
    'head_parents': git('show', '-s', '--format=%P', HEAD).decode().strip().split(),
    'initial_status_porcelain': git('status', '--porcelain=v1').decode(),
    'changed_paths': git('diff', '--name-only', TARGET, HEAD).decode().splitlines(),
    'source_hashes': {path: {'target_sha256': sha(show(TARGET,path)), 'candidate_sha256': sha(show(HEAD,path))} for path in PATHS},
}
(OUT/'source-binding.json').write_text(json.dumps(binding, indent=2)+'\n', encoding='utf-8')
(OUT/'candidate.diff.txt').write_bytes(git('diff', '--no-ext-diff', TARGET, HEAD, '--', *PATHS))

svgs = {}
models = {}
cells = {}
for label, ref in [('target',TARGET),('candidate',HEAD)]:
    raw = show(ref,DIAGRAM)
    (OUT/f'{label}.drawio.svg').write_bytes(raw)
    svgs[label] = ET.fromstring(raw)
    models[label] = model(svgs[label])
    cells[label] = {c.attrib['id']: c for c in models[label].iter('mxCell')}
    (OUT/f'{label}.model.xml').write_bytes(ET.tostring(models[label], encoding='utf-8'))
    visible = [' '.join(''.join(e.itertext()).split()) for e in svgs[label].iter() if e.tag.endswith('}foreignObject')]
    (OUT/f'{label}.visible-labels.txt').write_text('\n'.join(visible)+'\n', encoding='utf-8')

non_value_changes = []
value_changes = []
for cid in sorted(set(cells['target']) | set(cells['candidate'])):
    a,b = cells['target'].get(cid),cells['candidate'].get(cid)
    if a is None or b is None:
        non_value_changes.append({'id':cid,'added_or_removed':True})
        continue
    aa = {k:v for k,v in a.attrib.items() if k != 'value'}
    bb = {k:v for k,v in b.attrib.items() if k != 'value'}
    if aa != bb or [canonical(c) for c in a] != [canonical(c) for c in b]:
        non_value_changes.append({'id':cid,'before':canonical(a),'after':canonical(b)})
    if a.attrib.get('value') != b.attrib.get('value'):
        value_changes.append({'id':cid,'before':words(a.attrib.get('value','')),'after':words(b.attrib.get('value',''))})

semantic = {}
for label in ['target','candidate']:
    model_labels = [words(c.attrib.get('value','')) for c in cells[label].values() if c.attrib.get('value','')]
    visible_labels = [' '.join(''.join(e.itertext()).split()) for e in svgs[label].iter() if e.tag.endswith('}foreignObject')]
    model_counts,visible_counts = collections.Counter(model_labels),collections.Counter(visible_labels)
    normalized_model_counts = collections.Counter(re.sub(r'\s+', '', s) for s in model_labels)
    normalized_visible_counts = collections.Counter(re.sub(r'\s+', '', s) for s in visible_labels)
    semantic[label] = {
        'model_labels': len(model_labels), 'visible_labels':len(visible_labels),
        'comparison_note':'HTML layout breaks concatenate adjacent text nodes in itertext; compare characters ignoring whitespace, preserving punctuation, wording and multiplicity.',
        'model_not_in_visible_ignoring_layout_whitespace':list((normalized_model_counts-normalized_visible_counts).elements()),
        'visible_not_in_model_ignoring_layout_whitespace':list((normalized_visible_counts-normalized_model_counts).elements()),
    }

# Outer-SVG structure/attributes, omitting textual content and editor payload metadata.
def svg_structure(el):
    attrs = {k:v for k,v in el.attrib.items() if k not in ['content','version']}
    # Label wrapping markup may legitimately vary with words; record all geometric paths separately below.
    return [el.tag, sorted(attrs.items()), [svg_structure(c) for c in el]]

path_attrs = lambda label: [dict(e.attrib) for e in svgs[label].iter() if e.tag.endswith('}path')]
result = {
    'target_cell_count':len(cells['target']), 'candidate_cell_count':len(cells['candidate']),
    'model_attributes_identical':models['target'].attrib == models['candidate'].attrib,
    'non_value_model_changes': non_value_changes,
    'value_changes':value_changes,
    'model_visible_semantic_comparison':semantic,
    'outer_svg_path_count':{k:len(path_attrs(k)) for k in svgs},
    'outer_svg_path_attributes_identical':path_attrs('target') == path_attrs('candidate'),
    'outer_svg_size':{k:{a:v for a,v in svgs[k].attrib.items() if a in ['width','height','viewBox']} for k in svgs},
    'outer_svg_structure_attributes_identical_ignoring_content_version':svg_structure(svgs['target'])==svg_structure(svgs['candidate']),
}
(OUT/'diagram-analysis.json').write_text(json.dumps(result, indent=2,ensure_ascii=False)+'\n', encoding='utf-8')
print(json.dumps(result,indent=2,ensure_ascii=False))
