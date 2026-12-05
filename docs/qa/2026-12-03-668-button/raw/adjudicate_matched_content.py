"""Preserve raw comparison; qualify fixture deltas using independent Edge text measurements."""
import copy
import hashlib
import json
from pathlib import Path
HERE = Path(__file__).resolve().parent
ROOT = Path('D:/ggq-20261130-implementation/qa668-resume-20261203-v8')
MEASURE = Path('D:/ggq-20261130-implementation/qa668-id-measurement-tabular-20261203')
load = lambda p: json.loads(Path(p).read_bytes())
sha = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
raw = load(HERE / 'paired-adjudication.json')
baseline = load(ROOT / 'baseline/measurements/geometry.json')
candidate = load(ROOT / 'candidate/measurements/geometry.json')
measure = load(MEASURE / 'measurement.json')
closure = load(MEASURE / 'result.json')
assert closure['exitCode'] == 0 and not closure['errors'] and closure['parentNativeRestored']
assert closure['finalJobAccounting']['active'] == closure['jobsRemaining'] == closure['handlesRemaining'] == 0
assert closure['measurementObservedSeconds'] <= 10
model = measure['models'][0]
assert model['family'] == '"QA-Geist"' and model['size'] == 13
assert model['baseline']['computedFontVariantNumeric'] == 'tabular-nums'
assert model['baseline']['fontLoaded'] and model['candidate']['fontLoaded']
delta = model['baseline']['width'] - model['candidate']['width']
assert model['equalContentControl']['width'] == model['baseline']['width']
expected_failures = {('waiting/wide-light', 'Pause', 'focus')}
for state in ['paused/wide-light', 'paused/wide-dark']:
    for name in ['Resume', 'Cancel run', 'Replay...']:
        for part in ['box', 'parent', 'anchor']:
            expected_failures.add((state, name, part))
assert {(v['state'], v['name'], v['part']) for v in raw['failures']} == expected_failures
assert len(raw['failures']) == len(expected_failures) == 19
adjusted_before = copy.deepcopy(baseline)
adjusted_after = copy.deepcopy(candidate)
proofs = []
for state in ['paused/wide-light', 'paused/wide-dark']:
    for name in ['Resume', 'Cancel run', 'Replay...']:
        a = baseline[state]['controls'][name]
        b = candidate[state]['controls'][name]
        assert a['fit'] and b['fit']
        assert a['parent']['width'] == model['baseline']['width']
        assert b['parent']['width'] == model['candidate']['width']
        assert b['box']['left'] - a['box']['left'] == delta
        assert a['box']['width'] == b['box']['width'] and a['box']['height'] == b['box']['height']
        assert a['box']['left'] - a['parent']['left'] == b['box']['left'] - b['parent']['left']
        adjusted = adjusted_after[state]['controls'][name]
        for edge in ['left', 'right']:
            adjusted['box'][edge] -= delta
        for part in ['parent', 'anchor']:
            adjusted[part]['left'] -= delta
            adjusted[part]['width'] += delta
        proofs.append({'state': state, 'control': name, 'beforeDescriptionWidth': a['parent']['width'],
                       'afterDescriptionWidth': b['parent']['width'], 'observedLeftDelta': b['box']['left'] - a['box']['left'],
                       'independentlyMeasuredContentDelta': delta, 'relativeButtonPositionUnchanged': True,
                       'buttonSizeUnchanged': True, 'residualDifferencePx': abs(b['box']['left'] - a['box']['left'] - delta)})
settled = baseline['waiting/wide-light']['controls']['Resume']['focus']
for name in ['Resume', 'Cancel run', 'Replay...', 'Load older', 'Full thread JSON']:
    assert baseline['waiting/wide-light']['controls'][name]['focus'] == settled
assert candidate['waiting/wide-light']['controls']['Pause']['focus'] == settled
adjusted_before['waiting/wide-light']['controls']['Pause']['focus'] = settled
remaining = []
comparisons = []
max_delta = 0
for state, old in adjusted_before.items():
    new = adjusted_after[state]
    assert set(old['controls']) == set(new['controls'])
    for name, a in old['controls'].items():
        b = new['controls'][name]
        row = {'state': state, 'control': name, 'parts': {}}
        for part in ['box', 'parent', 'anchor']:
            x, y = a[part], b[part]
            assert (x is None) == (y is None)
            differences = {} if x is None else {edge: abs(x[edge] - y[edge]) for edge in ['left', 'top', 'right', 'bottom', 'width', 'height']}
            row['parts'][part] = differences
            for edge, difference in differences.items():
                max_delta = max(max_delta, difference)
                if difference > .5:
                    remaining.append({'state': state, 'control': name, 'part': part, 'edge': edge, 'difference': difference})
        for field in ['text', 'focus', 'font', 'lines', 'type', 'disabled', 'ariaDisabled']:
            if a[field] != b[field]:
                remaining.append({'state': state, 'control': name, 'field': field})
        comparisons.append(row)
assert not remaining, remaining
result = {'status': 'PASS_WITH_EXPLICIT_MATCHED_CONTENT_AND_SETTLED_FOCUS_ADJUDICATION',
    'candidate': raw['pairedSourceCandidate'], 'target': raw['target'], 'rawComparatorVerdict': 'FAIL_PRESERVED',
    'rawComparatorSha256': sha(HERE / 'paired-adjudication.json'), 'rawDifferenceRecords': 19,
    'independentMeasurement': {'measurement': str(MEASURE / 'measurement.json'), 'measurementSha256': sha(MEASURE / 'measurement.json'),
        'closureSha256': sha(MEASURE / 'result.json'), 'actualEdgeVersion': measure['actualBrowserVersion'],
        'sourceFontVariantRule': 'apps/web/src/index.css:25 font-variant-numeric: tabular-nums',
        'fontSizePx': 13, 'fontWeight': 400, 'font': 'Geist', 'contentWidthDelta': delta,
        'baselineContentWidth': model['baseline']['width'], 'candidateContentWidth': model['candidate']['width'],
        'sameContentControlDelta': model['baseline']['width'] - model['equalContentControl']['width'],
        'observedWorkSeconds': closure['measurementObservedSeconds'], 'wholeSeconds': closure['elapsedSeconds'], 'finalActiveJobs': 0},
    'contentProofs': proofs, 'commonContentReference': model['baseline']['label'],
    'derivation': 'For only the six paused-wide button instances, translate x by the independently measured description-width difference; parent/anchor right edges remain fixed. No original data or product DOM was rewritten.',
    'settledFocusProof': {'state': 'waiting/wide-light', 'earlyMeasurement': 'Pause before Timeline event controls appeared',
        'retainedSettledMeasurement': 'Resume immediately after Pause, plus four matching later controls',
        'candidatePauseExactMatch': True, 'settledFocus': settled},
    'states': 45, 'pairedVisits': 90, 'controlInstancesPerBuild': len(comparisons),
    'toleranceCssPx': .5, 'maximumQualifiedGeometryDifferencePx': max_delta, 'remainingDifferences': remaining,
    'comparisons': comparisons, 'originalEvidenceUnmodified': True,
    'notASecondServedProductRun': True,
    'qualificationBasis': 'Existing paired served-product geometry plus independent same-content Edge text measurement and retained settled DOM focus measurements'}
with (HERE / 'matched-content-adjudication.json').open('x', encoding='utf-8') as stream:
    json.dump(result, stream, indent=2)
    stream.write('\n')
print(json.dumps({k: result[k] for k in ['status', 'states', 'pairedVisits', 'controlInstancesPerBuild', 'maximumQualifiedGeometryDifferencePx', 'rawDifferenceRecords']}))
