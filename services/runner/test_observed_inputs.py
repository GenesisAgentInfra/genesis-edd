"""Synthetic, provider-side observations. No candidate or service access."""
import copy
import unittest

from observed_inputs import BindingError, bind_record


def stage(name, channel, source, action, record, fields, **options):
    actor = 'supervisor' if channel == 'interaction' else 'planner'
    return dict(name=name, channel=channel, source=source, action=action,
                record=record, fields=fields.split(), actor=actor, **options)


def binding(plan, record, path, field, source, kind='string'):
    origin = ('initial' if source is None else
              {k: plan[source][k] for k in ('record', 'channel', 'source', 'action')})
    return {'record': record, 'path': path, 'field': field, 'type': kind, 'from': origin}


def workshop(record=4, selected=1):
    plan = [
        stage('view', 'browser', 'parts', 'GET /catalog', 1,
              'part title machine ready', many=True),
        stage('plan', 'service', 'orders', 'post', 1,
              'part order revision instruction', many=True),
        stage('approve', 'interaction', 'orders', 'authorize', 2,
              'order revision', key='order'),
        stage('dispatch', 'service', 'factory', 'start', 3,
              'machine instruction job', key='machine'),
        stage('log', 'service', 'repairs', 'update', 4,
              'ticket job', key='job', existing='ticket'),
    ]
    inputs = [
        {'start': True},
        {'callback': {'$event': {'actor': 'supervisor', 'contains': [
            'Ref {{ order }} ({{machine}})', '{{title}} / {{title}}']}}},
        {'recipient': '{{machine}}', 'instruction': '{{instruction}}',
         'revision': '{{revision}}', 'ready': '{{ready}}'},
        {'row': {'id': '{{ticket}}', 'operation': '{{job}}'}},
    ]
    contains = ['callback', '$event', 'contains']
    bindings = [
        binding(plan, 2, contains + [0], 'order', 1),
        binding(plan, 2, contains + [0], 'machine', 0),
        binding(plan, 2, contains + [1], 'title', 0),
        binding(plan, 3, ['recipient'], 'machine', 0),
        binding(plan, 3, ['instruction'], 'instruction', 1),
        binding(plan, 3, ['revision'], 'revision', 2, 'integer'),
        binding(plan, 3, ['ready'], 'ready', 0, 'boolean'),
        binding(plan, 4, ['row', 'id'], 'ticket', None, 'integer'),
        binding(plan, 4, ['row', 'operation'], 'job', 3),
    ]
    receipts = []

    def observe(i, sequence, **fields):
        if plan[i]['record'] < record:
            route = {k: plan[i][k] for k in ('record', 'actor', 'channel', 'source', 'action')}
            receipts.append(dict(route, event_id='e' + str(sequence), sequence=sequence,
                                 success=True, fields=fields))

    for i in range(2):
        observe(0, 10 + i * 10, part=i, title='Wheel', machine=f'M{i}', ready=bool(i))
        observe(1, 15 + i * 10, part=i, order=f'O{i}', revision=i + 1, instruction=f'Cut {i}')
    observe(2, 30, order=f'O{selected}', revision=selected + 1)
    observe(3, 40, machine=f'M{selected}', instruction=f'Cut {selected}', job='j1')
    return dict(record=record, template=inputs[record - 1], input_bindings=bindings,
                key='part', initial=[{'part': selected, 'ticket': selected + 101}],
                stages=plan, receipts=receipts[::-1], discover=True, existing='ticket')


