import assert from 'node:assert/strict';
import test from 'node:test';
import { arrange, human, naturalKey, pathCandidates } from '../public/lib.js';
import { hostOk } from '../server/auth.js';
import { cleanPath, decodeName, encodePath } from '../server/paths.js';

const E = (name, kind = 'f', size = 0) => ({ name, kind, size, mtime: 0, key: naturalKey(name) });
test('natural order, directories first, hidden filtered', () => {
  const v = arrange([E('img10.png'), E('img9.png'), E('z', 'd'), E('.x'), E('Água.txt'), E('b.txt'), E('a.pyc')]);
  assert.deepEqual(v.map((e) => e.name), ['z', 'Água.txt', 'b.txt', 'img9.png', 'img10.png']);
});
test('reverse keeps directories first', () => {
  assert.deepEqual(arrange([E('a'), E('b'), E('d', 'd')], { reverse: true }).map((e) => e.name), ['d', 'b', 'a']);
});
test('non-UTF-8 names survive the round trip', () => {
  const b = Buffer.from([0x2f, 0x63, 0x61, 0xe7, 0xe3, 0x6f]);
  assert.deepEqual(encodePath(decodeName(b)), b);
  assert.equal(encodePath('/ação'), '/ação');
});
test('paths', () => {
  assert.equal(cleanPath('/a/../b/'), '/b');
  assert.throws(() => cleanPath('a'));
  assert.throws(() => cleanPath('/a\0'));
  assert.throws(() => cleanPath(null));
});
test('host check', () => {
  assert.ok(hostOk('localhost:9000') && hostOk('127.0.0.1:1') && hostOk('[::1]:1'));
  assert.ok(!hostOk('evil.com') && !hostOk('localhost.evil.com') && !hostOk(undefined));
});
test('human', () => { assert.equal(human(1536), '1.50 K'); assert.equal(human(12), '12 B'); });
test('pasted paths', () => {
  const c = (t) => pathCandidates(t, '/cwd', '/home/me');
  assert.deepEqual(c(' /a/b/ \n'), ['/a/b']);
  assert.deepEqual(c('~/x'), ['/home/me/x']);
  assert.deepEqual(c('../y'), ['/y']);
  assert.deepEqual(c(''), []);
  assert.ok(c('"/a b"').includes('/a b'));
  assert.ok(c('/a\\ b').includes('/a b'));
  assert.ok(c('file:///a%20b').includes('/a b'));
  assert.ok(c('me@srv:/a/b').includes('/a/b'));
  assert.deepEqual(c('/a/f.py:12:3'), ['/a/f.py:12:3', '/a/f.py']);
});
