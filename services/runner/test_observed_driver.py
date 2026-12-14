"""Synthetic observer captures and replays, with no external service access."""
from copy import deepcopy
import json
import unittest
from unittest.mock import Mock

from observed_driver import check_delivery, drive_trial
from observed_inputs import BindingError
from test_selection_flow import demo_trial, finish_selection, run_selection


class DriverTests(unittest.TestCase):
    def test_one_click_and_no_dispatch_during_independent_replay(self):
        for item in ('B4', 'B7'):
            click = Mock(return_value=item)
            report = run_selection(click)
            reference = finish_selection(demo_trial(), item)
            self.assertEqual(report['bound'], reference['bound'])
            self.assertEqual(report['projection'], reference['projection'])
            self.assertTrue(report['advisory'])
            self.assertIsNone(report['verdict'])
            batches = json.loads(json.dumps(report['observations']))
            self.assertEqual([b['record'] for b in batches], [1, 2, 3, 4])
            self.assertEqual([b['inputs'][0] for b in batches[1:]], report['bound'])
            original = demo_trial()
            replay = check_delivery(original, batches)
            self.assertEqual(replay, dict(projection=reference['projection'], advisory=True, verdict=None))
            self.assertEqual(original.record, 1)
            self.assertFalse(original.current())
            click.assert_called_once_with()

    def test_only_trusted_delivery_and_event_observations_count(self):
        reference = run_selection('B7')
        batches = deepcopy(reference['observations'])
        order = []

        def invoke(record, data):
            order.append(('invoke', record))
            data.clear()
            return {'success': False, 'record': 999, 'inputs': ['invented']}

        def drain(record):
            order.append(('drain', record))
            return batches[record - 1]

        trial = demo_trial().replay_plan()
        result = drive_trial(trial, invoke, drain)
        batches[0]['events'].clear()
        self.assertEqual(result['observations'], reference['observations'])
        self.assertEqual(result['projection'], reference['projection'])
        self.assertEqual(order, [(step, n) for n in range(1, 5) for step in ('invoke', 'drain')])
        with self.assertRaises(BindingError):
            drive_trial(trial, invoke, drain)
        self.assertEqual(len(order), 8)

    def test_mismatch_or_partial_batch_stops_before_any_further_call(self):
        baseline = run_selection('B4')['observations']
        for index, patch in (
            (0, {'complete': False}), (0, {'inputs': []}), (0, {'events': []}),
            (0, {'record': True}), (0, {'complete': 1}), (0, {'record': 2}),
            (1, {'inputs': [{'item': 'B7'}]}), (1, {'events': baseline[0]['events']}),
            (2, {'inputs': baseline[2]['inputs'] * 2}), (2, {'events': baseline[2]['events'] * 2}),
            (2, {'events': [dict(baseline[2]['events'][0], success=False)]}),
            (2, {'events': [dict(baseline[2]['events'][0], sequence=9)]}),
            (2, {'events': [dict(baseline[2]['events'][0], actor='planner')]}),
            (3, {'events': baseline[3]['events'] * 2}), (3, {'inputs': []}),
        ):
            stream = deepcopy(baseline)
            stream[index].update(patch)
            invoked = []
            trial = demo_trial().replay_plan()
            with self.subTest(index=index, patch=patch), self.assertRaises(BindingError):
                drive_trial(trial, lambda n, data: invoked.append(n), lambda n: stream[n - 1])
            self.assertEqual(invoked, list(range(1, index + 2)))
            self.assertEqual(trial.record, index + 1)

    def test_exact_approval_envelope_and_json_types(self):
        baseline = run_selection('B7')['observations']
        event = baseline[2]['inputs'][0]['$event']
        worker = baseline[3]['inputs'][0]
        for index, changed in (
            (2, {'$event': dict(event, actor='private')}),
            (2, {'$event': dict(event, contains=event['contains'][::-1])}),
            (2, {'$event': dict(event, contains=tuple(event['contains']))}),
            (2, {'$event': dict(event, contains='Book B7')}),
            (2, {'$event': event, 'extra': 1}),
            (3, dict(worker, ticket='31')), (3, dict(worker, revision=True)),
            (3, dict(worker, revision=1.0)), (3, dict(worker, ticket=14)),
        ):
            stream = deepcopy(baseline)
            stream[index]['inputs'] = [changed]
            with self.subTest(index=index, changed=changed), self.assertRaises(BindingError) as error:
                check_delivery(demo_trial(), stream)
            self.assertNotIn('private', str(error.exception))

    def test_replay_rejects_incomplete_duplicates_and_different_final_state(self):
        baseline = run_selection('B7')['observations']
        for stream in (baseline[:-1], baseline + baseline[:1], baseline[::-1],
                       baseline[:1] + baseline[:1] + baseline[2:]):
            with self.assertRaises(BindingError):
                check_delivery(demo_trial(), stream)
        wrong = finish_selection(demo_trial(), 'B7')['wrong']['receipts'][-1]['fields']
        for index, patch in (
            (0, {'fields': {'item': 'B4'}}),
            (2, {'fields': dict(baseline[2]['events'][0]['fields'], revision=2)}),
            (3, {'fields': wrong}), (3, {'success': False}), (3, {'success': None}),
        ):
            stream = deepcopy(baseline)
            stream[index]['events'][0].update(patch)
            with self.subTest(index=index, patch=patch), self.assertRaises(BindingError):
                check_delivery(demo_trial(), stream)

    def test_invoke_failure_cannot_be_retried_on_the_same_trial(self):
        invoke = Mock(side_effect=RuntimeError('transport interrupted'))
        drain = Mock()
        trial = demo_trial().replay_plan()
        with self.assertRaises(RuntimeError):
            drive_trial(trial, invoke, drain)
        with self.assertRaises(BindingError):
            drive_trial(trial, invoke, drain)
        invoke.assert_called_once()
        drain.assert_not_called()


if __name__ == '__main__':
    unittest.main()
