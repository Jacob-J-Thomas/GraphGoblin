import hashlib,json,os,pathlib,subprocess,xml.etree.ElementTree as ET
source=pathlib.Path(os.environ['QA_SOURCE_ROOT']); out=pathlib.Path(os.environ['QA_WORK_ROOT']); out.mkdir(parents=True,exist_ok=True)
path='docs/diagrams/03-run-execution.drawio.svg'
refs={'candidate':'c2976a4d8bbabce554e9ed4b4d331236db4a9359','queue':'5f4b76a566c91c47442bc2e20611de7fcb6c1951','main':'75969b27929afe6341bf2c8440306a00338f2691'}
raw={name:subprocess.check_output(['git','-C',str(source),'show',revision+':'+path]) for name,revision in refs.items()}
svg={name:ET.fromstring(value) for name,value in raw.items()}
cells={name:{cell.attrib['id']:cell for cell in ET.fromstring(value.attrib['content']).iter('mxCell')} for name,value in svg.items()}
def semantic(node):
    return (node.tag,sorted(node.attrib.items()),node.text if node.text and node.text.strip() else None,[semantic(child) for child in node])
assert set(cells['candidate'])==set(cells['queue'])==set(cells['main'])
changed=[]
for cell_id,cell in cells['candidate'].items():
    original=cells['queue'][cell_id]
    if cell_id=='h-exit': assert semantic(cell)==semantic(cells['main'][cell_id])
    elif cell_id=='subtitle':
        assert {k:v for k,v in cell.attrib.items() if k!='value'}=={k:v for k,v in original.attrib.items() if k!='value'}
        assert 'Chat FIFO:' in cell.attrib['value'] and '#717 reply validation' in cell.attrib['value']
        assert 'As of 2026-12-04' in cell.attrib['value']
        assert [semantic(c) for c in cell]==[semantic(c) for c in original]
    else: assert semantic(cell)==semantic(original),cell_id
    if semantic(cell)!=semantic(original):changed.append(cell_id)
groups={name:{node.attrib['data-cell-id']:node for node in root.iter() if node.tag.endswith('}g') and 'data-cell-id' in node.attrib} for name,root in svg.items()}
assert set(groups['candidate'])==set(groups['queue'])
for cell_id,node in groups['candidate'].items():
    if cell_id in ['0','1','subtitle']:continue
    parent='main' if cell_id=='h-exit' else 'queue'
    assert semantic(node)==semantic(groups[parent][cell_id]),cell_id
description=next(n.text for n in svg['candidate'] if n.tag.endswith('}desc'))
assert all(value in description for value in ['FIFO','Stop','Continue','independent','OUTPUT_SCHEMA_MISMATCH','run.finished','return delivery'])
adr=(source/'docs/decisions/ADR-0065-native-chat-system-loops-and-device-pairing.md').read_text(encoding='utf-8')
assert '#717' in adr and 'Conversation queue amendment (#707' in adr
adr95='docs/decisions/ADR-0095-inactive-triggers-and-saved-task-invocations.md'
assert subprocess.check_output(['git','-C',str(source),'show',refs['candidate']+':'+adr95])==subprocess.check_output(['git','-C',str(source),'show',refs['main']+':'+adr95])
journal=json.loads((source/'packages/infrastructure/drizzle/meta/_journal.json').read_text())
assert len(journal['entries'])==31 and journal['entries'][-1]['tag']=='0030_chat_pending_inputs'
report={'status':'pass','refs':refs,'svgSha256':{name:hashlib.sha256(value).hexdigest() for name,value in raw.items()},'editableCells':len(cells['candidate']),'renderedGroups':len(groups['candidate']),'changedVsQueue':changed,'queueCellsRetained':['trigger','admit','f-cancel','f-explicit'],'mainHExitEditableAndRenderedEqual':True,'unrelatedCellsGeometryAndStyleEqual':True,'accessibleDescription':description,'adr65RetainsBoth':True,'adr95EqualMain':True,'journalEntries':31,'lastMigration':'0030_chat_pending_inputs'}
(out/'diagram-observations.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print(json.dumps(report))
