import React, { memo, useLayoutEffect, useRef } from 'react';
import { paraKind, threadBelongsToFragment } from './reader-layout.js';
import { cutMarks, inkPath, restOld, rowsOf, underline } from './marks.mjs';

// 一页纸，两层字：印的横着，我们写的竖着压在底下。划线把两层连起来。
export interface Note { id: number; from_who: string; content: string; created_at: string; reply_to: number | null; paragraph_idx: number; }
export interface Thread { id: number; head: any; notes: Note[]; }
export interface Type { size: number; line: number; side: number; family: string; }
export const PARA_GAP = 18;
export const CHAPTER_GAP_TOP = 40;
export const CHAPTER_GAP_BOTTOM = 28;
type Kind = { chapter: boolean; title: boolean; heading: boolean };
export const gapAfter = ({ title }: Kind) => (title ? CHAPTER_GAP_BOTTOM : PARA_GAP);
export const paraClass = ({ title, heading }: Kind) => (title ? 'is-chapter' : heading ? 'is-heading' : undefined);
export const paraStyle = ({ title, heading }: Kind, type: Type, goesOn: boolean) => ({
    fontSize: `${type.size + (title ? 4 : heading ? 2 : 0)}px`, lineHeight: String(type.line), textIndent: title || heading || goesOn ? '0' : '2em',
});
export const OLD_LINE = 33; // 旧字迹一列多宽，和 paper.css 里的行高一样

export const flat = (text: string) => text.trim().replace(/(?<=[^\0-\xff])\s*\n\s*(?=[^\0-\xff])/g, '').replace(/\s+/g, ' ');

// 这一截里哪些字被划过。划了好几段的，中间整段都算。
function marksIn(frag: any, threads: Thread[]) {
    return threads.flatMap(({ id, head }) => {
        if (head.sel_start_idx == null || head.sel_end_idx == null) return [];
        const last = head.sel_end_para_idx ?? head.paragraph_idx;
        if (frag.idx < head.paragraph_idx || frag.idx > last) return [];
        const start = (frag.idx === head.paragraph_idx ? head.sel_start_idx : 0) - frag.startOffset;
        const end = (frag.idx === last ? head.sel_end_idx : Infinity) - frag.startOffset;
        const range = { id, begins: start >= 0 && start < frag.content.length && frag.idx === head.paragraph_idx, start: Math.max(0, start), end: Math.min(frag.content.length, end) };
        return range.end > range.start ? [range] : [];
    });
}

