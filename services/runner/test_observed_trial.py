"""End-to-end host transitions using the synthetic workshop projections."""
import copy
import unittest

from observed_inputs import BindingError
from observed_trial import ObservedTrial
from test_observed_inputs import workshop


def setup_trial(selected=1):
    plan = workshop(4, selected)
    templates = [workshop(i, selected)['template'] for i in range(1, 5)]
    del plan['record'], plan['template']
    observations = [[] for _ in templates]
    for row in reversed(plan.pop('receipts')):
        record = row.pop('record')
        del row['event_id'], row['sequence']
        observations[record - 1].append(row)
    observations[3].append(dict(channel='service', source='repairs', action='update',
                                actor='planner', success=True, fields={'ticket': 101 + selected, 'job': 'j1'}))
    return dict(plan, templates=templates), observations


def complete_trial(selected=1):
    plan, observations = setup_trial(selected)
    trial = ObservedTrial(**plan)
    trial.begin()
    for i, group in enumerate(observations):
        if i:
            trial.next_record()
        for row in group:
            trial.append(**row)
    return trial


class TrialTests(unittest.TestCase):
    def test_inputs_follow_observations_and_reads_are_scoped(self):
        for selected in range(2):
            plan, observations = setup_trial(selected)
            trial = ObservedTrial(**plan)
            self.assertEqual(trial.record, 0)
            self.assertEqual(trial.begin(), {'start': True})
            self.assertEqual(trial.previous(), [])
            self.assertEqual([trial.append(**row) for row in observations[0]], ['e1', 'e2', 'e3', 'e4'])
            self.assertEqual(trial.previous(), [])
            viewed = trial.current()
            approval = trial.next_record()
            self.assertEqual(approval['callback']['$event']['contains'][0], f'Ref O{selected} (M{selected})')
            self.assertEqual(trial.previous(), viewed)
            self.assertEqual(trial.current(), [])
            self.assertEqual(trial.append(**observations[1][0]), 'e5')
            self.assertEqual(trial.previous(), viewed)
            self.assertEqual(trial.current()[0]['record'], 2)
            self.assertEqual(trial.next_record()['recipient'], f'M{selected}')
            self.assertEqual(trial.append(**observations[2][0]), 'e6')
            self.assertEqual(trial.next_record(), {'row': {'id': 101 + selected, 'operation': 'j1'}})
            self.assertEqual(trial.append(**observations[3][0]), 'e7')
            projected = trial.projection()
            self.assertEqual(set(projected), {'key', 'initial', 'stages', 'discover', 'receipts'})
            self.assertEqual([r['sequence'] for r in projected['receipts']], list(range(1, 8)))
            self.assertEqual([r['record'] for r in projected['receipts']], [1, 1, 1, 1, 2, 3, 4])
            self.assertEqual(projected['receipts'], trial.previous() + trial.current())

    def test_missing_evidence_does_not_advance_or_discard_the_active_record(self):
        plan, observations = setup_trial()
        trial = ObservedTrial(**plan)
        trial.begin()
        for i in range(3):
            before = trial.projection()
            with self.assertRaises(BindingError):
                trial.next_record()
            self.assertEqual(trial.record, i + 1)
            self.assertEqual(trial.projection(), before)
            for row in observations[i]:
                trial.append(**row)
            trial.next_record()
        self.assertEqual(trial.record, 4)

    def test_contradictions_rejections_and_duplicate_attempts_cannot_be_retried_away(self):
        for patch in ({'success': False}, {'success': None}, {'actor': 'planner'},
                      {'fields': {'order': 'O0', 'revision': 1}}, {}):
            plan, observations = setup_trial()
            trial = ObservedTrial(**plan)
            trial.begin()
            for row in observations[0]:
                trial.append(**row)
            trial.next_record()
            trial.append(**dict(observations[1][0], **patch))
            trial.append(**observations[1][0])
            with self.subTest(patch=patch), self.assertRaises(BindingError):
                trial.next_record()
            self.assertEqual(trial.record, 2)
            self.assertEqual(len(trial.current()), 2)
            self.assertEqual(trial.projection()['receipts'][-2:], trial.current())

    def test_templates_inputs_and_receipts_are_owned_by_one_trial(self):
        plan, observations = setup_trial()
        trial = ObservedTrial(**plan)
        copy_of_plan = copy.deepcopy(plan)
        plan['templates'][1].clear()
        plan['stages'][0]['fields'].clear()
        plan['initial'][0].clear()
        plan['input_bindings'].clear()
        trial.begin()
        for row in observations[0]:
            trial.append(**row)
            row['fields'].clear()
        trial.current()[-1]['fields'].clear()
        projection = trial.projection()
        projection['initial'].clear()
        projection['receipts'].clear()
        projection['stages'][0].clear()
        self.assertEqual(trial.next_record()['callback']['$event']['contains'][0], 'Ref O1 (M1)')
        trial.previous()[0]['fields'].clear()
        trial.append(**observations[1][0])
        self.assertEqual(trial.next_record()['recipient'], 'M1')
        another = ObservedTrial(**copy_of_plan)
        another.begin()
        self.assertEqual(another.current(), [])
        with self.assertRaises(BindingError):
            another.next_record()

    def test_unexpected_attempt_blocks_even_a_literal_following_input(self):
        plan, observations = setup_trial()
        plan['templates'][1] = {'kind': 'review'}
        plan['input_bindings'] = [b for b in plan['input_bindings'] if b['record'] != 2]
        trial = ObservedTrial(**plan)
        trial.begin()
        for row in observations[0]:
            trial.append(**row)
        trial.append(**dict(observations[0][0], action='unexpected'))
        with self.assertRaises(BindingError):
            trial.next_record()
        self.assertEqual(trial.record, 1)
        self.assertEqual(trial.projection()['receipts'][-1]['action'], 'unexpected')

    def test_no_skipping_resetting_or_injecting_history(self):
        plan, observations = setup_trial()
        trial = ObservedTrial(**plan)
        with self.assertRaises(BindingError):
            trial.next_record()
        with self.assertRaises(BindingError):
            trial.append(**observations[0][0])
        with self.assertRaises(TypeError):
            ObservedTrial(**plan, receipts=observations[0])
        trial.begin()
        for key in ('event_id', 'record', 'sequence'):
            with self.assertRaises(TypeError):
                trial.append(**observations[0][0], **{key: 99})
        self.assertEqual(trial.current(), [])
        with self.assertRaises(BindingError):
            trial.begin()
        finished = complete_trial()
        with self.assertRaises(BindingError):
            finished.next_record()
        self.assertEqual(finished.record, 4)
        self.assertEqual(finished.append(**observations[3][0]), 'e8')
        self.assertEqual(len(finished.current()), 2)

    def test_invalid_inputs_fail_before_record_is_committed(self):
        plan, observations = setup_trial()
        plan['templates'][0]['unknown'] = '{{undeclared}}'
        trial = ObservedTrial(**plan)
        with self.assertRaises(BindingError):
            trial.begin()
        self.assertEqual(trial.record, 0)
        plan, observations = setup_trial()
        plan['templates'][1]['callback']['$event']['contains'] = []
        trial = ObservedTrial(**plan)
        trial.begin()
        for row in observations[0]:
            trial.append(**row)
        with self.assertRaises(BindingError):
            trial.next_record()
        self.assertEqual(trial.record, 1)
        plan['input_bindings'][0]['record'] = 9
        with self.assertRaises(BindingError):
            ObservedTrial(**plan)

    def test_malformed_or_raw_observation_invalidates_stream_without_exposing_it(self):
        plan, observations = setup_trial()
        for patch in ({'success': 1}, {'channel': 'candidate'}, {'fields': {'token': 'sensitive'}},
                      {'fields': {'job': 'from another route'}},
                      {'fields': {'part': {'raw': 'sensitive'}}}):
            trial = ObservedTrial(**plan)
            trial.begin()
            for row in observations[0]:
                trial.append(**row)
            with self.assertRaises(BindingError) as error:
                trial.append(**dict(observations[0][0], **patch))
            self.assertNotIn('sensitive', str(error.exception))
            with self.assertRaises(BindingError):
                trial.next_record()
            with self.assertRaises(BindingError):
                trial.projection()
            self.assertEqual(trial.record, 1)


if __name__ == '__main__':
    unittest.main()
