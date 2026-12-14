"""Advisory comparison of independently graded journey controls.

This never runs a subject, authenticates evidence or awards an acceptance verdict.
Supply the freshly generated design and a complete grade for every control.
"""

_STATUSES = ('pass', 'fail', 'unknown', 'manual')


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _rows(value, label):
    _require(isinstance(value, list) and all(isinstance(r, dict) for r in value),
             f'Expected a list of objects for {label}')
    return value


def _key(row):
    scenario, line = row.get('scenario'), row.get('line')
    _require(_text(scenario) and type(line) is int and line > 0, 'Expected scenario and one-based line')
    return f'{scenario}:{line}'


def _index(rows, expected, label):
    result = {}
    for row in _rows(rows, label):
        key = _key(row)
        _require(key in expected and key not in result, f'Unexpected or duplicate {label} line {key}')
        result[key] = row
    _require(result.keys() == expected.keys(), f'Incomplete {label} line coverage')
    return result


def _outline(design):
    # designJourney numbers checks in THEN order. Only explicit human
    # markers omit the generated check. Proposed reviews retain a check.
    _require(isinstance(design, dict), 'Expected journey design')
    lines, checks = {}, []
    for item in _rows(design.get('success_path'), 'success_path'):
        scenario, intent, outcomes = item.get('id'), item.get('requirement'), item.get('then')
        _require(_text(scenario) and _text(intent) and isinstance(outcomes, list)
                 and outcomes and all(map(_text, outcomes)), 'Invalid success scenario')
        evidence = item.get('evidence', [None] * len(outcomes))
        _require(isinstance(evidence, list) and len(evidence) == len(outcomes), 'Invalid evidence markers')
        for n, (text, marker) in enumerate(zip(outcomes, evidence), 1):
            key = f'{scenario}:{n}'
            _require(key not in lines and (marker is None or _text(marker)), 'Invalid or duplicate outcome')
            source = marker.split()[0] if marker else None
            lines[key] = source
            if source != 'human':
                checks.append((intent, text, source))
    actual = _rows(design.get('checks'), 'checks')
    _require(lines and len(checks) == len(actual), 'Incorrect number of frozen checks')
    for n, (row, (intent, text, source)) in enumerate(zip(actual, checks), 1):
        _require(row.get('id') == f'c{n}' and row.get('intent') == intent and row.get('then') == text
                 and row.get('expect') == text and row.get('role') == 'gating'
                 and row.get('evidence') == source, f'Frozen check c{n} does not match success path')
    plan = _index(design.get('evidence_plan'), lines, 'evidence_plan')
    for key, row in plan.items():
        source = row.get('source')
        _require(_text(source) and lines[key] in (None, source), f'Missing or conflicting evidence source for {key}')
    return {key: plan[key]['source'] in ('human', 'desktop') or
            plan[key].get('outstanding') == 'manual_review' for key in lines}


def _grade(rows, outline, label):
    grade = {}
    for key, row in _index(rows, outline, label).items():
        status = row.get('status')
        _require(status in _STATUSES and _text(row.get('reason')), f'Invalid {label} result for {key}')
        _require(not (outline[key] and status == 'pass'), f'{label} cannot approve manual line {key}')
        grade[key] = status
    return grade


def _counts(grade):
    return {status: list(grade.values()).count(status) for status in _STATUSES}


def audit(design, positive, negatives, trial=None):
    """Return control sensitivity and optional trial counts. Invalid inputs raise ValueError.

    A targeted unknown indicates loss of proof, not a demonstrated business failure.
    An incidental failure on another line never supplies that line's targeted control.
    """
    outline = _outline(design)
    baseline = _grade(positive, outline, 'positive')
    for key, manual in outline.items():
        _require(baseline[key] == ('manual' if manual else 'pass'), f'Invalid positive control for {key}')
    manual = [key for key in outline if outline[key]]
    automated = [key for key in outline if not outline[key]]
    controls, names, covered = [], set(), set()
    for case in _rows(negatives, 'negatives'):
        name, target = case.get('name'), _key(case)
        _require(_text(name) and name.strip() not in names, 'Invalid or duplicate control name')
        names.add(name.strip())
        _require(target in outline, f'Unknown control target {target}')
        result = _grade(case.get('checks'), outline, name)
        detected = baseline[target] == 'pass' and result[target] in ('fail', 'unknown')
        if detected:
            covered.add(target)
        controls.append(dict(name=name, target=target, before=baseline[target], after=result[target],
                             detected=detected, failed=[k for k in outline if result[k] == 'fail'],
                             unknown=[k for k in outline if result[k] == 'unknown']))
    failures = {r['target'] for r in controls if r['detected'] and r['after'] == 'fail'}
    missed = [r['name'] for r in controls if r['before'] == 'pass' and not r['detected']]
    return dict(advisory=True, counts=dict(lines=len(outline), automated=len(automated), manual=len(manual),
                mutations=len(controls), covered=len(covered), detected=sum(c['detected'] for c in controls)),
                unknown_only=[k for k in automated if k in covered and k not in failures], missed=missed,
                manual=manual, uncovered=[k for k in automated if k not in covered], controls=controls,
                positive=_counts(baseline), trial=None if trial is None else _counts(_grade(trial, outline, 'trial')))


if __name__ == '__main__':
    import json
    import sys
    try:
        report = audit(**json.load(sys.stdin))
        print(json.dumps(report, allow_nan=False))
    except (ValueError, TypeError, RecursionError):
        sys.exit('Invalid journey design, control grades or trial results.')
