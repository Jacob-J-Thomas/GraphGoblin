"""Static evidence packaging only. No product, dependency, or native test execution."""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import stat
import subprocess
import zipfile


OUT = Path(__file__).resolve().parent
WORK = OUT.parent
REPO = Path('G:/ggq/gg-606/GraphGoblin')
GIT = Path('C:/Program Files/Git/cmd/git.exe')
H = 'e27ee8f27b82f18754e0abaa71c30dfa0878fac1'
C = 'e9eda4b43b786d879885825a0f743d35ee54a350'
T = '0f8a1f97a3f43c4d96619b0862f9f80276e24f90'
OLD_DIR = 'docs/qa/2026-11-30-606-independent'
ROOTS = {
    'qa606-review-fixes-plan': '470e11f9896f223300babb66f98ae9a41a209680278922cc01622e52948b91c6',
    'qa606-review-fixes-execution': '0091cf46a1400674a6feb1e264eea95934279f6097124c845ddefed713d6733b',
    'qa606-review-fixes-execution-v2': '58687acf398fd3ca72925846ac2d8738a6c1a3389efdf1344e93c2d55b46b6d9',
    'qa606-review-fixes-execution-v3': 'ef3d2cad3842c5d2f101d7864494d1de5411f259d3df9d65823967005aff68bb',
    'qa606-review-fixes-execution-v4': '1586f0045bd43733db6a1e15b277f4fc61756a0a28db7f111aaf1af53800abe6',
    'qa606-fixes-incomplete-v3': 'ff3bc0108eca51b7753e28977d0c6153e25cee17fc0030f6042275e4b1c5ea4d',
    'qa606-transport-proposal': 'bb2cc3073f3a6160e24759778ed1080d7cc354b3fdc6b67e1ae04aa7142e7b89',
    'qa606-fixes-final-v4': '778220df0d8e5d8338ecabd26537b701dc3a09cbe2e38535a409e2dfc303b935',
}
OLD_MANIFEST = '1f0d3eaadc888257152ddb2c78ab40dacf0d1ff3acd446fbbec0961f1106f0cf'
OLD_PUBLICATION = '7390464f63e9770527a3be06890051df8f01da5294fc44bab77c5f6a8143b33c'
ARCHIVE = 'addendum-originals.zip'
LIMIT = 50 * 1024 * 1024


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_json(name: str, value: object) -> None:
    target = OUT / name
    assert target.parent == OUT and not target.exists(), name
    target.write_text(json.dumps(value, indent=2, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')


def safe_name(name: str) -> None:
    path = PurePosixPath(name)
    assert name and not path.is_absolute() and '..' not in path.parts and '\\' not in name, name
    assert '.vitest-secret-token' != path.name, name
    assert 'home' not in path.parts, name


def committed_files(names: list[str]) -> tuple[dict[str, bytes], list[dict]]:
    # cat-file reads exact object bytes without checkout/smudge/config mutation.
    specs = [f'{H}:{OLD_DIR}/{name}' for name in names]
    proc = subprocess.run(
        [str(GIT), '-C', str(REPO), 'cat-file', '--batch'],
        input=('\n'.join(specs) + '\n').encode(), stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, check=True, timeout=60,
    )
    assert not proc.stderr, 'Unexpected read-only Git diagnostic'
    stream = io.BytesIO(proc.stdout)
    blobs, records = {}, []
    for name in names:
        object_id, kind, length = stream.readline().decode('ascii').rstrip('\n').split(' ')
        assert kind == 'blob', name
        data = stream.read(int(length))
        assert len(data) == int(length) and stream.read(1) == b'\n', name
        blobs[name] = data
        records.append({'repository_path': f'{OLD_DIR}/{name}', 'git_blob': object_id,
                        'bytes': len(data), 'sha256': digest(data),
                        'immutable_url': f'https://github.com/Jacob-J-Thomas/GraphGoblin/blob/{H}/{OLD_DIR}/{name}'})
    assert stream.read() == b''
    return blobs, records


def original_packet(name: str, expected_manifest: str) -> tuple[list[dict], dict]:
    root = WORK / name
    raw = (root / 'MANIFEST.json').read_bytes()
    assert digest(raw) == expected_manifest, name
    manifest = json.loads(raw)
    entries = manifest['files']
    names = [entry['path'] for entry in entries]
    assert len(names) == len(set(names))
    actual = set()
    for path in root.rglob('*'):
        assert not path.is_symlink() and not (path.stat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT), str(path)
        if path.is_file():
            actual.add(path.relative_to(root).as_posix())
    assert actual == set(names) | {'MANIFEST.json', 'MANIFEST.sha256'}, name
    seal = (root / 'MANIFEST.sha256').read_bytes()
    assert seal.decode().split()[0] == expected_manifest, name
    records = []
    for entry in entries + [
        {'path': 'MANIFEST.json', 'bytes': len(raw), 'sha256': expected_manifest},
        {'path': 'MANIFEST.sha256', 'bytes': len(seal), 'sha256': digest(seal)},
    ]:
        safe_name(entry['path'])
        data = (root / entry['path']).read_bytes()
        assert len(data) == entry['bytes'] and digest(data) == entry['sha256'], f'{name}/{entry["path"]}'
        records.append({
            'original_work_path': f'work/{name}/{entry["path"]}',
            'packet': name, 'packet_path': entry['path'],
            'archive': ARCHIVE, 'member': f'{name}/{entry["path"]}',
            'bytes': entry['bytes'], 'sha256': entry['sha256'],
            'packet_manifest_sha256': expected_manifest,
            'seal_member': entry['path'] in ('MANIFEST.json', 'MANIFEST.sha256'),
            'disposition': 'Exact original bytes archived locally',
        })
    return records, {'packet': name, 'manifest_sha256': expected_manifest,
                     'manifest_entries': len(entries), 'archived_members_including_seals': len(records),
                     'uncompressed_bytes': sum(item['bytes'] for item in records),
                     'closed_original_inventory_verified': True, 'omitted_sealed_members': []}


def main() -> None:
    assert set(path.name for path in OUT.iterdir()) == {'build_staging.py'}, 'Output must be a fresh staging directory'
    all_records, packet_records = [], []
    for name, expected in ROOTS.items():
        records, packet = original_packet(name, expected)
        all_records.extend(records)
        packet_records.append(packet)
    assert len(all_records) == 1363
    # V2 raw incomplete observations are complete within the sealed V3 preparation.
    v2_raw = [entry for entry in all_records if entry['packet'] == 'qa606-review-fixes-execution-v3'
              and entry['packet_path'].startswith('prior-execution-v2/')]
    assert len(v2_raw) == 16

    archive_path = OUT / ARCHIVE
    with zipfile.ZipFile(archive_path, 'x', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for entry in all_records:
            data = (WORK / entry['packet'] / entry['packet_path']).read_bytes()
            info = zipfile.ZipInfo(entry['member'], date_time=(2026, 11, 30, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    assert archive_path.stat().st_size < LIMIT
    with zipfile.ZipFile(archive_path) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == len(set(archive.namelist())) == len(all_records)
        assert set(archive.namelist()) == {entry['member'] for entry in all_records}
        for entry in all_records:
            raw = archive.read(entry['member'])
            assert len(raw) == entry['bytes'] and digest(raw) == entry['sha256'], entry['member']

    # The previous QA is referenced only after reading its committed Git objects,
    # verifying the publication seal and every earlier sealed payload byte.
    publication_data, _ = committed_files(['publication-manifest.json'])
    assert digest(publication_data['publication-manifest.json']) == OLD_PUBLICATION
    publication = json.loads(publication_data['publication-manifest.json'])
    committed_names = [entry['path'] for entry in publication['files']] + ['publication-manifest.json']
    old, committed_records = committed_files(committed_names)
    for entry in publication['files']:
        data = old[entry['path']]
        assert len(data) == entry['bytes'] and digest(data) == entry['sha256'], entry['path']
    assert digest(old['qa-manifest-original.json']) == OLD_MANIFEST
    local_old = WORK / 'qa606-final-independent'
    original_manifest = json.loads(old['qa-manifest-original.json'])
    assert len(original_manifest['files']) == 519
    assert old['qa-manifest-original.json'] == (local_old / 'MANIFEST.json').read_bytes()
    prior_index = json.loads(old['archive-index.json'])
    expected_prior = {entry['path']: entry for entry in original_manifest['files']}
    expected_prior.update({
        'MANIFEST.json': {'path': 'MANIFEST.json', 'bytes': len(old['qa-manifest-original.json']), 'sha256': OLD_MANIFEST},
        'MANIFEST.sha256': {'path': 'MANIFEST.sha256', 'bytes': (local_old / 'MANIFEST.sha256').stat().st_size,
                            'sha256': digest((local_old / 'MANIFEST.sha256').read_bytes())},
    })
    assert len(prior_index) == 521 and {entry['path'] for entry in prior_index} == set(expected_prior)
    prior_records = []
    prior_zip = io.BytesIO(old['independent-originals.zip'])
    with zipfile.ZipFile(prior_zip) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == len(set(archive.namelist())) == 521
        assert set(archive.namelist()) == set(expected_prior)
        for entry in prior_index:
            safe_name(entry['path'])
            expected = expected_prior[entry['path']]
            assert entry['bytes'] == expected['bytes'] and entry['sha256'] == expected['sha256']
            data = archive.read(entry['path'])
            assert len(data) == entry['bytes'] and digest(data) == entry['sha256']
            assert data == (local_old / entry['path']).read_bytes(), entry['path']
            prior_records.append({
                'original_work_path': f'work/qa606-final-independent/{entry["path"]}',
                'packet': 'qa606-final-independent', 'packet_path': entry['path'],
                'repository_archive': f'{OLD_DIR}/independent-originals.zip',
                'immutable_archive_url': f'https://github.com/Jacob-J-Thomas/GraphGoblin/blob/{H}/{OLD_DIR}/independent-originals.zip',
                'committed_at': H, 'member': entry['path'],
                'bytes': entry['bytes'], 'sha256': entry['sha256'],
                'packet_manifest_sha256': OLD_MANIFEST,
                'disposition': 'Exact bytes verified in already committed archive; immutable link retained',
            })

    (OUT / 'report-original.md.txt').write_bytes((WORK / 'qa606-fixes-final-v4/report.md.txt').read_bytes())
    (OUT / 'qa-final-manifest-original.json').write_bytes((WORK / 'qa606-fixes-final-v4/MANIFEST.json').read_bytes())
    (OUT / '.gitattributes').write_bytes(b'*.zip -text\n*.md.txt -text\n')
    write_json('packet-inventory.json', {
        'scope': 'Eight complete sealed F1-F3 addendum packets, with original seal members',
        'packets': packet_records, 'original_sealed_entries': 1347,
        'original_seal_members': 16, 'total_local_archive_members': len(all_records),
        'omitted_sealed_members': [],
        'V2_incomplete_raw_receipts': {'containing_packet': 'qa606-review-fixes-execution-v3',
                                     'prefix': 'prior-execution-v2/', 'members': len(v2_raw)},
        'exclusions_already_in_input_seals': [
            'Live authentication files, their values and their content hashes were never sealed and are not read or packaged.',
            'Live private runtime-home contents, dependency-tree payloads, executables and temporary process fixtures were not sealed as payloads and are not packaged.',
            'Previously sealed source excerpts, source fixture blobs, full lock/config, generated-metadata originals, dependency inventories/proofs and raw observations are retained unchanged.',
        ],
    })
    write_json('prior-qa-linkage.json', {
        'commit': H, 'repository_packet': OLD_DIR,
        'immutable_packet_url': f'https://github.com/Jacob-J-Thomas/GraphGoblin/tree/{H}/{OLD_DIR}',
        'original_source': '2b55114b0c06061693efd18638c7e7a745e23088',
        'original_target': '4bc0e7aa8f042d3e2642653ab47328414e76f076',
        'original_manifest_sha256': OLD_MANIFEST, 'publication_manifest_sha256': OLD_PUBLICATION,
        'committed_files_verified': committed_records,
        'original_manifest_entries': 519, 'archived_members_including_seals_verified': 521,
        'all_archived_members_compared_to_local_original_seal_and_bytes': True,
        'archive_sha256': digest(old['independent-originals.zip']),
        'archive_bytes': len(old['independent-originals.zip']),
        'new_copy_of_old_archive_created': False,
    })
    archive_hash = digest(archive_path.read_bytes())
    write_json('archive-index.json', {
        'candidate': C, 'pre_fix_head': H, 'target': T,
        'local_archives': [{'path': ARCHIVE, 'bytes': archive_path.stat().st_size,
                            'sha256': archive_hash, 'members': len(all_records),
                            'less_than_50_MiB': True}],
        'local_originals': all_records, 'previously_committed_originals': prior_records,
        'originals_mapped': len(all_records) + len(prior_records),
        'omitted_sealed_originals': [],
    })
    (OUT / 'README.md').write_text(f'''# #606 independent F1–F3 review-fix evidence (publication draft)

The [unaltered independent report](report-original.md.txt) records all 21 focused controls meeting their frozen expectations on candidate `{C}`, compared with pre-fix `{H}` and target `{T}`. This is a bounded addendum to the earlier QA. It does not establish a later integrated source, required CI, merge, deployment or owner acceptance.

F1 reproduces the old hardcoded 87 assertion failing after the actual checker succeeds on a valid 88-ADR inventory; the same corrected maintained-test bytes pass with 87 and 88. F2 verifies a true equal-count duplicate omission and its repaired neighbor through the actual checker, plus the selected maintained case. F3 reproduces the old direct Node silent skip through a genuine Windows junction and verifies the corrected positive/negative CLI and inert imports. Actual public pnpm alias behavior was measured separately and was correct at both heads. Four selected maintained-test invocations ran: one expected old failure and three candidate passes; this is not the full nine-case maintained suite.

The [originals ZIP]({ARCHIVE}) retains every byte of all eight sealed addendum packets, including the frozen plan, preparation V1–V4, V2 incomplete raw receipts, V3 incomplete result, transport proposal, executed V4 protocol/raw results and final 618-entry adjudication. All 1,363 members, including 16 original seal members, were read back and verified. The [archive index](archive-index.json) maps every original path and SHA-256 to its exact member. The [packet inventory](packet-inventory.json) binds all eight original seals. Duplicate material is preserved in each original location.

The earlier 519-entry QA and its 521 archived members are [already committed at the immutable pre-fix head](https://github.com/Jacob-J-Thomas/GraphGoblin/tree/{H}/{OLD_DIR}). [Linkage proof](prior-qa-linkage.json) verifies the committed publication blobs, every prior archive member, the original seal and exact local original bytes. Those originals are linked without creating another archive copy. Their old source/target bindings remain unchanged.

All earlier limitations remain explicit. Windows V1–V5 aggregate attempts remain incomplete; the subsequent six aggregate/CI controls qualify only their Ubuntu/Bash venue and old source tuple. The initial HTTP 422, first hosted timeout-identity guard failure and skipped mistyped-branch run remain preserved in the earlier packet. Windows aggregate qualification and frozen Q06 whole-package lint/Vitest/V8 coverage/build were not independently completed by this worker. Current required CI and any subsequent integration need root's separate disposition.

The initial addendum preparation was blocked before execution for inherited-environment preservation. V2 stopped before a test result on an unexpected private Vitest auth-file creation. V3 stopped when the intended selected test was skipped. Both remain incomplete originals. V4 used the separately admitted supported before-baseline token fixture and minimal CMD transport correction; neither earlier result was relabeled. No auth file, value or content hash is included. Live home contents and dependency-tree payloads remain excluded as in the input seals; sealed fixture/source blobs, lock/config, metadata and evidence are all retained.

All 21 V4 guards and owned closure passed: 115 Job processes accounted for, active processes and owned handles zero, and all 25 case junctions released. The native venue was released at 2026-11-30T13:59:31.186874Z. Conservative cumulative charge was 153.141 of 1,200 seconds. This static publication staging ran no Node, pnpm, setup, build, test, fixture or native probe and made no product, Git, branch or external write. Formal scans consumed by this worker remain zero; the recorded PR count was one of three, with current review/audit gates managed by root.

This folder is reviewable staging only. Root must independently verify it before any publication or integration. The exact original report and all sealed source packets remain unchanged.
''', encoding='utf-8', newline='\n')
    # Reverify original seals and content after packaging; no evidence source is changed.
    for name, expected in ROOTS.items():
        original_packet(name, expected)
    validation = {
        'state': 'PREPARED_STATIC_PUBLICATION_STAGING_ONLY', 'candidate': C, 'pre_fix_head': H, 'target': T,
        'local_archive_members_verified': len(all_records), 'earlier_committed_archive_members_verified': len(prior_records),
        'original_roots_verified_before_and_after': len(ROOTS), 'all_input_seals_unchanged': True,
        'closed_original_inventories': True, 'local_archive_crc_and_each_member_hash_verified': True,
        'archive_bytes': archive_path.stat().st_size, 'archive_sha256': archive_hash,
        'all_local_archives_strictly_below_50_MiB': True,
        'auth_files_values_or_hashes_read': False, 'live_home_or_dependency_payloads_read': False,
        'sealed_source_metadata_and_lock_preserved': True, 'omitted_sealed_originals': [],
        'git_operations': 'Read-only cat-file --batch on immutable H to verify prior publication objects; inherited environment retained',
        'product_changes': False, 'commit_push_dispatch': False, 'Node_pnpm_test_native_probe_execution': False,
        'writes_confined_to': str(OUT), 'formal_scans': 0,
    }
    write_json('staging-validation.json', validation)
    entries = []
    for path in sorted(OUT.iterdir()):
        assert path.is_file(), path.name
        raw = path.read_bytes()
        entries.append({'path': path.name, 'bytes': len(raw), 'sha256': digest(raw)})
    write_json('MANIFEST.json', {'scope': 'Closed static publication staging; complete exact addendum originals and verified immutable prior-QA linkage',
                                 'candidate': C, 'pre_fix_head': H, 'target': T, 'files': entries})
    manifest_hash = digest((OUT / 'MANIFEST.json').read_bytes())
    (OUT / 'MANIFEST.sha256').write_text(f'{manifest_hash}  MANIFEST.json\n', encoding='ascii', newline='\n')
    assert {path.name for path in OUT.iterdir()} == {entry['path'] for entry in entries} | {'MANIFEST.json', 'MANIFEST.sha256'}
    print(json.dumps({'manifest': manifest_hash, 'staged_files_excluding_seals': len(entries),
                      'archive_members': len(all_records), 'linked_prior_members': len(prior_records),
                      'archive_bytes': archive_path.stat().st_size, 'archive_sha256': archive_hash}, indent=2))


if __name__ == '__main__':
    main()
