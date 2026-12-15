"""Bounded, synthetic event streams only."""
import unittest

from browser_selection import select_link


ORIGIN = 'https://public.example.test'
LIST = ORIGIN + '/list'
DETAIL = ORIGIN + '/entry'
LINK = ORIGIN + '/author'


def _event(kind, url, **fields):
    return dict(kind=kind, url=url, tab='a', at=1, **fields)


def _document(url, text, anchors, gesture):
    return [_event('request', url, userGesture=gesture),
            _event('response', url, status=200),
            _event('navigation', url, mode='document'),
            _event('snapshot', url, text=text, anchors=anchors)]


def _events(gesture=False):
    return [*_document(LIST, 'Results', [DETAIL], False),
            _event('activation', LIST, reason='anchorClick', destination=DETAIL),
            *_document(DETAIL, 'Full text', [LINK], gesture)]


def _choose(events, anchor=LINK):
    return select_link(events, listing=LIST, detail=DETAIL, anchor=anchor)


class SelectionTest(unittest.TestCase):
    def test_separates_gesture_from_anchor_activation(self):
        for gesture in (False, True):
            events = _events(gesture)
            proof = _choose(events)
            self.assertIs(proof['userGesture'], gesture)
            self.assertEqual(proof['tab'], 'a')
            self.assertEqual(proof['mode'], 'document')
            self.assertEqual(proof['status'], 200)
            self.assertEqual(proof['statusUrl'], DETAIL)
            self.assertEqual(proof['activation'], events[4])
            self.assertEqual(proof['listing'], events[3])
            self.assertEqual(proof['detail'], events[-1])
            proof['detail']['anchors'].clear()
            self.assertEqual(events[-1]['anchors'], [LINK])

    def test_same_document_requires_activation_and_new_render(self):
        events = _events()[:5] + [_event('navigation', DETAIL, mode='sameDocument'), _events()[-1]]
        proof = _choose(events)
        self.assertIsNone(proof['userGesture'])
        self.assertEqual(proof['statusUrl'], LIST)
        self.assertEqual(proof['mode'], 'sameDocument')
        with self.assertRaises(ValueError):
            _choose(events[:4] + events[5:])
        events[-1]['text'] = 'Results'
        with self.assertRaises(ValueError):
            _choose(events)
        external = 'https://another.example.test/entry'
        events[3]['anchors'] = [external]
        events[4]['destination'] = events[5]['url'] = events[-1]['url'] = external
        events[-1]['text'] = 'Other text'
        with self.assertRaises(ValueError):
            select_link(events, listing=LIST, detail=external)

    def test_only_same_tab_can_supply_a_step(self):
        for i in range(len(_events())):
            with self.subTest(index=i):
                events = _events()
                events[i]['tab'] = 'b'
                with self.assertRaises(ValueError):
                    _choose(events)
                with self.assertRaises(ValueError):
                    _choose(events[:i] + events[i+1:])

    def test_extra_samples_and_an_unrelated_tab(self):
        events = _events()
        events.insert(4, dict(events[3], tab='b'))
        events.insert(7, dict(events[3], text='Loading'))
        events.append(dict(events[-1], text='Final text'))
        self.assertEqual(_choose(events)['detail']['text'], 'Final text')
        events[-1]['anchors'] = []
        with self.assertRaises(ValueError):
            _choose(events)
        self.assertEqual(_choose(events, anchor=None)['detail']['anchors'], [])

    def test_non_success_and_malformed_values(self):
        for i, changes in [(1, dict(status=404)), (1, dict(status=304)), (6, dict(status=503)),
                           (6, dict(status=204)), (6, dict(status=200.0)), (7, dict(mode='initial')),
                           (4, dict(reason='scriptInitiated')), (4, dict(destination=LINK)),
                           (5, dict(userGesture=1)), (5, dict(url=LINK)), (8, dict(text='  ')),
                           (3, dict(anchors=DETAIL)), (3, dict(anchors=[])), (8, dict(url=LINK)),
                           (8, dict(at=float('nan'))), (8, dict(at=0)), (8, dict(extra=True))]:
            with self.subTest(index=i, changes=changes):
                events = _events()
                events[i].update(changes)
                with self.assertRaises(ValueError):
                    _choose(events)

    def test_stale_or_ambiguous_sequences(self):
        events = _events()
        for stream in [events * 2, events + [dict(events[4], tab='b')],
                       events[:4] + [dict(events[3], anchors=[])] + events[4:],
                       events[:5] + _document(LINK, 'Other page', [], False) + events[5:],
                       events[:6] + [events[5]] + events[6:],
                       events[:6] + [events[7], events[6], events[8]], events * 30]:
            with self.assertRaises(ValueError):
                _choose(stream)


if __name__ == '__main__':
    unittest.main()