class ObservedInputsTest(unittest.TestCase):
    def test_only_current_input_is_bound_without_mutating_or_sharing_design(self):
        for i in range(2):
            for record in range(1, 5):
                case = workshop(record, i)
                original = copy.deepcopy(case)
                bound = bind_record(**case)
                if record == 1:
                    self.assertEqual(bound, {'start': True})
                elif record == 2:
                    event = bound['callback']['$event']
                    self.assertEqual(event['contains'], [f'Ref O{i} (M{i})', 'Wheel / Wheel'])
                    self.assertEqual(event['actor'], 'supervisor')
                    event['contains'].clear()
                elif record == 3:
                    self.assertEqual(bound, {'recipient': f'M{i}', 'instruction': f'Cut {i}',
                                             'revision': i + 1, 'ready': bool(i)})
                    self.assertIs(type(bound['revision']), int)
                    self.assertIs(type(bound['ready']), bool)
                else:
                    self.assertEqual(bound, {'row': {'id': i + 101, 'operation': 'j1'}})
                self.assertEqual(case, original)

    def test_single_discovery_can_supply_an_input_without_an_existing_id(self):
        case = workshop(2)
        case.update(initial=[], existing=None, receipts=case['receipts'][:2],
                    input_bindings=case['input_bindings'][:3])
        self.assertEqual(bind_record(**case)['callback']['$event']['contains'][0], 'Ref O1 (M1)')
        with self.assertRaises(BindingError):
            bind_record(**dict(case, discover=False))

    def test_snapshot_cannot_hide_a_duplicate_proposal_identity(self):
        for record in (2, 3, 4):
            case = workshop(record)
            row = next(r for r in case['receipts'] if r['event_id'] == 'e15')
            row['fields']['order'] = 'O1'
            with self.subTest(record=record), self.assertRaises(BindingError):
                bind_record(**case)

    def test_stage_existing_ids_are_unique_even_without_an_input_selector(self):
        case = workshop(1)
        case.update(existing=None, input_bindings=[])
        case['initial'].append({'part': 0, 'ticket': 102})
        with self.assertRaisesRegex(BindingError, 'ambiguous existing identity'):
            bind_record(**case)
        case['initial'][1]['ticket'] = '102'
        self.assertEqual(bind_record(**case), {'start': True})

    def test_unicode_blank_ids_are_rejected_and_nonblank_ids_are_preserved(self):
        case = workshop()
        action = next(r['fields'] for r in case['receipts'] if r['event_id'] == 'e40')
        for blank in ('\ufeff', '\u0085', '\u001c', ' \ufeff\u0085\u001f '):
            action['job'] = blank
            with self.subTest(blank=repr(blank)), self.assertRaises(BindingError):
                bind_record(**case)
        action['job'] = '\ufeffj1'
        self.assertEqual(bind_record(**case)['row']['operation'], '\ufeffj1')

    def test_reject_malformed_stages_incomplete_snapshot_and_untrusted_templates(self):
        for patch in ({'channel': 'service'}, {'record': 0}, {'many': 'yes'},
                      {'fields': ['part', 'part']}, {'key': 'missing'}):
            case = workshop(2)
            case['stages'][0].update(patch)
            with self.subTest(patch=patch), self.assertRaises(BindingError):
                bind_record(**case)
        case = workshop(2)
        case['initial'].append({'part': 0, 'machine': 'M0'})
        with self.assertRaises(BindingError):
            bind_record(**case)
        for extra in ({'{{machine}}': 'literal'}, {'x': float('inf')}, {'x': ('{{machine}}',)}):
            case = workshop(2)
            case['template'].update(extra)
            with self.subTest(extra=extra), self.assertRaises(BindingError):
                bind_record(**case)

    def test_only_the_independent_snapshot_can_establish_an_existing_id(self):
        for rows in ([], [{'part': 1}], [{'part': '1', 'ticket': 102}],
                     [{'part': 1, 'ticket': True}], [{'part': 1, 'ticket': '102'}],
                     [{'part': 1, 'ticket': 102, 'machine': 'M0'}],
                     [{'part': 1, 'ticket': 102}, {'part': 0, 'ticket': 101}],
                     [{'part': 1, 'ticket': 102}, {'part': 4, 'ticket': 102}],
                     [{'part': 1, 'ticket': 102}, {'part': 1, 'ticket': 102}]):
            case = workshop()
            case['initial'] = rows
            with self.subTest(rows=rows), self.assertRaises(BindingError):
                bind_record(**case)
        for index in (0, 1):
            case = workshop()
            case['initial'] = []
            case['stages'][index]['fields'].append('ticket')
            for row in case['receipts']:
                if row['source'] == case['stages'][index]['source'] and row['record'] == 1:
                    row['fields']['ticket'] = 102
            with self.assertRaises(BindingError):
                bind_record(**case)

    def test_wrong_actor_result_identity_or_order_cannot_supply_next_action(self):
        for event, patch in (
            ('e20', {'success': False}), ('e20', {'success': None}), ('e25', {'success': 1}),
            ('e25', {'channel': 'browser'}), ('e25', {'source': 'agent'}),
            ('e25', {'action': 'edit'}), ('e25', {'actor': 'supervisor'}),
            ('e25', {'record': True}), ('e25', {'event_id': 'e10'}),
            ('e25', {'sequence': 10}), ('e25', {'sequence': 19}), ('e25', {'sequence': 35}),
            ('e30', {'record': 3}), ('e30', {'actor': 'planner'}), ('e30', {'success': False}),
            ('e40', {'record': 4}), ('e40', {'sequence': 26}), ('e40', {'success': False}),
            ('e10', {'headers': {'token': 'sensitive'}}),
        ):
            case = workshop()
            row = next(r for r in case['receipts'] if r['event_id'] == event)
            row.update(patch)
            with self.subTest(event=event, patch=patch), self.assertRaises(BindingError) as error:
                bind_record(**case)
            self.assertNotIn('sensitive', str(error.exception))

    def test_exact_projection_and_version_including_types(self):
        for event, patch in (
            ('e20', {'part': True}), ('e20', {'part': 0}), ('e20', {'part': None}),
            ('e20', {'part': 2**53}), ('e20', {'machine': {}}), ('e20', {'ready': []}),
            ('e25', {'part': 0}), ('e25', {'part': '1'}), ('e25', {'revision': 1}),
            ('e30', {'order': 'O0', 'revision': 1}), ('e30', {'revision': 3}),
            ('e30', {'revision': '2'}), ('e30', {'extra': 'hidden'}),
            ('e40', {'machine': 'M0'}), ('e40', {'job': ' '}), ('e40', {'instruction': 'Cut 1 '}),
        ):
            case = workshop()
            row = next(r for r in case['receipts'] if r['event_id'] == event)
            row['fields'].update(patch)
            with self.subTest(event=event, patch=patch), self.assertRaises(BindingError):
                bind_record(**case)
        case = workshop(selected=0)
        case['receipts'][1]['fields']['revision'] = True
        with self.assertRaises(BindingError):
            bind_record(**case)

    def test_missing_extra_or_changed_receipts_cannot_be_hidden(self):
        for index in range(4):
            case = workshop()
            row = case['receipts'].pop(index)
            with self.assertRaises(BindingError):
                bind_record(**case)
            case['receipts'].append(row)
            duplicate = copy.deepcopy(row)
            duplicate.update(event_id='extra', sequence=row['sequence'] + 1)
            if 'revision' in duplicate['fields']:
                duplicate['fields']['revision'] += 1
            case['receipts'].append(duplicate)
            with self.assertRaises(BindingError):
                bind_record(**case)

    def test_source_path_and_type_are_explicit_and_immutable(self):
        for patch in (
            {'record': 1}, {'type': 'boolean'}, {'type': 'object'}, {'field': 'unknown'},
            {'path': ['arbitrary']}, {'path': ['callback', '$event', 'actor']},
            {'path': ['callback', '$event', 'contains', False]}, {'from': 'initial'},
            {'from': {'channel': 'service', 'source': 'orders', 'action': 'edit', 'record': 1}},
            {'from': {'channel': 'browser', 'source': 'orders', 'action': 'post', 'record': 1}},
            {'from': {'channel': 'interaction', 'source': 'orders', 'action': 'authorize', 'record': 2}},
            {'expression': 'value'},
        ):
            case = workshop(2)
            case['input_bindings'][0].update(patch)
            with self.subTest(patch=patch), self.assertRaises(BindingError):
                bind_record(**case)
        case = workshop(2)
        case['input_bindings'] *= 2
        with self.assertRaises(BindingError):
            bind_record(**case)

    def test_no_dynamic_keys_credentials_controls_urls_or_recursive_substitution(self):
        for key in ('{{title}}', 'command', 'argv', 'headers', 'apiKey', 'action_id', 'url',
                    'resourcePath', 'credential', 'approve', 'actor', 'private_key', 'constructor'):
            case = workshop(3)
            case['template'][key] = case['template'].pop('recipient')
            case['input_bindings'][3]['path'] = [key]
            with self.subTest(key=key), self.assertRaises(BindingError):
                bind_record(**case)
        for text in ('{{unknown}}', '{{machine}} {{unknown}}', '{{item.id}}', '{{{machine}}}', '{{machine',
                     '/page/{{machine}}', 'https://host/{{machine}}', 'page/{{machine}}'):
            case = workshop(3)
            case['template']['recipient'] = text
            with self.subTest(text=text), self.assertRaises(BindingError):
                bind_record(**case)
        case = workshop(3)
        case['template']['revision'] = 'Version {{revision}}'
        with self.assertRaises(BindingError):
            bind_record(**case)
        case = workshop(2)
        case['receipts'][1]['fields']['title'] = '{{machine}}'
        with self.assertRaises(BindingError):
            bind_record(**case)


if __name__ == '__main__':
    unittest.main()
