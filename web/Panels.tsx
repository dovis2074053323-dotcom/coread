import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api';
import { formatCommentTime } from './comment-display.mjs';
import { flat, OLD_LINE, type Thread } from './PageSheet';

// 书页上面能翻出来的几张：目录、笔记、回应是整页纸，排版那张只占半页，好看着上头改。都是同一张纸，没有遮罩。
export function Leaf({ name, about, half = false, onClose, children }: { name: string; about?: React.ReactNode; half?: boolean; onClose: () => void; children: React.ReactNode }) {
    return (
        <section className={`leaf no-scrollbar${half ? ' is-half' : ''}`} aria-label={name} onClick={e => e.stopPropagation()}>
            <header><div><h2>{name}</h2>{about && <small>{about}</small>}</div><button className="link is-soft" onClick={onClose}>Close</button></header>
            {children}
        </section>
    );
}

export function Pick<T extends string>({ name, value, options, onPick }: { name: string; value: T; options: readonly (readonly [T, React.ReactNode])[]; onPick: (value: T) => void }) {
    return (
        <div className="pick" role="radiogroup" aria-label={name}>
            <small>{name}</small>
            {options.map(([id, label]) => <button key={id} role="radio" aria-checked={id === value} className="link" onClick={() => onPick(id)}>{label}</button>)}
        </div>
    );
}

// slow：每一格都要把整本书重新排一遍的，松手再换。
export function Slide({ name, value, min, max, slow = false, onSlide }: { name: string; value: number; min: number; max: number; slow?: boolean; onSlide: (value: number) => void }) {
    const [held, setHeld] = useState<number | null>(null);
    const shown = held ?? value;
    const letGo = () => { if (held != null) { setHeld(null); if (held !== value) onSlide(held); } };
    return (
        <label className="pick"><small>{name}</small>
            <input type="range" min={min} max={max} value={shown} style={{ '--at': (shown - min) / Math.max(1, max - min) } as React.CSSProperties}
                onChange={e => (slow ? setHeld : onSlide)(Number(e.target.value))} onPointerUp={letGo} onTouchEnd={letGo} onKeyUp={letGo} onBlur={letGo} />
            <em>{shown}</em>
        </label>
    );
}

// —— 点开的那一处 ——
// 旧字迹从原来的地方浮上来：字号、行距、起点都一样，看着就是同一片字变深了。放不下先往下长，再不够就横着滑。
export function OldWriting({ thread, picked, show, by, side, onPick }: { thread: Thread; picked: number; show: number | null; by: (from: string) => string; side: number; onPick: (id: number) => void }) {
    const room = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = room.current!;
        const page = el.parentElement!;
        const fit = () => {
            const box = page.getBoundingClientRect();
            const old = page.querySelector<HTMLElement>(`.old[data-thread="${thread.id}"]`)?.getBoundingClientRect();
            const floor = box.height - 70; // 底下那排字
            let high = Math.max(OLD_LINE * 4, old?.height ?? 0);
            el.style.height = `${high}px`;
            while (el.scrollWidth > el.clientWidth + 1 && high < floor - 24) { high += 19; el.style.height = `${high}px`; }
            el.style.top = `${Math.max(10, Math.min(old ? old.top - box.top : 60, floor - high))}px`;
            const note = show == null ? null : el.querySelector(`[data-note="${show}"]`)?.getBoundingClientRect();
            if (note) el.scrollLeft += Math.min(0, note.left - box.left - side);
        };
        fit();
        let frame = 0;
        const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); };
        const scroller = page.querySelector('.scroller');
        document.fonts.addEventListener('loadingdone', later);
        scroller?.addEventListener('scroll', later);
        return () => { cancelAnimationFrame(frame); document.fonts.removeEventListener('loadingdone', later); scroller?.removeEventListener('scroll', later); };
    }, [thread, show, side]);
    return (
        <div ref={room} className="ours no-scrollbar" style={{ paddingLeft: side, right: side }} onClick={e => e.stopPropagation()}>
            {thread.notes.map(note => <p key={note.id} data-note={note.id} role="button" tabIndex={0} aria-pressed={note.id === picked} onClick={() => onPick(note.id)} onKeyDown={e => { if (e.key === 'Enter') onPick(note.id); }}><small>{by(note.from_who)}</small>{flat(note.content)}</p>)}
        </div>
    );
}

