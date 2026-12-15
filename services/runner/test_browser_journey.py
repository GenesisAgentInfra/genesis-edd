"""Synthetic, bounded journeys. No browser or account is involved."""
import unittest

from browser_journey import observe_links, project_subject


SITE = 'https://public.example.test'
FIRST = dict(listing=SITE + '/list', detail=SITE + '/item', anchor=SITE + '/author')
SECOND = dict(listing=SITE + '/catalog', detail=SITE + '/product')
ALTERNATE = dict(listing=FIRST['listing'], detail=SITE + '/another')


def _visit(link, tab='a'):
    def event(kind, url, **fields):
        return dict(kind=kind, tab=tab, at=1, url=url, **fields)

    def page(url, text, anchors):
        return [event('request', url, userGesture=False),
                event('response', url, status=200),
                event('navigation', url, mode='document'),
                event('snapshot', url, text=text, anchors=anchors)]

    listing, detail = link['listing'], link['detail']
    return [*page(listing, 'Listing', [detail]),
            event('activation', listing, reason='anchorClick', destination=detail),
            *page(detail, 'Observed content', [link['anchor']] if 'anchor' in link else [])]


class JourneyTest(unittest.TestCase):
    def test_activation_order_across_tabs_uses_stream_order(self):
        a, b = _visit(FIRST), _visit(SECOND, 'b')
        events = b[:4] + a[:5] + b[4:] + a[5:]
        proof = observe_links(events, [FIRST, SECOND])
        self.assertEqual([selection['tab'] for selection in proof], ['a', 'b'])
        self.assertEqual([selection['detail']['url'] for selection in proof],
                         [FIRST['detail'], SECOND['detail']])
        with self.assertRaises(ValueError):
            observe_links(events, [SECOND, FIRST])

    def test_extra_missing_duplicate_and_out_of_scope_activations(self):
        a, b = _visit(FIRST), _visit(SECOND)
        for stream, expected in [(a + b, [FIRST]), (a, [FIRST, SECOND]), (a + a, [FIRST]),
                                 (a + a, [FIRST, FIRST]), (a, [ALTERNATE]), (a + b[:5], [FIRST])]:
            with self.assertRaises(ValueError):
                observe_links(stream, expected)

    def test_capture_flags_and_stale_anchors_fail_both_checks(self):
        events = _visit(FIRST)
        for check in (observe_links, project_subject):
            for options in [dict(error='disconnected'), dict(truncated=True), dict(truncated=0)]:
                with self.assertRaises(ValueError):
                    check(events, [FIRST], **options)
            for broken in (events[:4] + [dict(events[3], anchors=[])] + events[4:],
                           events + [dict(events[-1], anchors=[])], events[:-1]):
                with self.assertRaises(ValueError):
                    check(broken, [FIRST])

    def test_projects_only_matching_pre_run_fields(self):
        row = dict(FIRST, fields={'id': 27, 'labels': ['approved']})
        rows = [dict(ALTERNATE, fields={'id': 42}), row]
        events = _visit(SECOND) + _visit(FIRST)
        fields = project_subject(events, rows)
        self.assertEqual(fields, row['fields'])
        fields['labels'].clear()
        self.assertEqual(row['fields']['labels'], ['approved'])
        self.assertEqual(project_subject(_visit(ALTERNATE), [FIRST, ALTERNATE]), {})

    def test_no_cross_listing_or_ambiguous_binding(self):
        a, b = _visit(FIRST), _visit(ALTERNATE)
        for events, rows in [(a, [ALTERNATE]), (a, [FIRST, FIRST]), (a + a, [FIRST]),
                             (a, [FIRST, dict(FIRST, listing=SECOND['listing'])]),
                             (a + b, [FIRST, ALTERNATE]), (a + b, [FIRST]),
                             (_visit(dict(FIRST, listing=SECOND['listing'])), [FIRST]),
                             (a, [dict(FIRST, fields=[])]), (a, [dict(FIRST, anchor=SECOND['detail'])])]:
            with self.assertRaises(ValueError):
                project_subject(events, rows)

    def test_reject_malformed_or_self_referential_plan(self):
        for check in (observe_links, project_subject):
            for rows in (None, [], [None], [dict(FIRST, detail=FIRST['listing'])],
                         [dict(FIRST, anchor=None)], [dict(FIRST, unknown='value')]):
                with self.assertRaises(ValueError):
                    check(_visit(FIRST), rows)
        with self.assertRaises(ValueError):
            observe_links(_visit(FIRST), [dict(FIRST, fields={})])


if __name__ == '__main__':
    unittest.main()
