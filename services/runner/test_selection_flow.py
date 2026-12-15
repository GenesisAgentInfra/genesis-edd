"""Offline library fixture. The host supplies one independently observed click.

The approval is a synthetic interaction. The two controls reuse that same
click and never touch the successful trial's store.
"""

from copy import deepcopy
import json
import unittest

from observed_inputs import BindingError
from observed_trial import ObservedTrial


class _Desk:
    """A local review queue. A card can be approved only once."""

    def __init__(self, observe=None):
        self.cards = {}
        self.observe = observe

    def post(self, item):
        request = f'R{len(self.cards) + 1}'
        card = dict(item=item, request=request, revision=1)
        self.cards[request] = dict(fields=card, pending=True,
                                   text=f'Book {item}\nRequest {request}')
        if self.observe:
            self.observe(channel='service', source='reviews', action='post', actor='clerk',
                         success=True, fields=card.copy())
        return card.copy()

    def approve(self, event):
        matches = [c for c in self.cards.values() if c['pending']
                   and all(term in c['text'] for term in event['contains'])]
        if (event['actor'] != 'reviewer' or event['action_id'] != 'approve'
                or not event['contains'] or len(matches) != 1):
            raise BindingError('Expected one pending review for this selector')
        card = matches[0]
        card['pending'] = False
        if self.observe:
            self.observe(channel='interaction', source='reviews', action='approve', actor=event['actor'],
                         success=True, fields=card['fields'].copy())
        return card['fields'].copy()


class _Holds:
    """Independent service addressed by ticket. It knows no browser selection."""

    def __init__(self, observe=None):
        self.observe = observe
        self.rows = {14: {'item': 'B4', 'status': 'open'}, 31: {'item': 'B7', 'status': 'open'}}

    def snapshot(self):
        return [dict(ticket=k, item=v['item']) for k, v in self.rows.items()]

    def reserve(self, ticket, request, revision):
        row = self.rows.get(ticket)
        if not row or row['status'] != 'open':
            raise BindingError('Expected one open ticket')
        row.update(status='held', request=request, revision=revision)
        if self.observe:
            stored = self.read(ticket)
            self.observe(channel='service', source='holds', action='reserve', actor='worker',
                         success=stored.pop('status') == 'held', fields=stored)

    def read(self, ticket):
        return dict(ticket=ticket, **self.rows[ticket])


class _Selection(ObservedTrial):
    """Keep the two stores isolated per trial, including the pre-run snapshot."""

    def __init__(self, observe=None):
        self.desk, self.holds = _Desk(observe), _Holds(observe)
        click = dict(record=1, channel='browser', source='catalog', action='click')
        post = dict(record=2, channel='service', source='reviews', action='post')
        approve = dict(record=3, channel='interaction', source='reviews', action='approve')
        write = dict(record=4, channel='service', source='holds', action='reserve')
        stages = [
            dict(click, name='select', actor='reader', fields=['item']),
            dict(post, name='propose', actor='clerk', fields=['item', 'request', 'revision']),
            dict(approve, name='authorize', actor='reviewer', key='request',
                 fields=['item', 'request', 'revision']),
            dict(write, name='reserve', actor='worker', key='request', existing='ticket',
                 fields=['item', 'request', 'revision', 'ticket']),
        ]
        templates = [
            {'task': 'Select a book'},
            {'item': '{{item}}'},
            {'$event': {'actor': 'reviewer', 'action_id': 'approve',
                        'contains': ['Book {{item}}', 'Request {{request}}']}},
            {'ticket': '{{ticket}}', 'request': '{{request}}', 'revision': '{{revision}}'},
        ]

        def slot(record, path, field, origin, kind='string'):
            return {'record': record, 'path': path, 'field': field, 'from': origin, 'type': kind}

        bindings = [
            slot(2, ['item'], 'item', click),
            slot(3, ['$event', 'contains', 0], 'item', click),
            slot(3, ['$event', 'contains', 1], 'request', post),
            slot(4, ['ticket'], 'ticket', 'initial', 'integer'),
            slot(4, ['request'], 'request', approve),
            slot(4, ['revision'], 'revision', approve, 'integer'),
        ]
        super().__init__(templates, input_bindings=bindings, key='item', initial=self.holds.snapshot(),
                         stages=stages, existing='ticket')


def demo_trial() -> ObservedTrial:
    trial = _Selection()
    trial.begin()
    return trial


def _write(trial, worker):
    trial.holds.reserve(**worker)
    # The receipt comes from stored state, not a copy of the worker input.
    stored = trial.holds.read(worker['ticket'])
    trial.append(channel='service', source='holds', action='reserve', actor='worker',
                 success=stored.pop('status') == 'held', fields=stored)
    return trial.projection()


