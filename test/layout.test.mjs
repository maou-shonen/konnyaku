import test from 'node:test';
import assert from 'node:assert/strict';
import { paragraphs, tag, untag } from '../ui/layout.js';

const readingOrder = (lines) => paragraphs(lines).map((p) => p.text).join('\n');

const line = (text, x, y, w, h = 20) => ({ text, x, y, w, h });

test('wrapped lines are joined, separate ones are not', () => {
  assert.equal(readingOrder([line('才會生效。', 10, 40, 100), line('設定已儲存，重新啟動後新的語言', 10, 10, 300)]), '設定已儲存，重新啟動後新的語言才會生效。');
  assert.equal(readingOrder([line('この機能は次の更新で', 10, 10, 200), line('利用できるようになります。', 10, 40, 260)]), 'この機能は次の更新で利用できるようになります。');
  assert.equal(readingOrder([line('The meeting was moved to', 10, 10, 300), line('Friday.', 10, 40, 80)]), 'The meeting was moved to Friday.');
  assert.equal(readingOrder([line('This sentence is complete.', 10, 10, 300), line('Next one', 10, 40, 80)]), 'This sentence is complete.\nNext one');
  assert.equal(readingOrder([line('「ずっと一緒だって」', 10, 10, 300), line('你終於來了', 10, 40, 200)]), '「ずっと一緒だって」\n你終於來了');
  assert.equal(readingOrder([line('A long line without an end', 10, 10, 300), line('Far below', 10, 90, 80)]), 'A long line without an end\nFar below');
  assert.equal(readingOrder([line('中文', 10, 10, 40), line('英文', 10, 40, 40), line('日文', 10, 70, 40)]), '中文\n英文\n日文');
});

test('pieces of one row are read from left to right', () => {
  assert.equal(readingOrder([line('倍', 65, 12, 20), line('語速', 10, 10, 40)]), '語速 倍');
});

test('columns side by side stay apart', () => {
  assert.equal(readingOrder([
    line('The left column goes', 10, 10, 200), line('The right one says', 400, 11, 200),
    line('on down here.', 10, 40, 130), line('something else.', 400, 41, 150),
  ]), 'The left column goes on down here.\nThe right one says something else.');
});

test('vertical columns are read from right to left', () => {
  assert.equal(readingOrder([line('戻れないんだ', 20, 20, 34, 200), line('ここには', 70, 20, 34, 140), line('お前はもう', 120, 20, 34, 170)]), 'お前はもうここには戻れないんだ');
});

test('no text', () => assert.equal(readingOrder([]), ''));

test('a paragraph keeps the area of all its lines', () => {
  const [a, b] = paragraphs([line('The meeting was moved to', 10, 10, 300), line('Friday.', 12, 40, 80), line('OK', 10, 200, 30)]);
  assert.deepEqual(a.box, { x: 10, y: 10, w: 300, h: 50 });
  assert.deepEqual(b.box, { x: 10, y: 200, w: 30, h: 20 });
});

test('marks find the paragraphs again', () => {
  assert.equal(tag(['a', 'b']), '#a000 a\n#a001 b');
  assert.deepEqual(untag('#a000 甲 #A001 乙\n丙', 2), ['甲', '乙 丙']);
  assert.equal(untag('#a001 乙\n#a000 甲', 2), null);
  assert.equal(untag('#a000 甲乙', 2), null);
  assert.equal(untag('好的：#a000 甲\n#a001 乙', 2), null);
});
