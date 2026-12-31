import assert from 'node:assert/strict';
import test from 'node:test';
import { cutMarks, inkPath, mergeComments, noteBy, restOld, rowsOf, threadsOf, underline } from '../web/marks.mjs';

const rect = (left, right, top, bottom) => ({ left, right, top, bottom });

test('pieces of one line of print become one row, in reading order', () => {
  const rows = rowsOf([rect(20, 60, 140, 160), rect(120, 340, 100, 120), rect(60, 60, 140, 160), rect(60, 90, 142, 160)], { left: 20, top: 100 });
  assert.deepEqual(rows, [{ l: 100, r: 320, top: 0, foot: 20 }, { l: 0, r: 70, top: 40, foot: 60 }]);
});

test('one stroke underlines rows whose ends meet and never leaves the words', () => {
  const rows = [{ l: 60, r: 320, top: 0, foot: 20 }, { l: 0, r: 320, top: 34, foot: 54 }, { l: 0, r: 200, top: 68, foot: 88 }];
  const strokes = underline(rows);
  assert.equal(strokes.length, 1);
  assert.deepEqual(strokes[0][0], [60, 22.5]);
  assert.deepEqual(strokes[0].at(-1), [200, 90.5]);
  assert.ok(strokes[0].every(([x]) => x >= -7 && x <= 327));
});

test('the pen lifts when the next row is too far away, so nothing unmarked is underlined', () => {
  const strokes = underline([{ l: 200, r: 320, top: 0, foot: 20 }, { l: 0, r: 40, top: 34, foot: 54 }]);
  assert.equal(strokes.length, 2);
  assert.ok(strokes[1].every(([x]) => x <= 40));
  assert.deepEqual(underline([]), []);
  assert.doesNotMatch(strokes.map((stroke) => inkPath(stroke)).join(''), /NaN/);
});

test('replies follow their head however deep, and a thread that lost its head keeps every word', () => {
  const notes = [{ id: 9, reply_to: 4 }, { id: 4, reply_to: 2 }, { id: 2, reply_to: null }, { id: 7, reply_to: 5 }, { id: 8, reply_to: 7 }];
  assert.deepEqual(threadsOf(notes).map(({ id, notes: all }) => [id, all.map((note) => note.id)]), [[2, [2, 4, 9]], [7, [7, 8]]]);
  assert.equal(threadsOf([{ id: 1, reply_to: 2 }, { id: 2, reply_to: 1 }]).flatMap(({ notes: all }) => all).length, 2);
});

test('merging goes by id: the same words written twice stay twice, deleted ones stay gone', () => {
  const twice = [{ id: 16, content: '好' }, { id: 17, content: '好' }];
  assert.deepEqual(mergeComments(twice, twice), twice);
  assert.deepEqual(mergeComments(twice.slice(0, 1), twice.slice(1)), twice);
  assert.deepEqual(mergeComments([{ id: 16, content: '好' }], [{ id: 16, content: '好呀' }, { id: 17, content: '好' }], new Set([17])), [{ id: 16, content: '好呀' }]);
});

test('where underlines overlap, the shared words belong to both', () => {
  assert.deepEqual(cutMarks(10, [{ id: 1, start: 2, end: 6 }, { id: 2, start: 4, end: 8 }]), [
    { start: 0, end: 2, ids: [] }, { start: 2, end: 4, ids: [1] }, { start: 4, end: 6, ids: [1, 2] }, { start: 6, end: 8, ids: [2] }, { start: 8, end: 10, ids: [] },
  ]);
  assert.deepEqual(cutMarks(5, []), [{ start: 0, end: 5, ids: [] }]);
});

test('old writing starts at its line, stops before the next one and stays on the page', () => {
  const [first, second, last] = restOld([{ id: 3, top: 640 }, { id: 1, top: 100 }, { id: 2, top: 130 }, { id: 4, top: 260 }], { line: 33, page: 660 });
  assert.deepEqual(first, { ids: [1, 2], top: 100, high: 154 });
  assert.deepEqual(second.ids, [4]);
  assert.ok(last.top + last.high <= 660 && last.high >= 99);
});

test('every name a note was ever signed with reads as the person who wrote it', () => {
  const residents = new Map([['claude-code', 'Claude'], ['gpt', 'Milo']]);
  assert.deepEqual(['human', 'vv', '', null, 'ai', 'cc', 'claude-code', 'gpt', 'milo', '小鱼'].map((from) => noteBy(from, 'vv', residents)), ['vv', 'vv', 'vv', 'vv', 'Claude', 'Claude', 'Claude', 'Milo', 'Milo', '小鱼']);
});
