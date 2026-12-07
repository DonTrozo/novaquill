import test from 'node:test';
import assert from 'node:assert/strict';
import { recordEdit } from '../src/lib/editHistory.ts';
test('records edits in chronological order across tools', () => {
 let history = { past: [], future: [] };
 for (const value of ['empty', 'text', 'signature']) history = recordEdit(history, value, null);
 assert.deepEqual(history.past.map(entry => entry.value), ['empty', 'text', 'signature']);
});
test('a continuous gesture retains its original snapshot', () => {
 let history = recordEdit({ past: [], future: [] }, 'before', 1);
 history = recordEdit(history, 'during', 1);
 assert.deepEqual(history.past.map(entry => entry.value), ['before']);
 history = recordEdit(history, 'after', 2);
 assert.equal(history.past.length, 2);
});
test('new edits invalidate redo and history is bounded', () => {
 let history = recordEdit({ past: [], future: ['redo'] }, 0, null);
 assert.deepEqual(history.future, []);
 for (let i = 1; i <= 110; i++) history = recordEdit(history, i, null);
 assert.equal(history.past.length, 100);
});
