// 划线怎么走、谁跟着谁说的。纯几何和归类，不碰 DOM。线的抖法和 Morrow 的 quiet/line.js 是同一支笔。
const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const noise = (v) => { const i = Math.floor(v); const f = v - i; return (hash(i) + (hash(i + 1) - hash(i)) * f * f * (3 - 2 * f)) * 2 - 1; };

export function inkPath(points, { amp = 0.45, seed = 1 } = {}) {
  return points.map(([x, y], i) => {
    const [px, py] = points[Math.max(0, i - 1)];
    const [nx, ny] = points[Math.min(points.length - 1, i + 1)];
    const far = Math.hypot(nx - px, ny - py) || 1;
    const off = noise(i * 0.15 + seed * 17.3) * amp;
    return `${i ? 'L' : 'M'}${(x - ((ny - py) / far) * off).toFixed(2)} ${(y + ((nx - px) / far) * off).toFixed(2)}`;
  }).join('');
}

// 一小块一小块的字 → 一行一行：{ l, r, top, foot }。
export function rowsOf(rects, box = { left: 0, top: 0 }) {
  const rows = [];
  for (const rect of rects) {
    if (rect.right - rect.left < 1) continue;
    const [l, r, top, foot] = [rect.left - box.left, rect.right - box.left, rect.top - box.top, rect.bottom - box.top];
    const row = rows.find((item) => Math.abs((item.top + item.foot) - (top + foot)) < foot - top);
    if (row) { row.l = Math.min(row.l, l); row.r = Math.max(row.r, r); } else rows.push({ l, r, top, foot });
  }
  return rows.sort((a, b) => a.top - b.top);
}

// 一笔划到底：行末不抬笔，折回来划下一行。下一行的字离笔尖太远（只剩行首几个字）就抬一次，
// 不然折回来的那一笔会压在没划的字底下。返回一笔一笔的点。
export function underline(rows, { low = 2.5, reach = 72 } = {}) {
  const strokes = [];
  let pen = null;
  for (const { l, r, foot } of rows) {
    const y = foot + low;
    const side = pen && (Math.abs(pen[0] - r) < reach ? 'r' : Math.abs(pen[0] - l) < reach ? 'l' : null);
    const [from, to] = side === 'r' ? [r, l] : [l, r];
    if (side) {
      const [x, high] = pen;
      const far = side === 'r' ? Math.max(x, from) + 7 : Math.min(x, from) - 7;
      for (let k = 1; k <= 14; k += 1) {
        const [t, u] = [k / 14, 1 - k / 14];
        strokes.at(-1).push([u ** 3 * x + 3 * u * t * far + t ** 3 * from, u ** 3 * high + 3 * u * u * t * high + 3 * u * t * t * y + t ** 3 * y]);
      }
    } else strokes.push([[from, y]]);
    const n = Math.max(1, Math.round(Math.abs(to - from) / 7));
    for (let k = 1; k <= n; k += 1) strokes.at(-1).push([from + ((to - from) * k) / n, y]);
    pen = [to, y];
  }
  return strokes;
}

// 一处划线和后面跟着的话，按写的先后。头一句被删了的，剩下的自己当头，一句都不丢。
export function threadsOf(comments) {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const headOf = (comment) => {
    const seen = new Set();
    let head = comment;
    while (head.reply_to != null && byId.has(head.reply_to) && !seen.has(head.id)) { seen.add(head.id); head = byId.get(head.reply_to); }
    return head;
  };
  const threads = new Map();
  for (const comment of [...byId.values()].sort((a, b) => a.id - b.id)) {
    const head = headOf(comment);
    if (!threads.has(head.id)) threads.set(head.id, { id: head.id, head, notes: [] });
    threads.get(head.id).notes.push(comment);
  }
  return [...threads.values()];
}

// 服务器上的和手里的合到一起，只认编号：同一句划了两遍、一模一样的话写了两条，都是真的，一条都不收。
export function mergeComments(mine, theirs, gone = new Set()) {
  const merged = new Map(mine.map((comment) => [comment.id, comment]));
  for (const comment of theirs) merged.set(comment.id, comment);
  return [...merged.values()].filter(({ id }) => !gone.has(id));
}

// 一段字按划线的两头切开，每截记着是哪几处划的：叠着划的，两处都点得到。
export function cutMarks(length, ranges) {
  const cuts = [...new Set([0, length, ...ranges.flatMap(({ start, end }) => [start, end])])].filter((at) => at >= 0 && at <= length).sort((a, b) => a - b);
  return cuts.slice(1).map((end, i) => ({ start: cuts[i], end, ids: ranges.filter((range) => range.start < end && range.end > cuts[i]).map(({ id }) => id) }));
}

// 旧字迹往哪儿放。marks：[{ id, top }]。从划线那行起往下排，挨得太近的并着排；底下又有一处，就在它前面收住。
export function restOld(marks, { line, page, tall = 6, least = 3 }) {
  const blocks = [];
  for (const { id, top } of [...marks].sort((a, b) => a.top - b.top)) {
    const last = blocks.at(-1);
    if (last && top - last.top < least * line) last.ids.push(id); else blocks.push({ ids: [id], top });
  }
  return blocks.map((block, i) => {
    const room = (blocks[i + 1]?.top ?? page) - block.top - 6;
    const high = Math.max(least * line, Math.min(tall * line, room));
    return { ...block, high, top: Math.max(0, Math.min(block.top, page - high)) };
  });
}

export function noteBy(from, human = 'vv', residents = new Map()) {
  const name = String(from ?? '').trim();
  if (!name || ['human', 'vv', human.toLowerCase()].includes(name.toLowerCase())) return human;
  if (/^(?:ai|cc|claude|claude-code)$/i.test(name)) return residents.get('claude-code') || 'Claude';
  return /^(?:gpt|milo)$/i.test(name) ? residents.get('gpt') || 'Milo' : name;
}