function PageSheet({ fragments, paras, threads, focusedId, type, flow = false, imageUrl, imageHeight, by, onMark }: {
    fragments: any[]; paras: { content: string }[]; threads: Thread[]; focusedId: number | null; type: Type;
    flow?: boolean; // 滚动模式：一页接一页，中间不留缝
    imageUrl: (name: string) => string; imageHeight: number; by: (from: string) => string; onMark: (ids: number[]) => void;
}) {
    const room = useRef<HTMLDivElement>(null);
    const here = new Map<number, Thread & { begins: boolean }>();
    const body = fragments.map((frag, i) => {
        const kind = paraKind(paras[frag.sourceIdx]?.content ?? frag.content);
        const opens = kind.chapter && !frag.isPartialStart;
        const ranges = marksIn(frag, threads);
        for (const { id, begins } of ranges) here.set(id, { ...threads.find(thread => thread.id === id)!, begins: begins || Boolean(here.get(id)?.begins) });
        // 早先有几句没划线，只记着是哪一段：在段尾留一小截线，也点得到。
        const loose = threads.filter(thread => thread.head.sel_start_idx == null && !here.has(thread.id) && threadBelongsToFragment(thread.head, frag));
        for (const thread of loose) here.set(thread.id, { ...thread, begins: true });
        const tail = loose.length > 0 && <span className="mark is-loose" data-threads={loose.map(({ id }) => id).join(' ')} onClick={e => { e.stopPropagation(); onMark(loose.map(({ id }) => id)); }}>{'\u3000\u3000'}</span>;
        const image = frag.content.match(/^\[IMG:([^\]]+)\]$/);
        return (
            <div key={`${frag.idx}-${frag.startOffset}`} style={{ marginTop: opens && (i > 0 || (flow && frag.sourceIdx > 0)) ? CHAPTER_GAP_TOP : 0, marginBottom: flow && frag.isPartialEnd ? 0 : gapAfter(kind) }}>
                {image ? <><img src={imageUrl(image[1])} alt="" style={{ maxHeight: imageHeight }} />{tail}</> : (
                    <p data-para-idx={frag.idx} data-frag-start={frag.startOffset} data-frag-end={frag.endOffset} className={paraClass(kind)} style={{
                        ...paraStyle(kind, type, frag.isPartialStart),
                        textAlignLast: frag.isPartialEnd && !kind.title ? 'justify' : undefined,
                    }}>
                        {cutMarks(frag.content.length, ranges).map(({ start, end, ids }: any) => {
                            const words = frag.content.slice(start, end);
                            return ids.length ? <span key={start} className="mark" data-threads={ids.join(' ')} onClick={e => { if (window.getSelection()?.toString().trim()) return; e.stopPropagation(); onMark(ids); }}>{words}</span> : <React.Fragment key={start}>{words}</React.Fragment>;
                        })}{tail}
                    </p>
                )}
            </div>
        );
    });
    const list = [...here.values()];

    // 字排好了才知道线往哪儿走。换字体、转屏、字体到了，都重画。
    useLayoutEffect(() => {
        const sheet = room.current!;
        if (!list.length) return;
        const draw = () => {
            const box = sheet.getBoundingClientRect();
            const rows = new Map<number, any[]>();
            for (const { id } of list) {
                const spots = Array.from(sheet.querySelectorAll<HTMLElement>(`.mark[data-threads~="${id}"]`)).flatMap(mark => Array.from(mark.getClientRects()));
                rows.set(id, rowsOf(spots, box));
            }
            for (const path of Array.from(sheet.querySelectorAll<SVGPathElement>('.lines path'))) {
                const id = Number(path.dataset.thread);
                path.setAttribute('d', underline(rows.get(id) ?? []).map((stroke: any) => inkPath(stroke, { amp: 0.5, seed: id % 97 })).join(''));
            }
            const marks = list.filter(({ id, begins }) => begins && rows.get(id)?.length).map(({ id }) => ({ id, top: rows.get(id)![0].top - 3 }));
            const side = parseFloat(getComputedStyle(sheet).paddingRight) || 0;
            for (const { ids, top, high } of restOld(marks, { line: OLD_LINE, page: sheet.offsetHeight }) as any[]) {
                let right = side;
                for (const id of ids) {
                    const old = sheet.querySelector<HTMLElement>(`.old[data-thread="${id}"]`)!;
                    Object.assign(old.style, { top: `${top}px`, height: `${high}px`, right: `${right}px`, maxWidth: `${Math.max(0, sheet.clientWidth - side - right)}px` });
                    right += old.offsetWidth + OLD_LINE * 0.4;
                }
            }
        };
        draw();
        document.fonts.addEventListener('loadingdone', draw);
        const watch = new ResizeObserver(draw);
        watch.observe(sheet);
        return () => { document.fonts.removeEventListener('loadingdone', draw); watch.disconnect(); };
    }, [fragments, threads, type.size, type.line, type.side, type.family]);

    return (
        <div ref={room} className={`sheet${flow ? ' is-flow' : ''}`} style={{ paddingLeft: type.side, paddingRight: type.side }}>
            {list.filter(({ begins }) => begins).map(({ id, notes }) => <div key={id} className="old" data-thread={id} aria-hidden="true">{notes.map(note => <p key={note.id}><small>{by(note.from_who)}</small>{flat(note.content)}</p>)}</div>)}
            {list.length > 0 && <svg className="lines" aria-hidden="true">{list.map(({ id }) => <path key={id} data-thread={id} className={id === focusedId ? 'is-here' : undefined} />)}</svg>}
            {body}
        </div>
    );
}

export default memo(PageSheet);