// —— 目录 —— 几千章的书也有：只画看得见的那几行，每行一样高。
const ROW = 46;
export function Contents({ chapters, current, onOpen, onClose }: { chapters: { idx: number; page: number; title: string }[]; current: number; onOpen: (chapter: any) => void; onClose: () => void }) {
    const list = useRef<HTMLDivElement>(null);
    const [seen, setSeen] = useState({ top: 0, high: 800 });
    useLayoutEffect(() => {
        const page = list.current!.parentElement!;
        const look = () => setSeen({ top: page.scrollTop - list.current!.offsetTop, high: page.clientHeight });
        if (current >= 0) page.scrollTop = Math.max(0, list.current!.offsetTop + (current + 0.5) * ROW - page.clientHeight / 2);
        look();
        page.addEventListener('scroll', look, { passive: true });
        return () => page.removeEventListener('scroll', look);
    }, []);
    const from = Math.max(0, Math.floor(seen.top / ROW) - 6);
    const rows = chapters.slice(from, Math.ceil((seen.top + seen.high) / ROW) + 6);
    return (
        <Leaf name="contents" about={chapters.length ? `${chapters.length} chapter${chapters.length > 1 ? 's' : ''}` : 'no chapters in this one'} onClose={onClose}>
            <div ref={list} style={{ position: 'relative', height: chapters.length * ROW }}>
                {rows.map((chapter, i) => <button key={from + i} className="row" aria-current={from + i === current || undefined} style={{ position: 'absolute', top: (from + i) * ROW, height: ROW }} onClick={() => onOpen(chapter)}><span>{chapter.title.replace(/^#+\s*/, '')}</span></button>)}
            </div>
        </Leaf>
    );
}

// —— 笔记 —— 印象、人物、伏笔、梗概；vv 的能改，我和 Milo 的只看。改过的每一版都留着。
const KINDS = [['impression', 'Impressions'], ['character', 'People'], ['thread', 'Threads'], ['summary', 'Story']] as const;
const FIELDS = [['subject', 'title'], ['body', 'words'], ['status', 'state'], ['resolution', 'how it ended'], ['anchor_page', 'page'], ['scope_start_page', 'from'], ['scope_end_page', 'to']] as const;
const pages = (note: any) => (note.scope_start_page != null ? `p. ${note.scope_start_page}${note.scope_end_page && note.scope_end_page !== note.scope_start_page ? `–${note.scope_end_page}` : ''}` : note.anchor_page != null ? `p. ${note.anchor_page}` : '');
type Draft = { id?: number; kind: string; subject: string; body: string; resolution?: string; anchor?: string; from?: string; to?: string; settled?: boolean };

export function Notes({ bookId, page, who, onExport, onClose }: { bookId: number; page: number; who: (owner: string) => string; onExport: (format: 'epub' | 'md' | 'annotations-md') => void; onClose: () => void }) {
    const [notes, setNotes] = useState<any[] | null>(null);
    const [kind, setKind] = useState<string>('impression');
    const [owner, setOwner] = useState('all');
    const [open, setOpen] = useState('active');
    const [draft, setDraft] = useState<Draft | null>(null);
    const [ask, setAsk] = useState<{ id: number; what: 'delete' | 'settle' | 'history' } | null>(null);
    const [history, setHistory] = useState<any[] | null>(null);
    const [ending, setEnding] = useState('');
    const [state, setState] = useState('');
    const load = useCallback(() => api.fetchReadingNotes(bookId).then((d: any) => setNotes(d.notes ?? [])).catch((e: any) => setState(e.message)), [bookId]);
    useEffect(() => { void load(); }, [load]);
    const act = async (run: () => Promise<any>) => {
        setState('…');
        try { await run(); await load(); setState(''); setAsk(now => (now === ask ? null : now)); setDraft(null); } catch (e: any) { setState(e.message); }
    };
    const save = (e: React.FormEvent) => {
        e.preventDefault();
        const { id, subject, body, anchor, from, to, settled, resolution } = draft!;
        const at = (text?: string) => (text?.trim() ? Number(text) : undefined);
        void act(() => api.upsertReadingNote(bookId, {
            kind: draft!.kind, subject: subject.trim() || undefined, body: body.trim(),
            ...(id ? { anchor_page: at(anchor), scope_start_page: at(from), scope_end_page: at(to), ...(settled && { resolution: resolution?.trim() || null }) }
                : { anchor_page: page, ...(draft!.kind === 'summary' && { scope_start_page: page, scope_end_page: page }) }),
        }, id));
    };
    const look = async (note: any) => {
        setAsk({ id: note.id, what: 'history' }); setHistory(null);
        try { setHistory((await api.fetchReadingNoteRevisions(bookId, note.id)).revisions ?? []); } catch (e: any) { setState(e.message); }
    };
    const restore = (note: any, revision: any) => act(() => api.restoreReadingNoteRevision(bookId, note.id, revision.revision_number));
    const changed = (now: any, before: any) => (before ? FIELDS.filter(([key]) => (now[key] ?? '') !== (before[key] ?? '')).map(([, name]) => name).join(', ') || 'nothing' : 'first written');
    const shown = (notes ?? []).filter(note => note.kind === kind && note.status !== 'archived' && (owner === 'all' ? ['user', 'claude-code', 'gpt', 'shared'].includes(note.owner_id) : note.owner_id === owner) && (kind !== 'thread' || note.status === open));
    const set = (key: keyof Draft) => (e: any) => setDraft({ ...draft!, [key]: e.target.value });
    const form = draft && (
        <form className="write" onSubmit={save}>
            <input aria-label="Title" placeholder="Title" value={draft.subject} onChange={set('subject')} />
            <textarea aria-label="Words" placeholder="Words" required value={draft.body} onChange={set('body')} autoFocus />
            {draft.settled && <input aria-label="How it ended" placeholder="How it ended" value={draft.resolution} onChange={set('resolution')} />}
            {draft.id && <div className="acts">{([['anchor', 'Page'], ['from', 'From'], ['to', 'To']] as const).map(([key, name]) => <input key={key} aria-label={name} placeholder={name} inputMode="numeric" value={draft[key]} onChange={set(key)} />)}</div>}
            <div className="acts"><button className="link">Save</button><button type="button" className="link is-soft" onClick={() => setDraft(null)}>Cancel</button></div>
        </form>
    );
    return (
        <Leaf name="notes" about={state || (notes ? `${notes.filter(note => note.status !== 'archived').length} in this book` : '…')} onClose={onClose}>
            <Pick name="About" value={kind} options={KINDS as any} onPick={setKind} />
            <Pick name="By" value={owner} options={[['all', 'All'], ...['user', 'claude-code', 'gpt'].map(id => [id, who(id)] as const)]} onPick={setOwner} />
            {kind === 'thread' && <Pick name="Still" value={open} options={[['active', 'Open'], ['resolved', 'Settled']]} onPick={setOpen} />}
            {draft && !draft.id ? form : <button className="link" onClick={() => setDraft({ kind, subject: '', body: '' })}>Write one</button>}
            {shown.map(note => (draft?.id === note.id ? <React.Fragment key={note.id}>{form}</React.Fragment> :
                <article key={note.id}>
                    <small>{[who(note.owner_id), pages(note), formatCommentTime(note.updated_at)].filter(Boolean).join(', ')}</small>
                    {note.subject && <h3>{note.subject}</h3>}
                    <p>{note.body}</p>
                    {note.resolution && <p className="is-soft">{note.resolution}</p>}
                    <div className="acts">
                        {note.owner_id === 'user' && note.kind === 'thread' && note.status === 'active' && <button className="link is-soft" onClick={() => { setEnding(''); setAsk({ id: note.id, what: 'settle' }); }}>Settle</button>}
                        {note.owner_id === 'user' && <button className="link is-soft" onClick={() => setDraft({ id: note.id, kind: note.kind, subject: note.subject ?? '', body: note.body, resolution: note.resolution ?? '', settled: note.status === 'resolved', anchor: String(note.anchor_page ?? ''), from: String(note.scope_start_page ?? ''), to: String(note.scope_end_page ?? '') })}>Edit</button>}
                        <button className="link is-soft" onClick={() => (ask?.id === note.id && ask?.what === 'history' ? setAsk(null) : void look(note))}>Before</button>
                        {note.owner_id === 'user' && <button className="link is-soft" onClick={() => setAsk({ id: note.id, what: 'delete' })}>Delete</button>}
                    </div>
                    {ask?.id === note.id && ask?.what === 'delete' && <div className="acts"><small>Gone for good</small><button className="link" onClick={() => setAsk(null)}>Keep</button><button className="link is-pen" onClick={() => void act(() => api.deleteReadingNote(bookId, note.id))}>Delete</button></div>}
                    {ask?.id === note.id && ask?.what === 'settle' && <form className="acts" onSubmit={e => { e.preventDefault(); if (ending.trim()) void act(() => api.resolveReadingThread(bookId, note.id, ending.trim(), page)); }}><input aria-label="How it ended" placeholder="How it ended" value={ending} onChange={e => setEnding(e.target.value)} autoFocus /><button className="link">Settle</button></form>}
                    {ask?.id === note.id && ask?.what === 'history' && (history ?? []).map((revision, i) => (
                        <div key={revision.id} className="before">
                            <small>{`${revision.revision_number}. ${who(revision.changed_by)}, ${formatCommentTime(revision.created_at)}: ${changed(revision.snapshot, history!.find(item => item.revision_number === revision.revision_number - 1)?.snapshot)}`}</small>
                            <p>{revision.snapshot.body}</p>
                            {note.owner_id === 'user' && i > 0 && <button className="link is-soft" onClick={() => void restore(note, revision)}>Bring back</button>}
                        </div>
                    ))}
                </article>
            ))}
            <div className="pick"><small>Take out</small>{([['epub', 'Book'], ['md', 'Text'], ['annotations-md', 'Our notes']] as const).map(([format, name]) => <button key={format} className="link" onClick={() => onExport(format)}>{name}</button>)}</div>
        </Leaf>
    );
}
