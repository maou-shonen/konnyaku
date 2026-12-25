const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。，！？「」『』（）…]/u;
const glue = (a, b) => (CJK.test([...a].at(-1)) || CJK.test([...b][0]) ? a + b : `${a} ${b}`);

const around = (lines) => {
  const x = Math.min(...lines.map((l) => l.x)), y = Math.min(...lines.map((l) => l.y));
  return { x, y, w: Math.max(...lines.map((l) => l.x + l.w)) - x, h: Math.max(...lines.map((l) => l.y + l.h)) - y };
};

// Turns recognized lines ({ text, x, y, w, h }) into paragraphs ({ text, box }) in reading order.
// Lines that were only wrapped are joined again; otherwise each half sentence would be translated on its own.
export function paragraphs(lines) {
  const upright = lines.filter((l) => l.h > l.w * 1.5 && [...l.text].length > 1);
  if (upright.length > lines.length / 2) return joinColumns(lines);

  const rows = [];
  for (const line of [...lines].sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2)) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y + row[0].h / 2 - line.y - line.h / 2) < Math.min(row[0].h, line.h) / 2) row.push(line);
    else rows.push([line]);
  }
  // Pieces far apart in one row belong to different columns.
  const pieces = rows.flatMap((row) => {
    const joined = [];
    for (const line of row.sort((a, b) => a.x - b.x)) {
      const last = joined.at(-1);
      if (last && line.x - last.x - last.w < line.h * 1.2) Object.assign(last, around([last, line]), { text: `${last.text} ${line.text}` });
      else joined.push({ ...line });
    }
    return joined;
  });
  const out = [];
  for (const piece of pieces) {
    const above = out.find((part) => wraps(part.last, piece));
    add(out, above, piece.text, piece);
  }
  return out.map(({ text, box }) => ({ text, box }));
}

// Is `line` the rest of the sentence that `last` began?
function wraps(last, line) {
  return !/[。！？.!?:：;；」』]["'）)]*$/.test(last.text)
    && last.w > line.h * 6 // short lines are menu items or labels
    && line.y > last.y
    && line.y - last.y < line.h * 2
    && Math.abs(line.h - last.h) < line.h * 0.35
    && Math.abs(line.x - last.x) < line.h * 2.5
    && last.w > line.w * 0.6;
}

function add(out, part, text, line) {
  if (part) Object.assign(part, { text: glue(part.text, text), box: around([part.box, line]), last: line });
  else out.push({ text, box: around([line]), last: line });
}

// Vertical writing: columns run from right to left, and a column that starts near its neighbour's top continues it.
function joinColumns(lines) {
  const out = [];
  let last = null;
  for (const line of [...lines].sort((a, b) => b.x + b.w / 2 - a.x - a.w / 2)) {
    const next = last && last.x - (line.x + line.w) < line.w && Math.abs(line.y - last.y) < line.w * 2;
    add(out, next && out.at(-1), line.text, line);
    last = line;
  }
  return out.map(({ text, box }) => ({ text, box }));
}

// Marks each paragraph so its translation can be found again even if the engine changed the line breaks.
const mark = (i) => `#${(0xa000 + i).toString(16)}`;
export const tag = (texts) => texts.map((text, i) => `${mark(i)} ${text}`).join('\n');

// The translations by paragraph, or null if a mark was lost, repeated or moved.
export function untag(text, count) {
  const [before, ...pieces] = text.split(/#\s?(a[0-9a-f]{3})(?![0-9a-f])/i);
  if (before.trim() || pieces.length !== count * 2) return null;
  const out = [];
  for (let i = 0; i < count; i++) {
    const line = pieces[i * 2 + 1].replace(/\s+/g, ' ').trim();
    if (`#${pieces[i * 2].toLowerCase()}` !== mark(i) || !line) return null;
    out.push(line);
  }
  return out;
}
