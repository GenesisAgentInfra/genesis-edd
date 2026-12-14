import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../skills/write-eval/assets/checks.py', import.meta.url));
const source = 'https://library.example/books/B4?edition=UK';

// Use the packaged CLI with actual reply records. Invalid links must fail,
// including when the same malformed string occurs on both sides.
function verify(t, cases) {
  const root = mkdtempSync(path.join(tmpdir(), 'edd-resource-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'replies'));
  const checks = cases.map(([actual, expected, , compare = 'resource_url'], i) => {
    const reply = { stdout: JSON.stringify({ url: actual }) };
    writeFileSync(path.join(root, 'replies', String(i + 1).padStart(4, '0') + '.json'), JSON.stringify(reply));
    const condition = Array.isArray(expected) ? { in: expected, compare } : { equals: expected, compare };
    return { id: 'link' + i, rule: { type: 'reply', record: i + 1, where: { 'stdout.json.url': condition } } };
  });
  const spec = path.join(root, 'checks.json');
  writeFileSync(spec, JSON.stringify({ checks }));
  execFileSync('python3', ['-IB', checker, '--checks', spec, '--evidence', root, '--out', root, '--rows', path.join(root, 'rows')]);
  const report = JSON.parse(readFileSync(path.join(root, 'nearmiss.json'))).checks;
  cases.forEach(([actual, , verdict], i) => {
    const { real, mutations } = report['link' + i];
    assert.equal(real, verdict, JSON.stringify(actual));
    if (real === 'pass') assert.ok(mutations.length && mutations.every((m) => m.got === m.expect));
  });
}

test('resource_url accepts mixed-case ASCII hosts and fragments while keeping paths, query and explicit ports', (t) => {
  const mixed = 'HTTPS://LiBRary.Example/books/B4?edition=UK#details';
  verify(t, [
    [mixed, source, 'pass'],
    [source, [source + '2', mixed], 'pass'],
    [source + '#top', source + '#edition?other=1', 'pass'],
    ['http://[2001:DB8::1]:8080/B4', 'http://[2001:db8::1]:8080/B4#part', 'pass'],
    [mixed, source, 'fail', 'exact'],
    [source.toLowerCase(), source, 'pass', 'casefold'],
    ...['http://library.example/books/B4?edition=UK', source.replace('B4', 'b4'),
      source.replace('UK', 'uk'), source + '&view=all', source.replace('?', '/?'),
      source.replace('example', 'example:443'), source.replace('example', 'example:8443'),
      source.replace('library.example', 'library.example.other.net'),
      'https://other.net/?ref=' + source, 'https://other.net/#' + source,
    ].map((url) => [url, source, 'fail']),
    ['https://library.example/B4?', 'https://library.example/B4', 'fail'],
    ['https://booK.example/B4', 'https://book.example/B4', 'fail'],
  ]);
});

test('resource_url rejects malformed authorities and control characters before URL parsing', (t) => {
  const invalid = ['https:///B4', '//library.example/B4', 'ftp://library.example/B4', 'https://[bad/B4',
    'https://[::1]other/B4', 'https://library.example\\@other.net/B4', 'https://name:pwd@library.example/B4',
    'https://@library.example/B4', ...['', '+42', '-1', 'abc', '65536', '0', '４４３'].map((p) => 'https://library.example:' + p + '/B4')];
  verify(t, [
    ...invalid.map((url) => [url, url, 'fail']),
    ...['\u0000' + source, source.replace('lib', 'li\nb'), source.replace('UK', 'U\tK'), source + '#ok\r',
      source + '#\u007f', source + '#\u202e'].map((url) => [url, source, 'fail']),
    [null, source, 'fail'],
  ]);
});
