"""Synthetic controls for the advisory journey audit."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

from journey_audit import audit


def _result(scenario, line, status):
    return dict(scenario=scenario, line=line, status=status, reason='Test evidence')


def _example():
    return dict(
        design=dict(
            success_path=[dict(id='a', requirement='R', then=['first', 'second', 'third'],
                               evidence=['reply value', 'human', None]),
                          dict(id='b', requirement='R', then=['last'])],
            checks=[dict(id='c1', intent='R', then='first', expect='first', role='gating', evidence='reply'),
                    dict(id='c2', intent='R', then='third', expect='third', role='gating'),
                    dict(id='c3', intent='R', then='last', expect='last', role='gating')],
            evidence_plan=[dict(scenario='a', line=1, source='reply'),
                           dict(scenario='a', line=2, source='human'),
                           dict(scenario='a', line=3, source='desktop', outstanding='manual_review'),
                           dict(scenario='b', line=1, source='runner')]),
        positive=[_result('a', 1, 'pass'), _result('a', 2, 'manual'), _result('a', 3, 'manual'),
                  _result('b', 1, 'pass')],
        negatives=[dict(name='changed value', scenario='a', line=1, checks=[
            _result('b', 1, 'fail'), _result('a', 2, 'unknown'), _result('a', 3, 'manual'),
            _result('a', 1, 'fail')])])


class AuditTest(unittest.TestCase):
    def test_targeted_changes_only(self):
        case = _example()
        report = audit(**case)
        self.assertTrue(report['advisory'])
        self.assertEqual(report['manual'], ['a:2','a:3'])
        self.assertEqual(report['counts'], dict(lines=4, automated=2, manual=2, mutations=1, covered=1, detected=1))
        self.assertEqual(report['uncovered'], ['b:1'])
        self.assertEqual(report['controls'][0]['failed'], ['a:1','b:1'])
        self.assertEqual(report['controls'][0]['unknown'], ['a:2'])
        self.assertIsNone(report['trial'])
        case['negatives'][0]['checks'][-1]['status'] = 'pass'
        self.assertEqual(audit(**case)['uncovered'], ['a:1','b:1'])
        self.assertEqual(audit(**case)['missed'], ['changed value'])
        case['negatives'][0]['checks'][-1]['status'] = 'unknown'
        self.assertEqual(audit(**case)['uncovered'], ['b:1'])
        self.assertEqual(audit(**case)['unknown_only'], ['a:1'])

    def test_counts_distinct_from_trial(self):
        case = _example()
        case['trial'] = case['negatives'][0]['checks']
        case['negatives'] += [dict(case['negatives'][0], name='second change'),
                              dict(case['negatives'][0], name='missing evidence', line=2)]
        report = audit(**case)
        self.assertEqual(report['counts']['detected'], 2)
        self.assertEqual(report['counts']['covered'], 1)
        self.assertEqual(report['trial'], {'pass':0, 'fail':2, 'unknown':1, 'manual':1})
        self.assertEqual(report['positive']['pass'], 2)
        self.assertFalse(report['controls'][-1]['detected'])

    def test_frozen_mapping_is_strict(self):
        for mutate in [
            lambda d: d['checks'][0].update(then='rewritten'),
            lambda d: d['checks'][1].update(id='c1'),
            lambda d: d['success_path'].append(d['success_path'][0]),
            lambda d: d['evidence_plan'].pop(),
            lambda d: d['evidence_plan'][2].update(line=1),
            lambda d: d['evidence_plan'][1].update(source='reply'),
            lambda d: d['evidence_plan'][2].update(source=None),
        ]:
            case = _example()
            mutate(case['design'])
            with self.assertRaises(ValueError):
                audit(**case)

    def test_reject_incomplete_or_invalid_grades(self):
        for mutate in [
            lambda c: c['positive'][0].update(line=True),
            lambda c: c['positive'][0].update(status='unknown'),
            lambda c: c['positive'][1].update(status='pass'),
            lambda c: c['positive'][2].update(status='pass'),
            lambda c: c['positive'][3].update(status='manual'),
            lambda c: c['negatives'][0].update(name=' '),
            lambda c: c['negatives'][0].update(scenario='other'),
            lambda c: c['negatives'].append(dict(c['negatives'][0], line=2)),
            lambda c: c['negatives'][0]['checks'][0].update(reason=''),
            lambda c: c['negatives'][0]['checks'].pop(),
            lambda c: c['negatives'][0]['checks'][0].update(status='skipped'),
            lambda c: c['negatives'][0]['checks'][2].update(status='pass'),
            lambda c: c.update(trial=[]),
            lambda c: c.update(trial=c['positive']+[c['positive'][0]]),
            lambda c: c.update(trial=[*c['positive'][:2], _result('a', 3, 'pass'), c['positive'][3]]),
        ]:
            case = _example()
            mutate(case)
            with self.assertRaises(ValueError):
                audit(**case)

    def test_cli(self):
        def run(body):
            return subprocess.run([sys.executable,'-I','-B',str(Path(__file__).with_name('journey_audit.py'))],
                                  input=body, text=True, capture_output=True)
        ok = run(json.dumps(_example()))
        self.assertEqual(ok.returncode, 0)
        self.assertEqual(json.loads(ok.stdout), audit(**_example()))
        bad = _example()
        bad['negatives'][0]['checks'][0].update(scenario='private-sentinel')
        for body in ['private-sentinel', 'null', '{"private-sentinel":1}', json.dumps(bad)]:
            result = run(body)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, '')
            self.assertNotIn('private-sentinel', result.stderr)
            self.assertNotIn('Traceback', result.stderr)
