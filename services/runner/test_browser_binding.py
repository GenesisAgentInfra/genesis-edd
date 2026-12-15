"""No subject, accounts or websites. The test runner supplies both observations."""
from copy import deepcopy
import unittest

from browser_binding import BrowserBinding
from observed_inputs import BindingError
from test_browser_journey import FIRST, ALTERNATE, SITE, _visit


def fixture():
    src = dict(channel='browser', record=1, source='library', action='GET /list')
    plans = [dict(**src, name='read', actor='reader', fields=['title']),
             dict(channel='service', record=2, source='loans', action='hold',
                  actor='worker', fields=['title', 'ticket'], existing='ticket', name='hold')]
    rows = [dict(**link, fields={'title': title}) for link, title in [(FIRST, 'A'), (ALTERNATE, 'B')]]
    plan = dict(key='title', initial=[dict(title='A', ticket=101), dict(title='B', ticket=102)],
                stages=plans, rows=rows, existing='ticket')
    case = dict(desktop=True, instruction='{"task":"Choose"}\n{"title":"{{title}}","ticket":"{{ticket}}"}',
                stages=[dict(record=1, needs=[dict(interface='browser', origin=SITE, service='library', route='GET /list')])])
    bindings = [{'record': 2, 'path': [key], 'field': key, 'type': kind, 'from': origin}
                for key, kind, origin in [('title', 'string', src), ('ticket', 'integer', 'initial')]]
    design = dict(design_version=1, draft=False, records=2, journey_case=case, input_bindings=bindings,
                  input_plan=[dict(status='observation_required'), dict(status='initial_required')])
    return design, plan


class TestBrowserBinding(unittest.TestCase):
    def test_selected_subject_controls_the_actual_input(self):
        for link, title, ticket in [(FIRST, 'A', 101), (ALTERNATE, 'B', 102)]:
            design, plan = fixture()
            binding = BrowserBinding(design, **plan)
            plan['rows'][0]['fields']['title'] = 'Z'
            trial = binding.trial
            self.assertEqual(trial.begin(), {'task': 'Choose'})
            binding.observe(_visit(link), actor='reader', error=None, truncated=False)
            self.assertEqual(trial.next_record(), dict(title=title, ticket=ticket))
            trial.append(channel='service', source='loans', action='hold', actor='worker',
                         fields=dict(title=title, ticket=ticket), success=True)
            self.assertEqual(len(trial.checked_projection()['receipts']), 2)

    def test_wrong_row_and_missing_choice_block_downstream(self):
        for events in [_visit(FIRST), []]:
            design, plan = fixture()
            plan['initial'].pop(0)
            binding = BrowserBinding(design, **plan)
            binding.trial.begin()
            with self.assertRaises(ValueError):
                binding.observe(events, actor='reader', error=None, truncated=False)
                binding.trial.next_record()
            with self.assertRaises(ValueError):
                binding.observe(_visit(ALTERNATE), actor='reader', error=None, truncated=False)

    def test_rejects_origin_drift_duplicate_binding_and_unresolved_non_inputs(self):
        for edit in [lambda d,p: d.update(draft=True),
                     lambda d,p: p['rows'][0].update(detail='https://elsewhere.example.test/detail'),
                     lambda d,p: p['rows'][0].update(listing=SITE+'/other'),
                     lambda d,p: p['rows'].append(deepcopy(p['rows'][0])),
                     lambda d,p: d['journey_case'].update(lookups=[dict(body='{{title}}')]),
                     lambda d,p: d['input_plan'][0].update(status='unsupported'),
                     lambda d,p: d['journey_case'].update(instruction='{"a":1,"a":2}\n{}')]:
            design, plan = fixture()
            edit(design, plan)
            with self.assertRaises(BindingError):
                BrowserBinding(design, **plan)


if __name__ == '__main__':
    unittest.main()