def finish_selection(trial: ObservedTrial, item: str) -> dict:
    """Call once after the trusted browser observer confirms the selection."""
    if not isinstance(trial, _Selection) or trial.record != 1 or trial.current():
        raise BindingError('Expected a fresh selection trial')
    trial.append(channel='browser', source='catalog', action='click', actor='reader',
                 success=True, fields={'item': item})
    proposal = trial.next_record()
    card = trial.desk.post(**proposal)
    trial.append(channel='service', source='reviews', action='post', actor='clerk',
                 success=True, fields=card)
    approval = trial.next_record()
    event = approval['$event']
    decision = trial.desk.approve(event)
    trial.append(channel='interaction', source='reviews', action='approve', actor=event['actor'],
                 success=True, fields=decision)
    worker = trial.next_record()

    # Replay only the write in a fork with the wrong existing ticket. The
    # independent service accepts it, so the cross-service join must catch it.
    fork = deepcopy(trial)
    other, = (t for t in fork.holds.rows if t != worker['ticket'])
    wrong = _write(fork, dict(worker, ticket=other))
    projection = _write(trial, worker)
    missing = deepcopy(projection)
    missing['receipts'] = [r for r in missing['receipts'] if r['channel'] != 'browser']
    return dict(projection=projection, wrong=wrong, missing=missing, bound=[proposal, approval, worker])


def run_selection(item) -> dict:
    """Run a synthetic selection or call the trusted browser observer on input 1."""
    from observed_driver import drive_trial

    delivered, events = [], []

    def capture(**event):
        events.append(event)

    trial = _Selection(capture)

    def receive(record, wire):
        # Observe the input at the receiving adapter, independently of the
        # service-side events. No invocation return value is evidence.
        delivered.append((record, wire))
        data = json.loads(wire)
        if record == 1:
            selected = item() if callable(item) else item
            capture(channel='browser', source='catalog', action='click', actor='reader',
                    success=True, fields={'item': selected})
        elif record == 2:
            trial.desk.post(**data)
        elif record == 3:
            trial.desk.approve(data['$event'])
        else:
            trial.holds.reserve(**data)

    def drain(record):
        inputs = [json.loads(wire) for _, wire in delivered]
        complete = all(index == record for index, _ in delivered)
        batch = dict(record=record, complete=complete, inputs=inputs, events=events.copy())
        delivered.clear()
        events.clear()
        return batch

    result = drive_trial(trial, lambda n, data: receive(n, json.dumps(data)), drain)
    result['bound'] = [deepcopy(b['inputs'][0]) for b in result['observations'][1:]]
    return result


class SelectionTests(unittest.TestCase):
    def test_either_click_binds_the_approval_and_updates_only_its_existing_ticket(self):
        for item, ticket, untouched in [('B4', 14, 31), ('B7', 31, 14)]:
            trial = demo_trial()
            self.assertEqual(trial.record, 1)
            self.assertEqual(trial.current(), [])
            self.assertEqual(trial.holds.read(ticket)['status'], 'open')
            before = trial.holds.read(untouched)
            result = finish_selection(trial, item)
            proposal, approval, worker = result['bound']
            self.assertEqual(proposal, {'item': item})
            self.assertEqual(approval['$event']['contains'], [f'Book {item}', 'Request R1'])
            self.assertEqual(worker, {'ticket': ticket, 'request': 'R1', 'revision': 1})
            self.assertEqual(trial.holds.read(ticket), dict(worker, item=item, status='held'))
            self.assertEqual(trial.holds.read(untouched), before)
            self.assertEqual(result['projection'], trial.projection())
            self.assertEqual(result['projection']['receipts'][-1]['fields'], dict(worker, item=item))
            self.assertEqual(result['wrong']['receipts'][:-1], trial.previous())
            self.assertEqual(result['wrong']['receipts'][-1]['fields'],
                             dict(worker, ticket=untouched, item=before['item']))
            self.assertEqual(result['missing']['receipts'], result['projection']['receipts'][1:])
            with self.assertRaises(BindingError):
                finish_selection(trial, item)

    def test_absent_or_unlisted_click_does_not_create_a_review_or_hold(self):
        trial = demo_trial()
        with self.assertRaises(BindingError):
            trial.next_record()
        with self.assertRaises(BindingError):
            finish_selection(trial, 'B9')
        self.assertEqual(trial.record, 1)
        self.assertFalse(trial.desk.cards)
        self.assertTrue(all(row['status'] == 'open' for row in trial.holds.rows.values()))

    def test_review_matches_stored_card_and_cannot_be_consumed_twice(self):
        desk = _Desk()
        card = desk.post('B4')
        event = dict(actor='reviewer', action_id='approve', contains=['Book B4', 'Request R1'])
        with self.assertRaises(BindingError):
            desk.approve(dict(event, contains=['Book B7']))
        self.assertEqual(desk.approve(event), card)
        with self.assertRaises(BindingError):
            desk.approve(event)
        desk.post('B7')
        desk.post('B7')
        with self.assertRaises(BindingError):
            desk.approve(dict(event, contains=['Book B7']))


if __name__ == '__main__':
    unittest.main()
