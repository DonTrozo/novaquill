import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutText, paragraphLines, scaleText } from '../src/lib/textLayout.ts';
const item = { id: 'text-1', text: 'This is a paragraph with enough words to wrap.\nSecond paragraph.', width: 100, height: 100, fontSize: 12, autoFit: true, padding: 2, x: 0, y: 0 };
test('free text keeps its chosen font size when resized', () => {
  assert.equal(layoutText(item).size, 12);
  assert.equal(layoutText({...item, width: 200}).size, 12);
  assert.equal(layoutText({...item, width: 80, fontSize: 18}).size, 18);
});
test('paragraphs wrap, preserve explicit newlines and reflow when widened', () => {
  const narrow = paragraphLines(item);
  assert.ok(narrow.lines.length > paragraphLines({...item, width: 400}).lines.length);
  assert.equal(narrow.lines.join(' '), item.text.replace('\n', ' '));
  assert.equal(paragraphLines({...item, text: 'A\n\nB'}).lines.join('|'), 'A||B');
});
test('zoom preserves wrapping and scales line height', () => {
  const original = paragraphLines(item);
  const zoomed = paragraphLines(scaleText(item, 2));
  assert.deepEqual(zoomed.lines, original.lines);
  assert.equal(zoomed.lineHeight, original.lineHeight * 2);
});
