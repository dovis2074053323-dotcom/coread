import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unreadReplies } from '../web/reply-poll.mjs';

const read = (name) => readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8');
const [reader, sheet, panels, style, index] = ['StudyApp.tsx', 'PageSheet.tsx', 'Panels.tsx', 'paper.css', 'index.html'].map(read);

test('writing a note never scrolls or moves the page underneath', () => {
  assert.doesNotMatch(reader + sheet + panels, /scrollIntoView\s*\(/);
  assert.doesNotMatch(reader, /autoFocus/);
  assert.match(reader, /commentEditorRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(style, /\.scroller \{[^}]*overflow-anchor: none/);
  assert.match(style, /\.bar\.is-writing \{[^}]*bottom: var\(--keyboard-inset, 0px\)/);
});

test('half-written words outlive the editor, the book and a refresh', () => {
  assert.match(reader, /setCommentText\(localStorage\.getItem\(`book-\$\{book\.id\}-draft`\) \|\| ''\)/);
  assert.match(reader, /if \(commentText\.trim\(\)\) localStorage\.setItem\(key, commentText\); else localStorage\.removeItem\(key\)/);
});

test('the keyboard moves only the editor: same-width resizes never set the pages again', () => {
  assert.doesNotMatch(style + index, /\d[dls]vh/);
  assert.match(reader, /Math\.abs\(width - lockedWidthRef\.current\) > 2/);
  assert.match(reader, /Math\.abs\(width - locked\.width\) <= 80/);
  assert.match(reader, /isCommentingRef\.current/);
  assert.match(reader, /setProperty\('--keyboard-inset'/);
});

test('what is measured, what is painted and what is cached share one set of rules', () => {
  assert.match(reader, /paginationLayoutSignature = `fs\$\{readerFontSize\}-lh\$\{readerLineSpacing\}-mg\$\{readerMargin\}-ff/);
  assert.match(reader, /readerContentWidth = Math\.max\(1, readerSize\.width - readerSidePadding \* 2\)/);
  for (const rule of ['paraKind(', 'paraClass(', 'paraStyle(', 'gapAfter(', 'CHAPTER_GAP_TOP']) assert.ok(reader.includes(rule) && sheet.includes(rule), rule);
  const top = Number(/const PAGE_TOP = (\d+)/.exec(reader)[1]);
  assert.match(style, new RegExp(`\\.sheet \\{[^}]*padding-top: ${top}px`));
});

test('paper, bars and status colour all come from outside: nothing keeps a colour of its own, nothing covers the page with a shade', () => {
  assert.doesNotMatch(style.replace(/mask-image:[^;]+;/g, ''), /#[0-9a-f]{3,8}\b|rgba?\(|backdrop-filter|box-shadow|text-shadow|blur\(/i);
  assert.match(reader, /'morrow-coread-mode'[\s\S]{0,200}background: colors\.paper, ink: colors\.ink, colorScheme/);
});

test('back closes one layer at a time and only then leaves the book', () => {
  const back = /goBackRef\.current = \(\) => \{([\s\S]*?)\n {4}\};/.exec(reader)[1];
  const order = ['if (writing)', 'if (thread)', 'if (leaf)', "'morrow-coread-close'"].map((step) => back.indexOf(step));
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), String(order));
  assert.match(reader, /const depth = \[writing, thread, leaf\]/);
});

test('reading notes belong to vv, Claude Code and GPT, named after their cards', () => {
  assert.match(reader, /api\.fetchResidents\(\)/);
  assert.match(reader, /card\.id === 'claude-code' \|\| card\.id === 'gpt'/);
  assert.match(panels, /\['user', 'claude-code', 'gpt'\]\.map\(id => \[id, who\(id\)\]/);
});

test('only the scrolling reader fades at its edges, with a mask that lets touches through', () => {
  assert.match(reader, /readerMode === 'scroll' \? ' fade-scroll' : ''/);
  assert.match(reader, /'fade-scroll-top', flowing && scroller\.scrollTop > 8/);
  assert.match(style, /mask-image: linear-gradient/);
});

test('one small request asks for new notes, and only while someone is looking', () => {
  assert.equal(reader.match(/setInterval\(/g).length, 1);
  assert.match(reader, /if \(document\.hidden\) return;/);
  assert.match(reader, /const currentLastSeen = lastSeenRef\.current/);
  assert.match(reader, /unreadReplies\(d\.replies, currentLastSeen, humanName\)/);
  assert.match(reader, /currentBook = false/);
});

test('a stale reply response cannot revive notices already marked read', () => {
  const delayedResponse = [{ id: 11, from_who: 'claude-code', content: '旧的迟到响应' }];
  assert.deepEqual(unreadReplies(delayedResponse, 11, 'human'), []);
  assert.deepEqual(unreadReplies([...delayedResponse, { id: 12, from_who: 'claude-code', content: '真正的新回复' }], 11, 'human').map(reply => reply.id), [12]);
});
