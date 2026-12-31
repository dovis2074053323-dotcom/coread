// 翻开的一本书。书架、加书、改书、批注送到哪儿，都在外面（Morrow 的 Palimpsest 页）；这里只管读：
// 排版、翻页、划线、写在旁边的话。样子在 paper.css，一页纸怎么画在 PageSheet，能翻出来的几张在 Panels。
import React, { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, coreadPath } from './api';
import { clearStale, idbGet, idbGetParas, idbSet, idbSetParas } from './cache';
import { formatCommentTime, humanDisplayName } from './comment-display.mjs';
import { borrowFont, DARK, followHost, LIGHT, readHost, type Host } from './host';
import { mergeComments, noteBy, threadsOf } from './marks.mjs';
import { findBookById } from './open-book.js';
import PageSheet, { CHAPTER_GAP_BOTTOM, CHAPTER_GAP_TOP, flat, gapAfter, PARA_GAP, paraClass, paraStyle, type Thread, type Type } from './PageSheet';
import { Contents, Leaf, Notes, OldWriting, Pick, Slide } from './Panels';
import { decodeEntities, isChapterStart, paraKind, readerPageFragments, stripReaderHeading, virtualPageRange } from './reader-layout.js';
import { unreadReplies } from './reply-poll.mjs';
import './paper.css';

interface Book {
    id: number;
    title: string;
    total_paragraphs: number;
    current_page: number | null;
    current_offset?: number | null;
    bookmark_page?: number | null;
    bookmark_paragraph_idx?: number | null;
    bookmark_offset?: number | null;
}
interface Paragraph { idx: number; content: string; }
interface Comment { id: number; book_id: number; paragraph_idx: number; sel_end_para_idx: number | null; sel_start_idx: number | null; sel_end_idx: number | null; selected_text: string | null; from_who: string; content: string; created_at: string; reply_to: number | null; }
interface Bookmark { page: number; paragraph_idx: number; char_offset: number; }
// y：这一页的第一行在整本书一口气排下来时的高度。滚动模式照着它摆，每一页都严丝合缝。
interface PageBreak { paraIndex: number; offset: number; y: number; }
interface PageFragment extends Paragraph { sourceIdx: number; startOffset: number; endOffset: number; isPartialStart: boolean; isPartialEnd: boolean; }
interface Picked { startPara: number; endPara: number; text: string; start: number; end: number; }
interface ReplyNotice {
    id: number;
    paragraph_idx: number;
    content: string;
    from_who?: string;
    created_at?: string;
    reply_to?: number | null;
    parent_id?: number | null;
    parent_from?: string;
    parent_content?: string;
    sel_start_idx?: number | null;
    sel_end_idx?: number | null;
    selected_text?: string | null;
    parent_paragraph_idx?: number | null;
    parent_sel_start_idx?: number | null;
    parent_sel_end_idx?: number | null;
    parent_selected_text?: string | null;
}
type ReaderMode = 'paged' | 'scroll';
type ReaderLineSpacing = 'tight' | 'normal' | 'loose';
type ReaderMargin = 'small' | 'medium' | 'large';
type ReaderPaper = 'page' | 'warm' | 'linen' | 'sage' | 'night';
type LeafName = 'contents' | 'type' | 'notes' | 'unread';

// 纸。page 就是 app 现在的那张；另外几张各有一份暗的，night 什么时候都是暗的。
const PAPERS: { id: ReaderPaper; name: string; light?: string; dark?: string }[] = [
    { id: 'page', name: 'Page' },
    { id: 'warm', name: 'Warm', light: '#f7f4ee', dark: '#241f19' },
    { id: 'linen', name: 'Linen', light: '#f1eadc', dark: '#2a241b' },
    { id: 'sage', name: 'Sage', light: '#edf0eb', dark: '#1c211e' },
    { id: 'night', name: 'Night', light: '#1f1e1b', dark: '#141311' },
];
const LINE_HEIGHTS: Record<ReaderLineSpacing, number> = { tight: 1.75, normal: 2, loose: 2.25 };
const SIDES: Record<ReaderMargin, number> = { small: 20, medium: 28, large: 36 };
const CONTEXT_PRESETS = ['100', '300', '600', '1200'] as const;
const PAGE_TOP = 10; // 和 paper.css 里 .sheet 的上留白一样
const SCROLL_PAGE_OVERSCAN = 3;
// 大书：分块量，块与块之间让出主线程；第一次先排好眼前这几千段，能读了再补全整本。
const PROGRESSIVE_MEASURE_THRESHOLD = 15000;
const PARA_FETCH_CHUNK = 10000;
const MEASURE_CHUNK = 1500;
const PROVISIONAL_WIN = 2500;

const query = new URLSearchParams(window.location.search);
const askedBook = Number(query.get('book')) || null;
const askedNote = Number(query.get('note')) || null;

function storedChoice<T extends string>(key: string, choices: readonly T[], fallback: T): T {
    const value = localStorage.getItem(key) as T | null;
    return value && choices.includes(value) ? value : fallback;
}
const storedNumber = (key: string, fallback: number, min: number, max: number) => {
    const value = parseInt(localStorage.getItem(key) || '', 10);
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
};

function shadeHex(hex: string, brightness: number): string {
    const value = hex.replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(value)) return hex;
    const factor = Math.max(0.3, Math.min(1, brightness / 100));
    const channel = (offset: number) => Math.round(parseInt(value.slice(offset, offset + 2), 16) * factor).toString(16).padStart(2, '0');
    return `#${channel(0)}${channel(2)}${channel(4)}`;
}

function getSafeAreaBottom(): number {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;bottom:0;left:0;width:0;padding-bottom:env(safe-area-inset-bottom);visibility:hidden;pointer-events:none;';
    document.body.appendChild(probe);
    const height = probe.offsetHeight;
    probe.remove();
    return height;
}

function pageBreakIndexForAnchor(breaks: PageBreak[], paraIndex: number, charOffset = 0): number {
    if (paraIndex < 0 || breaks.length === 0) return 0;
    let answer = 0;
    for (let i = 0; i < breaks.length; i++) {
        const br = breaks[i];
        if (br.paraIndex < paraIndex || (br.paraIndex === paraIndex && br.offset <= charOffset)) answer = i;
        else if (br.paraIndex > paraIndex) break;
    }
    return answer;
}

const readable = (paras: Paragraph[]) => paras.map(para => (para.content.includes('&') ? { ...para, content: decodeEntities(para.content) } : para));

function useHost(): Host {
    const [host, setHost] = useState(readHost);
    useEffect(() => {
        const look = () => setHost(prev => {
            const next = readHost();
            return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
        });
        look(); // 第一眼到开始盯着之间，外面可能刚好换好字体
        return followHost(look);
    }, []);
    return host;
}

const StudyApp: React.FC = () => {
    const host = useHost();
    const [books, setBooks] = useState<Book[] | null>(null);
    const booksRef = useRef<Book[]>([]);
    const booksLoadedRef = useRef(false);
    const pendingBookIdRef = useRef<number | null>(askedBook);
    const openRequestBookIdRef = useRef<number | null>(askedBook);
    const openBookRef = useRef<((book: Book) => Promise<void>) | null>(null);
    const [error, setError] = useState('');

    const [activeBook, setActiveBook] = useState<Book | null>(null);
    const reading = activeBook != null;
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [pageBreaks, setPageBreaks] = useState<PageBreak[]>([{ paraIndex: 0, offset: 0, y: 0 }]);
    const [flowBottom, setFlowBottom] = useState(0); // 整本书排到哪儿为止
    const [paginateProgress, setPaginateProgress] = useState<number | null>(null); // 非 null = 大书正在分页
    const [readingLoading, setReadingLoading] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const measureRef = useRef<HTMLDivElement>(null);
    const [allParas, setAllParas] = useState<Paragraph[]>([]);
    const [allComments, setAllComments] = useState<Comment[]>([]);
    const commentsRef = useRef<Comment[]>([]);
    commentsRef.current = allComments;
    const goneRef = useRef(new Set<number>()); // 刚删掉的：路上那趟轮询带回来的旧数据里可能还有它
    const [chapters, setChapters] = useState<{ idx: number; page: number; title: string }[]>([]);
    const [bookmark, setBookmark] = useState<Bookmark | null>(null);
    const [readerSize, setReaderSize] = useState({ width: 0, height: 0 });
    const savedParaIdxRef = useRef<number | null>(null);
    const savedCharOffsetRef = useRef(0);
    const currentPositionRef = useRef<{ page: number; paragraphIdx: number | null; charOffset: number }>({ page: 1, paragraphIdx: null, charOffset: 0 });
    const holdRef = useRef<{ para: number; offset: number } | null>(null); // 换字号、行距时抓住的那一行；翻过页才放开，不然每换一次都往回退一点
    const progressWriteTailRef = useRef<Promise<unknown>>(Promise.resolve());
    const restoringProgressRef = useRef(false);
    const visitingRef = useRef(false); // 翻过来只是看一眼批注：没接着往下读，就不动读到哪儿
    const openGenerationRef = useRef(0);
    const [readerShellHeight, setReaderShellHeight] = useState<number | null>(null);
    const shellViewportRef = useRef({ width: 0, height: 0 });
    const isCommentingRef = useRef(false);
    const syncReaderViewportRef = useRef<() => void>(() => {});
    const pendingScrollPageRef = useRef<number | null>(null);
    const pendingThreadRevealRef = useRef<number | null>(null);
    const provisionalRangeRef = useRef<{ from: number; to: number } | null>(null); // 整本还没排完：临时页表只覆盖这一截
    const suppressPageJumpRef = useRef(false);

    const [wantedNote, setWantedNote] = useState<number | null>(askedNote); // 要翻到的那句
    const [focused, setFocused] = useState<{ id: number; near: number[] } | null>(null); // 点开的那一处；同一截字上还有别的，就能换
    const [pickedNote, setPickedNote] = useState<number | null>(null);
    const [sure, setSure] = useState(false);
    const [selection, setSelection] = useState<Picked | null>(null);
    const [writing, setWriting] = useState<{ para: number; selection?: Picked; replyTo?: Comment } | null>(null);
    const [commentText, setCommentText] = useState('');
    const commentEditorRef = useRef<HTMLTextAreaElement>(null);
    const savingRef = useRef(false);
    const [newReplies, setNewReplies] = useState<ReplyNotice[]>([]);
    const lastSeenRef = useRef(0);
    const seenRef = useRef(new Set<number>()); // 比 lastSeen 还新、但已经看过的
    const [returnPoint, setReturnPoint] = useState<{ paraIdx: number; offset: number } | null>(null);
    const [leaf, setLeaf] = useState<LeafName | null>(null);
    const [showBar, setShowBar] = useState(false);
    const [marking, setMarking] = useState(false);
    const [slide, setSlide] = useState<number | null>(null);
    const [said, setSaid] = useState('');
    const say = useCallback((text: string) => setSaid(text), []);
    useEffect(() => {
        if (!said) return undefined;
        const timer = setTimeout(() => setSaid(''), 2400);
        return () => clearTimeout(timer);
    }, [said]);

    const humanName = useMemo(() => humanDisplayName(localStorage.getItem('coread-human-name')), []);
    const [residents, setResidents] = useState<Map<string, string>>(new Map());
    useEffect(() => {
        api.fetchResidents().then((d: any) => setResidents(new Map((Array.isArray(d?.residents) ? d.residents : [])
            .filter((card: any) => card.id === 'claude-code' || card.id === 'gpt')
            .map((card: any) => [card.id, card.label || card.id])))).catch(() => {});
    }, []);
    const by = useCallback((from: string) => noteBy(from, humanName, residents), [humanName, residents]);
    const owner = useCallback((id: string) => (id === 'user' ? humanName : id === 'shared' ? 'Shared' : id === 'migration' ? 'System' : by(id)), [by, humanName]);

    // 我陪读时能看见的前后文（±字符数）。真值在服务端，localStorage 只为了一开就有。
    const [contextChars, setContextCharsState] = useState(() => storedNumber('coread-context-chars', 300, 0, 5000));
    const [contextCustom, setContextCustom] = useState(() => !CONTEXT_PRESETS.includes(String(contextChars) as any));
    const contextSaveTimer = useRef<any>(null);
    const setContextChars = useCallback((value: number) => {
        if (!Number.isSafeInteger(value) || value < 0 || value > 5000) return;
        setContextCharsState(value);
        localStorage.setItem('coread-context-chars', String(value));
        clearTimeout(contextSaveTimer.current);
        contextSaveTimer.current = setTimeout(() => { api.updateSettings({ context_chars: value }).catch(() => {}); }, 500);
    }, []);
    useEffect(() => {
        api.fetchSettings().then((d: any) => {
            const value = Number(d?.context_chars);
            if (!Number.isSafeInteger(value) || value < 0 || value > 5000) return;
            setContextCharsState(value);
            localStorage.setItem('coread-context-chars', String(value));
            setContextCustom(!CONTEXT_PRESETS.includes(String(value) as any));
        }).catch(() => {});
    }, []);

    // —— 排版 ——
    const [readerFontSize, setReaderFontSize] = useState(() => storedNumber('coread-font-size', 17, 12, 24));
    const [readerBrightness, setReaderBrightness] = useState(() => storedNumber('coread-brightness', 100, 30, 100));
    const [readerMode, setReaderMode] = useState<ReaderMode>(() => storedChoice('coread-reader-mode', ['paged', 'scroll'] as const, 'paged'));
    const [readerLineSpacing, setReaderLineSpacing] = useState<ReaderLineSpacing>(() => storedChoice('coread-line-spacing', ['tight', 'normal', 'loose'] as const, 'normal'));
    const [readerMargin, setReaderMargin] = useState<ReaderMargin>(() => storedChoice('coread-page-margin', ['small', 'medium', 'large'] as const, 'small'));
    const [readerPaper, setReaderPaper] = useState<ReaderPaper>(() => storedChoice('coread-paper', PAPERS.map(({ id }) => id), localStorage.getItem('coread-night-mode') === 'true' ? 'night' : 'page'));
    const paperOf = useCallback((id: ReaderPaper) => { const paper = PAPERS.find(item => item.id === id)!; return (host.dark ? paper.dark : paper.light) || host.colors.paper; }, [host]);
    const dark = host.dark || readerPaper === 'night';
    const colors = useMemo(() => {
        const own = dark === host.dark ? host.colors : dark ? DARK : LIGHT;
        const dim = (color: string) => shadeHex(color, readerBrightness);
        return { paper: dim(paperOf(readerPaper)), ink: dim(own.ink), soft: dim(own.soft), muted: dim(own.muted), line: dim(own.line), pen: dim(own.pen) };
    }, [dark, host, paperOf, readerBrightness, readerPaper]);
    const readerLineHeight = LINE_HEIGHTS[readerLineSpacing];
    const readerSidePadding = SIDES[readerMargin];
    const type = useMemo<Type>(() => ({ size: readerFontSize, line: readerLineHeight, side: readerSidePadding, family: host.family }), [readerFontSize, readerLineHeight, readerSidePadding, host.family]);
    const imageHeight = Math.floor(readerSize.height * 0.6);

    const fragments = useMemo(() => readerPageFragments(allParas, pageBreaks, page) as PageFragment[], [allParas, pageBreaks, page]);
    const threads = useMemo(() => threadsOf(allComments) as Thread[], [allComments]);
    const thread = useMemo(() => (focused ? threads.find(({ notes }) => notes.some(({ id }) => id === focused.id)) ?? null : null), [threads, focused]);
    const picked = (thread?.notes.find(({ id }) => id === pickedNote) ?? thread?.notes.at(-1) ?? null) as Comment | null;

    const closeThread = useCallback(() => { setFocused(null); setPickedNote(null); setSure(false); }, []);
    const putAway = () => { closeThread(); setLeaf(null); setShowBar(false); setMarking(false); setSelection(null); setWriting(null); };
    const openMark = useCallback((ids: number[]) => { setFocused({ id: ids[0], near: ids }); setPickedNote(null); setSure(false); setShowBar(false); setLeaf(null); }, []);
    const tapPage = () => {
        if (writing) return;
        if (thread) { closeThread(); return; }
        if (leaf) { setLeaf(null); return; }
        if (selection) return;
        setMarking(false);
        setShowBar(prev => !prev);
    };

    useEffect(() => {
        void clearStale().catch(() => {}).then(() => loadBooks());
    }, []);

    useEffect(() => {
        if (window.parent === window) return;
        const onOpenBookMessage = (e: MessageEvent) => {
            if (e.source !== window.parent || e.data?.type !== 'morrow-coread-open-book') return;
            const bookId = Number(e.data.bookId);
            if (!Number.isInteger(bookId) || bookId < 1) return;
            if (openRequestBookIdRef.current === bookId) return;
            openRequestBookIdRef.current = bookId;
            if (!booksLoadedRef.current) {
                pendingBookIdRef.current = bookId;
                return;
            }
            const book = findBookById(booksRef.current, bookId) as Book | null;
            if (book) void openBookRef.current?.(book);
            else setError('This one is no longer on the shelf.');
        };
        window.addEventListener('message', onOpenBookMessage);
        window.parent.postMessage({ type: 'morrow-coread-ready' }, '*');
        return () => window.removeEventListener('message', onOpenBookMessage);
    }, []);

    const persistProgressPosition = (bookId: number, position: { page: number; paragraphIdx: number | null; charOffset: number }, keepalive = false) => {
        if (position.paragraphIdx === null || !Number.isSafeInteger(position.paragraphIdx)) return Promise.resolve();
        if (keepalive) {
            return api.updateBookProgress(bookId, position.paragraphIdx, position.charOffset, { keepalive: true }).catch(() => {});
        }
        const next = progressWriteTailRef.current
            .catch(() => {})
            .then(() => api.updateBookProgress(bookId, position.paragraphIdx!, position.charOffset));
        progressWriteTailRef.current = next.catch(() => {});
        return next;
    };

    // 翻页时就存了；切出去、关掉、刷新时再存一次。
    useEffect(() => {
        if (!activeBook) return undefined;
        const flush = () => { if (!visitingRef.current && !restoringProgressRef.current) void persistProgressPosition(activeBook.id, currentPositionRef.current, true); };
        const onVisibilityChange = () => { if (document.visibilityState === 'hidden') flush(); };
        window.addEventListener('pagehide', flush);
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            window.removeEventListener('pagehide', flush);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, [activeBook?.id]);

    // 我在别处写的话，几秒内出现在这页上，没看过的底下提一声。只问比看过的更新的那几条；看不见的时候不问，回来马上问。
    // lastSeen 是同步往前推的：路上那趟旧回应回来，也掀不起已经看过的。
    useEffect(() => {
        if (!activeBook) return;
        const bookId = activeBook.id;
        lastSeenRef.current = parseInt(localStorage.getItem(`book-${bookId}-last-seen`) || '0', 10) || 0;
        try { seenRef.current = new Set(JSON.parse(localStorage.getItem(`book-${bookId}-seen`) || '[]')); } catch { seenRef.current = new Set(); }
        let currentBook = true;
        const check = async () => {
            if (document.hidden) return;
            try {
                const r = await fetch(coreadPath(`/v1/books/${bookId}/new-replies?since=${lastSeenRef.current}`));
                if (!r.ok) return;
                const d = await r.json();
                if (!currentBook) return;
                const currentLastSeen = lastSeenRef.current;
                const fresh = (unreadReplies(d.replies, currentLastSeen, humanName) as ReplyNotice[]).filter(({ id }) => !seenRef.current.has(id));
                setNewReplies(prev => (prev.length === fresh.length && prev.every(({ id }, i) => id === fresh[i].id) ? prev : fresh));
                const known = new Set(commentsRef.current.map(({ id }) => id));
                const news = (d.replies ?? []).filter(({ id }: ReplyNotice) => !known.has(id) && !goneRef.current.has(id));
                if (!news.length || restoringProgressRef.current) return;
                // 一次最多带二十条；写得比这还多，就把整本的拿一遍。
                const theirs = news.length === d.replies.length && news.length >= 20 ? (await api.fetchBookDetail(bookId, 1)).comments : news.map((note: any) => ({ ...note, book_id: bookId }));
                if (currentBook) startTransition(() => setAllComments(prev => mergeComments(prev, theirs, goneRef.current)));
            } catch {}
        };
        void check();
        const interval = setInterval(check, 4000);
        document.addEventListener('visibilitychange', check);
        return () => { currentBook = false; clearInterval(interval); document.removeEventListener('visibilitychange', check); };
    }, [activeBook?.id]);

    const markSeen = (ids: number[]) => {
        if (!activeBook) return;
        const left = newReplies.filter(({ id }) => !ids.includes(id));
        if (left.length === newReplies.length) return;
        const maxId = Math.max(...newReplies.map(({ id }) => id));
        for (const id of ids) seenRef.current.add(id);
        lastSeenRef.current = Math.max(lastSeenRef.current, left.length ? Math.min(...left.map(({ id }) => id)) - 1 : maxId);
        seenRef.current = new Set([...seenRef.current].filter(id => id > lastSeenRef.current));
        localStorage.setItem(`book-${activeBook.id}-last-seen`, String(lastSeenRef.current));
        localStorage.setItem(`book-${activeBook.id}-seen`, JSON.stringify([...seenRef.current]));
        setNewReplies(left);
    };
    // 点开看到了就算看过。
    useEffect(() => { if (thread && newReplies.length) markSeen(thread.notes.map(({ id }) => id)); }, [thread, newReplies]);

    const findPageForParaIdx = (paraIdx: number, maxPages = totalPages, charOffset = 0) => {
        const targetParaIdx = Number(paraIdx);
        const targetOffset = Number(charOffset) || 0;
        let paraIndex = allParas.findIndex(p => Number(p.idx) === targetParaIdx);
        if (paraIndex < 0) paraIndex = allParas.findIndex(p => Number(p.idx) >= targetParaIdx);
        if (paraIndex < 0) return -1;
        // 二分：breaks 按 (paraIndex, offset) 单调递增
        let lo = 0, hi = Math.min(maxPages, pageBreaks.length) - 1, ans = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const br = pageBreaks[mid];
            if (br.paraIndex < paraIndex || (br.paraIndex === paraIndex && br.offset <= targetOffset)) { ans = mid; lo = mid + 1; }
            else hi = mid - 1;
        }
        return ans;
    };

    // 后台补全分页中：临时页表只覆盖当前位置附近，窗外目标等全书分页完成再跳
    const canJumpToPara = (idx: number) => {
        const pr = provisionalRangeRef.current;
        if (!pr) return true;
        const tpi = allParas.findIndex(p => Number(p.idx) >= Number(idx));
        if (tpi >= pr.from && tpi < pr.to) return true;
        say('Still setting the pages. Try again in a moment.');
        return false;
    };

    const navigateToPage = (targetPage: number) => {
        const next = Math.max(1, Math.min(totalPages, targetPage));
        if (readerMode === 'scroll') pendingScrollPageRef.current = next;
        holdRef.current = null;
        setPage(next);
    };
    // 自己翻过去的：从这儿接着读。
    const readFrom = (targetPage: number) => { visitingRef.current = false; putAway(); navigateToPage(targetPage); };

    // 翻到某一句那儿去看。原来读到哪儿记着，底下有一条路回去。
    useLayoutEffect(() => {
        if (wantedNote == null || readingLoading || allParas.length === 0) return;
        const found = threads.find(({ notes }) => notes.some(({ id }) => id === wantedNote));
        if (!found) return;
        setWantedNote(null);
        if (!canJumpToPara(found.head.paragraph_idx)) return;
        const at = findPageForParaIdx(found.head.paragraph_idx, totalPages, found.head.sel_start_idx ?? 0) + 1;
        if (at !== page) {
            const { paragraphIdx, charOffset } = currentPositionRef.current;
            if (paragraphIdx != null) setReturnPoint(prev => prev ?? { paraIdx: paragraphIdx, offset: charOffset });
            visitingRef.current = true;
            navigateToPage(at);
        }
        putAway();
        pendingThreadRevealRef.current = found.id;
        setFocused({ id: wantedNote, near: [] });
        setPickedNote(wantedNote);
    }, [wantedNote, threads, readingLoading, allParas, pageBreaks]);

    const openReplyNotice = (notice: ReplyNotice) => {
        // 通知里带的就是那条原话，还没并进来的话现在就并。
        setAllComments(prev => mergeComments(prev, [{ ...notice, book_id: activeBook?.id ?? 0 } as any], goneRef.current));
        setWantedNote(notice.id);
    };

    // 选中了一截字 → 底下出来一条 Write。手指点过去的时候选区会先被浏览器收掉，所以晚一点再撤。
    useEffect(() => {
        if (!reading) return undefined;
        const findPara = (n: Node): HTMLElement | null => (n.nodeType === Node.TEXT_NODE ? n.parentElement : n as HTMLElement)?.closest<HTMLElement>('[data-para-idx]') ?? null;
        let timer: any = null;
        const handler = () => {
            clearTimeout(timer);
            const sel = window.getSelection();
            const text = sel?.toString().trim();
            const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
            const startEl = range && findPara(range.startContainer);
            const endEl = range && findPara(range.endContainer);
            if (!sel || !text || !range || !startEl || !endEl) { timer = setTimeout(() => setSelection(null), 260); return; }
            try {
                const lengthTo = (el: HTMLElement, node: Node, offset: number) => {
                    const before = document.createRange();
                    before.selectNodeContents(el);
                    before.setEnd(node, offset);
                    return before.toString().length;
                };
                const raw = sel.toString();
                const startPara = Number(startEl.dataset.paraIdx);
                const endPara = Number(endEl.dataset.paraIdx);
                const start = Number(startEl.dataset.fragStart || 0) + lengthTo(startEl, range.startContainer, range.startOffset) + raw.length - raw.trimStart().length;
                const end = startPara === endPara ? start + text.length : Number(endEl.dataset.fragStart || 0) + lengthTo(endEl, range.endContainer, range.endOffset);
                setSelection({ startPara, endPara, text, start, end: Math.min(end, Number(endEl.dataset.fragEnd) || end) });
            } catch { setSelection(null); }
        };
        document.addEventListener('selectionchange', handler);
        return () => { clearTimeout(timer); document.removeEventListener('selectionchange', handler); };
    }, [reading]);

    const loadBooks = async () => {
        setError('');
        try {
            const d = await api.fetchBooks();
            const latestBooks = d.books || [];
            booksRef.current = latestBooks;
            booksLoadedRef.current = true;
            setBooks(latestBooks);
            const pendingBookId = pendingBookIdRef.current;
            if (pendingBookId == null) return;
            pendingBookIdRef.current = null;
            const pendingBook = findBookById(latestBooks, pendingBookId) as Book | null;
            if (pendingBook) await openBookRef.current?.(pendingBook);
            else setError('This one is no longer on the shelf.');
        } catch (e: any) { setError(`Could not open the shelf: ${e.message}`); }
    };

    const openBook = async (book: Book) => {
        const generation = ++openGenerationRef.current;
        setActiveBook(book);
        setReadingLoading(true);
        setPage(1); setTotalPages(1); setPageBreaks([{ paraIndex: 0, offset: 0, y: 0 }]); setPaginateProgress(null);
        setAllParas([]); setAllComments([]); setChapters([]); setReturnPoint(null); setNewReplies([]); setError('');
        setCommentText(localStorage.getItem(`book-${book.id}-draft`) || '');
        putAway();
        setBookmark(book.bookmark_page != null && book.bookmark_paragraph_idx != null ? {
            page: book.bookmark_page,
            paragraph_idx: book.bookmark_paragraph_idx,
            char_offset: book.bookmark_offset || 0,
        } : null);
        currentPositionRef.current = { page: 1, paragraphIdx: null, charOffset: 0 };
        holdRef.current = null;
        provisionalRangeRef.current = null;
        visitingRef.current = false;
        restoringProgressRef.current = true;
        savedParaIdxRef.current = Number.isSafeInteger(Number(book.current_page)) ? Number(book.current_page) : null;
        savedCharOffsetRef.current = Number.isSafeInteger(Number(book.current_offset)) ? Number(book.current_offset) : 0;
        api.fetchBookBookmark(book.id).then((d: any) => {
            if (openGenerationRef.current === generation) setBookmark(d.bookmark || null);
        }).catch(() => {});
        // 从书架点着哪一句进来的，第一眼就翻在那一页。
        const aim = (comments: Comment[]) => {
            const head = wantedNote == null ? null : threadsOf(comments).find(({ notes }: any) => notes.some(({ id }: any) => id === wantedNote))?.head;
            if (!head) return;
            if (book.current_page != null) setReturnPoint({ paraIdx: savedParaIdxRef.current ?? 0, offset: savedCharOffsetRef.current });
            savedParaIdxRef.current = head.paragraph_idx;
            savedCharOffsetRef.current = head.sel_start_idx ?? 0;
            visitingRef.current = true;
        };
        try {
            const totalParas = Math.max(1, book.total_paragraphs || 0);
            const paraCacheKey = `paras-v1-${book.id}`;
            const commentCacheKey = `comments-v1-${book.id}`;
            let cacheHit = false;
            // 段落内容也进 IndexedDB：二次打开跳过网络拉取（大书13万段逐块拉要约1-2分钟）
            try {
                const cached = await idbGetParas(paraCacheKey);
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (parsed.totalParas === totalParas && Array.isArray(parsed.paragraphs) && parsed.paragraphs.length > 0) {
                        const cachedComments = await idbGetParas(commentCacheKey);
                        const comments: Comment[] = cachedComments ? JSON.parse(cachedComments) : [];
                        aim(comments);
                        setAllComments(comments);
                        setAllParas(readable(parsed.paragraphs));
                        cacheHit = true;
                        api.fetchBookDetail(book.id, 1).then((d: any) => {
                            if (openGenerationRef.current !== generation) return;
                            if (Array.isArray(d.comments)) {
                                setAllComments(prev => mergeComments(prev.filter(({ id }) => !comments.some(old => old.id === id)), d.comments, goneRef.current)); // 等它的这会儿刚写的、刚删的都算数
                                idbSetParas(commentCacheKey, JSON.stringify(d.comments)).catch(() => {});
                            }
                            if (d.bookmark) setBookmark(d.bookmark);
                        }).catch(() => {});
                    }
                }
            } catch {}
            if (!cacheHit) {
                // 全书分块并发拉取（限流），批注随块合并。
                const rawParas: Paragraph[] = [];
                const fetchedComments: Comment[] = [];
                const seenCommentIds = new Set<number>();
                const chunkStarts: number[] = [];
                for (let start = 0; start < totalParas; start += PARA_FETCH_CHUNK) chunkStarts.push(start);
                const chunkResults: any[] = new Array(chunkStarts.length);
                let nextChunk = 0;
                const fetchWorker = async () => {
                    while (nextChunk < chunkStarts.length) {
                        const i = nextChunk++;
                        chunkResults[i] = await api.fetchBookSlice(book.id, chunkStarts[i], PARA_FETCH_CHUNK);
                    }
                };
                await Promise.all(Array.from({ length: Math.min(4, chunkStarts.length) }, fetchWorker));
                if (openGenerationRef.current !== generation) return;
                for (const d of chunkResults) {
                    if (!d) continue;
                    rawParas.push(...(d.paragraphs || []));
                    for (const cmt of (d.comments || []) as Comment[]) {
                        if (!seenCommentIds.has(cmt.id)) { seenCommentIds.add(cmt.id); fetchedComments.push(cmt); }
                    }
                }
                const isEpubJunk = (s: string) => /^(1UR057|Cover|封面|插图|导航|书名页|制作信息|Contents|[A-Z0-9]{3,10}(-\d+)?)$/.test(s.trim());
                const allP: Paragraph[] = rawParas.filter((p: Paragraph) => !isEpubJunk(p.content));
                // 书里自带的目录（「目录」和它后面连着的章名）不当正文
                const tocRe = /^(#\s*)?目录$/;
                const chRe = /^(第[\d一二三四五六七八九十百千万]+[章节回部篇]|序章|序$|终章|后记|尾声|附录|解说)/;
                let tocZone = false;
                const filtered = allP.filter(p => {
                    const t = p.content.trim();
                    if (tocRe.test(t)) { tocZone = true; return false; }
                    if (tocZone) { if (chRe.test(t) || t === '') return false; tocZone = false; }
                    return true;
                });
                aim(fetchedComments);
                setAllComments(fetchedComments);
                setAllParas(readable(filtered));
                // 有内容时 loading 由分页 effect 跳页完成后关闭——这里提前关会先露出第1页再跳（闪烁）
                if (filtered.length === 0) {
                    restoringProgressRef.current = false;
                    setReadingLoading(false);
                }
                idbSetParas(paraCacheKey, JSON.stringify({ paragraphs: filtered, totalParas })).catch(() => {});
                idbSetParas(commentCacheKey, JSON.stringify(fetchedComments)).catch(() => {});
            }
        } catch (e: any) { setError(`Could not open this one: ${e.message}`); setReadingLoading(false); }
        api.fetchBookToc(book.id).then(d => { if (openGenerationRef.current === generation) setChapters(d.chapters || []); }).catch(() => {});
    };
    openBookRef.current = openBook;

    // Morrow deliberately resizes its layout viewport for the chat composer when
    // the Android keyboard opens. Inside Palimpsest we keep the reading paper at
    // its pre-keyboard height and expose only the obscured bottom inset to the
    // detached annotation editor. The iframe viewport clips the paper; it never
    // participates in reflow or pagination while typing.
    useLayoutEffect(() => {
        if (!reading || !rootRef.current) {
            shellViewportRef.current = { width: 0, height: 0 };
            setReaderShellHeight(null);
            rootRef.current?.style.setProperty('--keyboard-inset', '0px');
            return;
        }
        const root = rootRef.current;
        const viewport = window.visualViewport;
        const readVisibleHeight = () => Math.round(Math.min(
            window.innerHeight,
            viewport ? viewport.offsetTop + viewport.height : window.innerHeight,
        ));
        const lockCurrentViewport = () => {
            const width = Math.round(window.innerWidth || root.clientWidth);
            const height = Math.round(root.getBoundingClientRect().height || window.innerHeight);
            shellViewportRef.current = { width, height };
            setReaderShellHeight(height);
            rootRef.current?.style.setProperty('--keyboard-inset', '0px');
        };
        lockCurrentViewport();

        const onViewportChange = () => {
            const width = Math.round(window.innerWidth || root.clientWidth);
            const locked = shellViewportRef.current;
            const visibleHeight = readVisibleHeight();
            if (isCommentingRef.current) {
                // Keyboard animation can emit many resize/scroll events and a
                // few pixels of width jitter. Move only the detached editor;
                // leave the paper and pagination at their pre-keyboard shape.
                if (Math.abs(width - locked.width) <= 80) {
                    rootRef.current?.style.setProperty('--keyboard-inset', `${Math.max(0, locked.height - visibleHeight)}px`);
                    return;
                }
            }
            if (!locked.height || Math.abs(width - locked.width) > 2) {
                shellViewportRef.current = { width, height: visibleHeight };
                setReaderShellHeight(visibleHeight);
                rootRef.current?.style.setProperty('--keyboard-inset', '0px');
                return;
            }
            rootRef.current?.style.setProperty('--keyboard-inset', `${Math.max(0, locked.height - visibleHeight)}px`);
        };
        syncReaderViewportRef.current = onViewportChange;
        window.addEventListener('resize', onViewportChange);
        viewport?.addEventListener('resize', onViewportChange);
        viewport?.addEventListener('scroll', onViewportChange);
        return () => {
            window.removeEventListener('resize', onViewportChange);
            viewport?.removeEventListener('resize', onViewportChange);
            viewport?.removeEventListener('scroll', onViewportChange);
            syncReaderViewportRef.current = () => {};
        };
    }, [reading]);

    useLayoutEffect(() => {
        isCommentingRef.current = writing !== null;
        if (writing === null) syncReaderViewportRef.current();
    }, [writing]);

    const lockedHeightRef = useRef<number>(0);
    const lockedWidthRef = useRef<number>(0);
    useLayoutEffect(() => {
        if (!reading || !contentRef.current) return;
        const el = contentRef.current;
        let frame = 0;
        const update = (initial = false) => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                const width = Math.round(el.clientWidth);
                const height = Math.max(0, Math.round(el.clientHeight - PAGE_TOP - CHAPTER_GAP_BOTTOM - getSafeAreaBottom()));
                if (!initial && isCommentingRef.current && Math.abs(width - lockedWidthRef.current) <= 80) return;
                const widthChanged = Math.abs(width - lockedWidthRef.current) > 2;
                if (lockedHeightRef.current === 0 || initial || widthChanged) {
                    lockedHeightRef.current = height;
                    lockedWidthRef.current = width;
                }
                setReaderSize(prev => {
                    if (prev.width === width && prev.height === lockedHeightRef.current) return prev;
                    return { width, height: lockedHeightRef.current };
                });
            });
        };
        update(true);
        const onResize = () => update(false);
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => onResize()) : null;
        ro?.observe(el);
        window.addEventListener('resize', onResize);
        return () => {
            cancelAnimationFrame(frame);
            ro?.disconnect();
            window.removeEventListener('resize', onResize);
            lockedHeightRef.current = 0;
            lockedWidthRef.current = 0;
        };
    }, [reading]);

    const readerContentWidth = Math.max(1, readerSize.width - readerSidePadding * 2);

    // 同书只存一份分页缓存，value里带测量时的尺寸，读取时容差校验。
    // 不能把精确像素拼进key：手机WebView每次打开视口差±几px，key永远miss，导致每次进书全书重新measure。
    // 所有影响断行/页高的阅读配置都进入签名。背景和阅读方式不影响 page breaks，因此不应制造无意义的缓存副本。
    const paginationLayoutSignature = `fs${readerFontSize}-lh${readerLineSpacing}-mg${readerMargin}-ff${host.family.split(',')[0].replace(/\W+/g, '')}`;
    const paginationCacheKey = activeBook ? `pagebreaks-v5-${activeBook.id}-${paginationLayoutSignature}` : '';
    const imgHeightCache = useRef<Map<string, number>>(new Map());

    // 量的这一块和 PageSheet 画出来的用同一套 class，只有字体换成只装西文标点的那份。
    const buildMeasureBlock = (para: Paragraph, sourceIdx: number, start: number, end: number) => {
        const kind = paraKind(para.content);
        const outer = document.createElement('div');
        outer.style.marginTop = `${kind.chapter && start === 0 && sourceIdx > 0 ? CHAPTER_GAP_TOP : 0}px`;
        outer.style.marginBottom = `${gapAfter(kind)}px`;
        const imgMatch = para.content.match(/^\[IMG:([^\]]+)\]$/);
        if (imgMatch && start === 0) {
            const cachedH = imgHeightCache.current.get(imgMatch[1]);
            const imgEl = document.createElement('div');
            imgEl.style.height = `${cachedH ? Math.min(cachedH, imageHeight) : imageHeight}px`;
            outer.appendChild(imgEl);
            return outer;
        }
        const inner = document.createElement('p');
        inner.className = paraClass(kind) ?? '';
        inner.textContent = stripReaderHeading(para.content).slice(start, end) || ' ';
        Object.assign(inner.style, paraStyle(kind, type, start > 0));
        outer.appendChild(inner);
        return outer;
    };

    useEffect(() => {
        if (!activeBook || !measureRef.current || allParas.length === 0 || readerContentWidth <= 1 || readerSize.height <= 0) return;
        let cancelled = false;
        const { paragraphIdx, charOffset } = currentPositionRef.current;
        if (paragraphIdx !== null) holdRef.current ??= { para: paragraphIdx, offset: charOffset };
        const anchor = () => (savedParaIdxRef.current !== null ? { para: savedParaIdxRef.current, offset: savedCharOffsetRef.current }
            : holdRef.current ?? { para: currentPositionRef.current.paragraphIdx ?? allParas[0]?.idx ?? 0, offset: currentPositionRef.current.charOffset });
        const run = async () => {
            const rule = await borrowFont(type.family);
            await new Promise<void>(r => requestAnimationFrame(() => r()));
            if (cancelled || !measureRef.current) return;

            if (allParas.length <= PROGRESSIVE_MEASURE_THRESHOLD) {
                const imgParas = allParas.filter(p => /^\[IMG:([^\]]+)\]$/.test(p.content));
                const loadPromises = imgParas.map(p => {
                    const m = p.content.match(/^\[IMG:([^\]]+)\]$/);
                    if (!m || imgHeightCache.current.has(m[1])) return Promise.resolve();
                    return new Promise<void>(resolve => {
                        const img = new Image();
                        img.onload = () => {
                            const maxW = readerContentWidth;
                            const scale = Math.min(maxW / img.naturalWidth, imageHeight / img.naturalHeight, 1);
                            imgHeightCache.current.set(m![1], img.naturalHeight * scale);
                            resolve();
                        };
                        img.onerror = () => resolve();
                        img.src = api.imageUrl(activeBook!.id, m[1]);
                    });
                });
                await Promise.all(loadPromises);
            }
            if (cancelled || !measureRef.current) return;

            const measurer = measureRef.current;
            measurer.innerHTML = '';
            measurer.style.width = `${readerContentWidth}px`;
            measurer.style.fontFamily = rule;
            const maxHeight = Math.max(100, readerSize.height - 8);
            const progressive = allParas.length > PROGRESSIVE_MEASURE_THRESHOLD;
            provisionalRangeRef.current = null;

            // 一次换上：页表、翻到哪页、撤掉 Opening 都在同一帧，先换页表会闪过一张别的页，还会把错的进度记下来。
            const settle = async (breaks: PageBreak[], bottom: number) => {
                const aim = () => { const { para, offset } = anchor(); return 1 + pageBreakIndexForAnchor(breaks, allParas.findIndex(p => p.idx >= para), offset); };
                // 眼前这一页的字先到，免得翻开时一片一片地换字。
                const words = (readerPageFragments(allParas, breaks, aim()) as PageFragment[]).map(({ content }) => content).join('');
                await Promise.race([document.fonts.load(`${type.size}px ${type.family}`, words || ' ').catch(() => {}), new Promise(done => setTimeout(done, 600))]);
                if (cancelled) return false;
                if (!suppressPageJumpRef.current) setPage(aim());
                setPageBreaks(breaks);
                setFlowBottom(bottom);
                setTotalPages(Math.max(1, breaks.length));
                savedParaIdxRef.current = null;
                savedCharOffsetRef.current = 0;
                restoringProgressRef.current = false;
                setReadingLoading(false);
                return true;
            };

            // 后手优化判定——缓存miss且锚点够靠后时，先快速分当前位置±PROVISIONAL_WIN段的临时页
            // 立即可读，全书分页随后照常从0跑完后替换
            const anchorPi0 = allParas.findIndex(p => p.idx >= anchor().para);
            const useProvisional = progressive && !suppressPageJumpRef.current && anchorPi0 > PROVISIONAL_WIN;

            // Try cache first（IndexedDB 主存；localStorage 里的旧缓存读出后迁移进IDB）
            if (paginationCacheKey) {
                try {
                    let cached = await idbGet(paginationCacheKey);
                    if (cancelled) return;
                    if (!cached) {
                        cached = localStorage.getItem(paginationCacheKey);
                        if (cached) idbSet(paginationCacheKey, cached);
                    }
                    if (cached) {
                        const { breaks: cachedBreaks, bottom, paraCount, width: cw, height: ch, layoutSignature } = JSON.parse(cached);
                        // 尺寸容差：宽±2px严格（影响断行）；高±80px宽松——高度只影响每页容量/页尾留白，
                        // 大书重测要约1分钟，手机WebView每次打开视口抖几十px不该触发重分页
                        const sizeOk = typeof cw === 'number' && typeof ch === 'number'
                            && Math.abs(cw - readerContentWidth) <= 2 && Math.abs(ch - readerSize.height) <= 80;
                        if (sizeOk && layoutSignature === paginationLayoutSignature && paraCount === allParas.length && typeof bottom === 'number' && Array.isArray(cachedBreaks) && cachedBreaks.length > 0) {
                            await settle(cachedBreaks, bottom);
                            return;
                        }
                    } else if (progressive) {
                        if (useProvisional) say('A long one. Setting the rest of its pages.');
                    }
                } catch {}
            }

            const breaks: PageBreak[] = [{ paraIndex: 0, offset: 0, y: 0 }];

            // 连续排版 → 每块一次 layout，之后几何读取走缓存（layout 干净时读 rect 零 reflow）。
            // 旧算法逐段试塞，每段一次同步reflow，几千段=首开十几秒。
            // 切点全部落在行边界，所以续段在下一页重排时断行不变，几何坐标保持连续。
            // 大书（>PROGRESSIVE_MEASURE_THRESHOLD 段）分块挂载测量：块间让出主线程并更新进度，
            // 避免十几万段一次性 append 的内存峰值与长时间卡死；跨块用锚点段对齐逻辑纵坐标。
            const chapterTopGap = (i: number) =>
                isChapterStart(allParas[i].content) && i > 0 ? CHAPTER_GAP_TOP : 0;

            const measureRange = document.createRange();
            const charTop = (node: Text, at: number) => {
                measureRange.setStart(node, Math.min(at, node.length));
                measureRange.setEnd(node, Math.min(at + 1, node.length));
                return measureRange.getBoundingClientRect().top;
            };

            let blocks: HTMLElement[] = [];
            let blockRects: DOMRect[] = [];
            let chunkBase = 0;    // 当前块首段的数组下标
            let blockOffset = 0;  // 锚点段占位（1）或无（0）
            let rectShift = 0;    // 逻辑纵坐标 = DOM rect 读数 + rectShift
            let chunkEnd = 0;     // 当前块末段下标（不含）

            const blockIdx = (i: number) => i - chunkBase + blockOffset;
            const rectBottom = (i: number) => blockRects[blockIdx(i)].bottom + rectShift;
            const rectTop = (i: number) => blockRects[blockIdx(i)].top + rectShift;

            // 挂载 [from, from+MEASURE_CHUNK) 的测量块；anchorIdx=上一块末段（保留在容器顶做新旧坐标系对齐）
            const mountChunk = (from: number, anchorIdx: number | null, anchorLogicalBottom: number | null) => {
                measurer.innerHTML = '';
                blocks = [];
                if (anchorIdx != null && anchorIdx >= 0 && anchorIdx < from) {
                    const t0 = stripReaderHeading(allParas[anchorIdx].content);
                    blocks.push(buildMeasureBlock(allParas[anchorIdx], anchorIdx, 0, t0.length));
                }
                blockOffset = blocks.length;
                const to = Math.min(allParas.length, from + MEASURE_CHUNK);
                for (let i = from; i < to; i++) {
                    const t = stripReaderHeading(allParas[i].content);
                    blocks.push(buildMeasureBlock(allParas[i], i, 0, t.length));
                }
                for (const b of blocks) measurer.appendChild(b);
                blockRects = blocks.map(b => b.getBoundingClientRect());
                chunkBase = from;
                if (anchorIdx != null && anchorLogicalBottom != null && blockRects.length > 0) {
                    rectShift = anchorLogicalBottom - blockRects[0].bottom;
                }
            };

            const innerTextNode = (i: number): Text | null => {
                const inner = blocks[blockIdx(i)]?.firstElementChild;
                const node = inner?.firstChild;
                return node && node.nodeType === Node.TEXT_NODE ? (node as Text) : null;
            };

            // 前o个字符的包络底（逻辑纵坐标，单调递增），layout干净时读rect零reflow
            const bottomAt = (textNode: Text, o: number) => {
                measureRange.setStart(textNode, 0);
                measureRange.setEnd(textNode, Math.min(o, textNode.length));
                return measureRange.getBoundingClientRect().bottom + rectShift;
            };
            // 排满到limitY的最大行尾offset；一行都放不下返回0
            const lineCut = (i: number, limitY: number): number => {
                const textNode = innerTextNode(i);
                if (!textNode || textNode.length === 0) return 0;
                const len = textNode.length;
                if (bottomAt(textNode, len) <= limitY) return len;
                let lo = 1, hi = len, best = 0;
                while (lo <= hi) {
                    const mid = (lo + hi) >> 1;
                    if (bottomAt(textNode, mid) <= limitY) { best = mid; lo = mid + 1; }
                    else hi = mid - 1;
                }
                return best;
            };

            // 段 i 不在已挂载块内时换块：保留 i-1 段做锚点，逻辑纵坐标无缝接续；大书块间让出主线程
            const ensureChunk = async (i: number): Promise<boolean> => {
                if (i >= allParas.length || i < chunkEnd) return true;
                const anchorLogicalBottom = i > 0 ? rectBottom(i - 1) : 0;
                if (progressive) {
                    setPaginateProgress(Math.min(0.99, i / allParas.length));
                    await new Promise<void>(r => setTimeout(r, 0));
                    if (cancelled || !measureRef.current) return false;
                }
                mountChunk(i, i > 0 ? i - 1 : null, anchorLogicalBottom);
                chunkEnd = i + blocks.length - blockOffset;
                return true;
            };

            // 后手优化：临时页只按段界切（不做段中切分），与最终页表允许有出入，很快会被全书分页替换
            let provisionalShown = false;
            if (useProvisional) {
                const wFrom = anchorPi0 - PROVISIONAL_WIN;
                const wTo = Math.min(allParas.length, anchorPi0 + PROVISIONAL_WIN);
                const wb: PageBreak[] = [{ paraIndex: wFrom, offset: 0, y: 0 }];
                let i = wFrom;
                let wCursor = 0;
                let wGuard = 0;
                while (i < wTo && wGuard++ < 10000) {
                    if (i >= chunkEnd) {
                        mountChunk(i, i > wFrom ? i - 1 : null, i > wFrom ? rectBottom(i - 1) : 0);
                        chunkEnd = i + blocks.length - blockOffset;
                        if (i === wFrom) wb[0].y = wCursor = rectTop(wFrom) - chapterTopGap(wFrom);
                        await new Promise<void>(r => setTimeout(r, 0)); // 块间让出主线程
                        if (cancelled || !measureRef.current) return;
                        continue;
                    }
                    const limitY = wCursor + maxHeight + 1;
                    let pageHasContent = false;
                    while (i < chunkEnd && i < wTo) {
                        if (i > wFrom && isChapterStart(allParas[i].content) && pageHasContent) break;
                        if (rectBottom(i) <= limitY) { i++; pageHasContent = true; continue; }
                        // 整段/图片放不下：空页硬放（防死循环），否则推下一页
                        if (!pageHasContent) { i++; }
                        break;
                    }
                    if (i >= wTo || i >= chunkEnd) continue;
                    if (wb[wb.length - 1].paraIndex === i) break; // 没推进，防死循环
                    wCursor = rectTop(i) - chapterTopGap(i);
                    wb.push({ paraIndex: i, offset: 0, y: wCursor });
                }
                if (wb.length > 1) {
                    provisionalShown = true;
                    provisionalRangeRef.current = { from: wFrom, to: wTo };
                    // 锚点用掉，立即可读；整本照常往下排，排完按那时读到的地方重新对位
                    if (!(await settle(wb, rectBottom(Math.min(i, chunkEnd) - 1) + PARA_GAP))) return;
                }
            }

            let pi = 0, off = 0;
            mountChunk(0, null, null);
            chunkEnd = blocks.length;
            let cursorY = blocks.length ? rectTop(0) - chapterTopGap(0) : 0;
            breaks[0].y = cursorY;
            if (progressive) setPaginateProgress(0);
            let guard = 0;
            while (pi < allParas.length && guard++ < 100000) {
                if (!(await ensureChunk(pi))) return;
                const limitY = cursorY + maxHeight + 1; // +1对齐旧算法的subpixel容差
                let pageHasContent = false;
                while (pi < chunkEnd && pi < allParas.length) {
                    const isImg = /^\[IMG:[^\]]+\]$/.test(allParas[pi].content);
                    if (off === 0 && pi > 0 && isChapterStart(allParas[pi].content) && pageHasContent) break;
                    if (rectBottom(pi) <= limitY) {
                        pi++; off = 0; pageHasContent = true; continue;
                    }
                    if (isImg) {
                        // 图片不可拆；单独成页也放不下就硬放（imgMaxH≤0.6页高，实际必放得下）
                        if (!pageHasContent) { pi++; off = 0; pageHasContent = true; }
                        break;
                    }
                    const cut = lineCut(pi, limitY);
                    if (cut <= off) break; // 一行都进不来，整段推下页
                    if (cut >= (innerTextNode(pi)?.length ?? 0)) { // 文本全放下了（块底差subpixel）
                        pi++; off = 0; pageHasContent = true; continue;
                    }
                    // widow control: 段从头开始且只塞得下<4字且页内已有内容 → 整段推下页
                    if (off === 0 && cut < 4 && pageHasContent) break;
                    off = cut;
                    pageHasContent = true;
                    break;
                }
                if (pi >= allParas.length) break;
                if (pi >= chunkEnd) continue; // 块用完但页未填满：换块（ensureChunk）后继续填当前页
                const last = breaks[breaks.length - 1];
                if (last.paraIndex === pi && last.offset === off) break; // 没推进，防死循环
                // 段中切点：下一页顶 = 切点字符所在那一行的行顶
                const textNode = off > 0 ? innerTextNode(pi)! : null;
                cursorY = textNode ? rectTop(pi) + charTop(textNode, off) - charTop(textNode, 0) : rectTop(pi) - chapterTopGap(pi);
                breaks.push({ paraIndex: pi, offset: off, y: cursorY });
            }
            const flowEnd = chunkEnd >= allParas.length ? rectBottom(allParas.length - 1) + PARA_GAP : cursorY + maxHeight;
            measurer.innerHTML = ''; // 测量节点用完即清

            if (cancelled) return;
            provisionalRangeRef.current = null; // 最终页表替换临时页表，解除窗外跳转拦截
            if (!(await settle(breaks, flowEnd))) return;
            setPaginateProgress(null);
            if (provisionalShown) say('All its pages are set.');
            if (paginationCacheKey) {
                const payload = JSON.stringify({
                    breaks, bottom: flowEnd, paraCount: allParas.length,
                    width: readerContentWidth, height: readerSize.height, layoutSignature: paginationLayoutSignature,
                });
                // 清掉旧版精确像素key（pagebreaks-id-w-h），防localStorage堆积
                try {
                    for (let i = localStorage.length - 1; i >= 0; i--) {
                        const k = localStorage.key(i);
                        if (k && k.startsWith('pagebreaks-') && !k.startsWith('pagebreaks-v5-')) localStorage.removeItem(k);
                    }
                } catch {}
                // 主存 IndexedDB（配额足够，大书几百KB没问题）；写成功后清掉 localStorage 旧副本释放配额
                const idbOk = await idbSet(paginationCacheKey, payload);
                if (cancelled) return;
                if (idbOk) {
                    try { localStorage.removeItem(paginationCacheKey); } catch {}
                } else {
                    // 后手：IDB 不可用（隐私模式/老WebView）退回 localStorage；
                    // 配额满（大书缓存约几百KB，多本累计可能超限）则清掉其它书的分页缓存重试一次
                    try {
                        localStorage.setItem(paginationCacheKey, payload);
                    } catch {
                        try {
                            for (let i = localStorage.length - 1; i >= 0; i--) {
                                const k = localStorage.key(i);
                                if (k && k.startsWith('pagebreaks-v5-') && k !== paginationCacheKey) localStorage.removeItem(k);
                            }
                            localStorage.setItem(paginationCacheKey, payload);
                        } catch {}
                    }
                }
            }
        };
        run();
        return () => { cancelled = true; };
    }, [activeBook?.id, allParas, readerContentWidth, readerSize.height, type]);

    useEffect(() => {
        if (allParas.length === 0 || pageBreaks.length === 0) return undefined;
        if (page > pageBreaks.length && !suppressPageJumpRef.current) { setPage(pageBreaks.length); return undefined; }
        const start = pageBreaks[page - 1] || { paraIndex: 0, offset: 0 };
        const first = fragments[0];
        currentPositionRef.current = { page, paragraphIdx: first?.idx ?? null, charOffset: first && first.sourceIdx === start.paraIndex ? first.startOffset : 0 };
        if (!activeBook || !first || restoringProgressRef.current || visitingRef.current) return undefined;
        if (readerMode === 'paged') { void persistProgressPosition(activeBook.id, currentPositionRef.current).catch(() => {}); return undefined; }
        const timer = setTimeout(() => { void persistProgressPosition(activeBook.id, currentPositionRef.current).catch(() => {}); }, 280);
        return () => clearTimeout(timer);
    }, [page, pageBreaks, allParas, activeBook?.id, readerMode]);

    // 下一页用得到的那几片字先拿来，翻过去字就在。
    useEffect(() => {
        if (readingLoading) return;
        const next = (readerPageFragments(allParas, pageBreaks, Math.min(totalPages, page + 1)) as PageFragment[]).map(({ content }) => content).join('');
        if (next) document.fonts.load(`${type.size}px ${type.family}`, next).catch(() => {});
    }, [page, pageBreaks, readingLoading, type]);

    // —— 滚动模式 —— 每一页在整卷里的高度是量出来的，照着摆就行，不用再去量屏幕上的。
    const flowTop = pageBreaks[0]?.y ?? 0;
    const flowAt = (index: number) => (index < pageBreaks.length ? pageBreaks[index].y : flowBottom) - flowTop;
    const scrollWindow = virtualPageRange(page, totalPages, SCROLL_PAGE_OVERSCAN);
    useLayoutEffect(() => {
        const scroller = contentRef.current;
        if (!scroller || readingLoading) return;
        if (readerMode === 'scroll') scroller.scrollTop = flowAt(page - 1);
        else scroller.scrollTop = 0;
        pendingScrollPageRef.current = null;
    }, [pageBreaks, readerMode, readingLoading]);
    useLayoutEffect(() => {
        const scroller = contentRef.current;
        if (!scroller || readingLoading) return;
        if (readerMode === 'paged') scroller.scrollTop = 0;
        else if (pendingScrollPageRef.current != null) scroller.scrollTop = flowAt(pendingScrollPageRef.current - 1);
        pendingScrollPageRef.current = null;
        fadeEdges();
    }, [page, readerMode, readingLoading]);

    // 只有明说要翻到某一句时，才在自己的 scroller 里挪过去；键盘、保存都不会引起滚动。
    useLayoutEffect(() => {
        const threadId = pendingThreadRevealRef.current;
        const container = contentRef.current;
        if (threadId == null || !container) return;
        const target = container.querySelector<HTMLElement>(`.mark[data-threads~="${threadId}"]`);
        if (!target) return;
        const box = container.getBoundingClientRect();
        const spot = target.getBoundingClientRect();
        if (spot.top < box.top + 24 || spot.bottom > box.bottom - 120) container.scrollTop += spot.top - box.top - box.height / 4;
        pendingThreadRevealRef.current = null;
    }, [focused, page, fragments]);

    const fadeEdges = () => {
        const scroller = contentRef.current;
        if (!scroller) return;
        const flowing = readerMode === 'scroll';
        scroller.classList.toggle('fade-scroll-top', flowing && scroller.scrollTop > 8);
        scroller.classList.toggle('fade-scroll-bottom', flowing && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1);
    };
    const handleReaderScroll = () => {
        const scroller = contentRef.current;
        if (readerMode !== 'scroll' || !scroller || readingLoading) return;
        fadeEdges();
        if (pendingScrollPageRef.current != null) return;
        const at = scroller.scrollTop + 48;
        let lo = 0, hi = pageBreaks.length - 1, seen = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (flowAt(mid) <= at) { seen = mid; lo = mid + 1; } else hi = mid - 1;
        }
        if (seen + 1 === page) return;
        visitingRef.current = false;
        holdRef.current = null;
        setPage(seen + 1);
    };

    const goPage = (delta: number) => {
        const next = Math.max(1, Math.min(totalPages, page + delta));
        if (next !== page) readFrom(next);
    };
    const touchStart = useRef<{ x: number; y: number; t: number } | null>(null);
    const swipe = readerMode === 'paged' && !thread && {
        onTouchStart: (e: React.TouchEvent) => { touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() }; },
        onTouchEnd: (e: React.TouchEvent) => {
            const from = touchStart.current;
            touchStart.current = null;
            if (!from) return;
            const dx = e.changedTouches[0].clientX - from.x;
            const dy = e.changedTouches[0].clientY - from.y;
            if (Date.now() - from.t > 500 || Math.abs(dy) > Math.abs(dx) || Math.abs(dx) < 60) return;
            goPage(dx < 0 ? 1 : -1);
        },
    };

    // —— 写 ——
    const write = (next: { para: number; selection?: Picked; replyTo?: Comment }) => {
        setWriting(next);
        setSelection(null);
        setShowBar(false);
        window.getSelection()?.removeAllRanges();
    };
    useLayoutEffect(() => {
        if (writing) commentEditorRef.current?.focus({ preventScroll: true });
    }, [writing]);
    // 写到一半收起来、合上书、app 自己刷新，字都不能丢。存了或者取消了才清。
    useEffect(() => {
        if (!activeBook) return;
        const key = `book-${activeBook.id}-draft`;
        if (commentText.trim()) localStorage.setItem(key, commentText); else localStorage.removeItem(key);
    }, [commentText, activeBook?.id]);

    const handleAddComment = async (e?: React.FormEvent) => {
        e?.preventDefault();
        const content = commentText.trim();
        if (!activeBook || !writing || !content || savingRef.current) return;
        const { para, selection: over, replyTo } = writing;
        savingRef.current = true;
        try {
            const place = { sel_start_idx: over?.start, sel_end_idx: over?.end, sel_end_para_idx: over && over.endPara !== over.startPara ? over.endPara : undefined };
            const result = await api.addBookComment(activeBook.id, {
                paragraph_idx: para, content, from_who: humanName, origin: 'human',
                selected_text: over?.text, ...place, reply_to: replyTo?.id,
            } as any);
            const newComment: Comment = {
                id: result.id, book_id: activeBook.id, paragraph_idx: para,
                sel_start_idx: place.sel_start_idx ?? null, sel_end_idx: place.sel_end_idx ?? null, sel_end_para_idx: place.sel_end_para_idx ?? null,
                selected_text: over?.text ?? null, from_who: humanName, content, created_at: new Date().toISOString(), reply_to: replyTo?.id ?? null,
            };
            suppressPageJumpRef.current = true;
            setCommentText('');
            setWriting(null);
            // 写完就看见它立在那儿。
            setFocused(prev => ({ id: newComment.id, near: prev?.near ?? [] }));
            setPickedNote(newComment.id);
            setAllComments(prev => mergeComments(prev, [newComment]));
            idbSetParas(`comments-v1-${activeBook.id}`, JSON.stringify([...allComments, newComment])).catch(() => {});
            setTimeout(() => { suppressPageJumpRef.current = false; }, 500);
        } catch (e: any) { say(`Not saved: ${e.message}`); }
        savingRef.current = false;
    };

    const handleDeleteComment = async (cmt: Comment) => {
        if (!activeBook) return;
        try {
            await api.deleteBookComment(cmt.id);
            goneRef.current.add(cmt.id);
            const left = allComments.filter(({ id }) => id !== cmt.id);
            const near = thread?.notes.find(({ id }) => id !== cmt.id);
            setAllComments(prev => prev.filter(({ id }) => id !== cmt.id));
            setPickedNote(null); setSure(false);
            setFocused(prev => (prev && near ? { ...prev, id: near.id } : null));
            idbSetParas(`comments-v1-${activeBook.id}`, JSON.stringify(left)).catch(() => {});
        } catch (e: any) { say(`Not deleted: ${e.message}`); }
    };

    const currentReaderPosition = () => {
        const start = pageBreaks[page - 1] || { paraIndex: 0, offset: 0 };
        const derived = { page, paragraphIdx: allParas[start.paraIndex]?.idx ?? null, charOffset: start.offset };
        return derived.paragraphIdx === null ? currentPositionRef.current : derived;
    };

    // —— 书签 ——
    const saveBookmark = async () => {
        const position = currentReaderPosition();
        if (!activeBook || position.paragraphIdx === null) return;
        try {
            const result = await api.updateBookBookmark(activeBook.id, { page: position.page, paragraph_idx: position.paragraphIdx, char_offset: position.charOffset });
            setBookmark(result.bookmark || null);
            setMarking(false); setShowBar(false);
            say(`Marked page ${position.page}`);
        } catch (e: any) { say(`Not marked: ${e.message}`); }
    };
    const bookmarkPage = bookmark && allParas.length ? findPageForParaIdx(bookmark.paragraph_idx, totalPages, bookmark.char_offset) + 1 : 0;
    const jumpToBookmark = () => { if (bookmark && canJumpToPara(bookmark.paragraph_idx)) readFrom(bookmarkPage || bookmark.page); };
    const returnPage = returnPoint && allParas.length ? findPageForParaIdx(returnPoint.paraIdx, totalPages, returnPoint.offset) + 1 : 0;
    const returnToReadingPosition = () => { if (returnPoint && canJumpToPara(returnPoint.paraIdx)) { readFrom(returnPage); setReturnPoint(null); } };

    const keep = <T,>(key: string, set: (value: T) => void) => (value: T) => { set(value); localStorage.setItem(key, String(value)); };
    const changePaper = keep<ReaderPaper>('coread-paper', value => { setReaderPaper(value); localStorage.setItem('coread-night-mode', String(value === 'night')); });

    const handleExport = (format: 'epub' | 'md' | 'annotations-md') => {
        if (activeBook) window.open(coreadPath(`/v1/books/${activeBook.id}/export?format=${format}`), '_blank');
    };

    const chapterAt = (paraIdx: number | undefined) => {
        let at = -1;
        if (paraIdx != null) for (let i = 0; i < chapters.length && Number(chapters[i].idx ?? chapters[i].page) <= paraIdx; i++) at = i;
        return at;
    };
    const currentChapterIdx = useMemo(() => chapterAt(fragments.at(-1)?.idx), [chapters, fragments]);
    const jumpToChapter = (chapter: { idx: number; page: number; title: string }) => {
        const target = chapter.idx ?? chapter.page;
        if (!canJumpToPara(target)) return;
        const at = findPageForParaIdx(target);
        if (at >= 0) readFrom(at + 1);
    };

    const backToList = () => {
        void Promise.resolve(visitingRef.current ? null : persistProgressPosition(activeBook!.id, currentReaderPosition())).catch(() => {}).finally(() => { void loadBooks(); });
        openGenerationRef.current++;
        openRequestBookIdRef.current = null;
        putAway();
        setActiveBook(null); setAllParas([]); setAllComments([]); setReadingLoading(false);
    };

    // 外面那一层管页头、返回和状态栏：告诉它现在是哪本、什么颜色的纸、里面叠开了几层。
    const depth = [writing, thread, leaf].filter(Boolean).length;
    useEffect(() => {
        document.documentElement.style.background = colors.paper;
        document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
        document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', colors.paper);
        if (window.parent === window) return;
        window.parent.postMessage({
            type: 'morrow-coread-mode', mode: reading || askedBook ? 'reading' : 'shelf', title: activeBook?.title,
            background: colors.paper, ink: colors.ink, colorScheme: dark ? 'dark' : 'light', depth,
        }, '*');
    }, [reading, activeBook?.title, colors, dark, depth]);
    const goBackRef = useRef<() => void>(() => {});
    goBackRef.current = () => {
        if (writing) setWriting(null); // 写了一半的字还在，再点 Write 就接着写
        else if (thread) closeThread();
        else if (leaf) setLeaf(null);
        else if (askedBook) window.parent.postMessage({ type: 'morrow-coread-close' }, '*');
        else if (reading) backToList();
    };
    useEffect(() => {
        const onMessage = (e: MessageEvent) => { if (window.parent !== window && e.source === window.parent && e.data?.type === 'morrow-coread-back') goBackRef.current(); };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') goBackRef.current(); };
        window.addEventListener('message', onMessage);
        window.addEventListener('keydown', onKey);
        return () => { window.removeEventListener('message', onMessage); window.removeEventListener('keydown', onKey); };
    }, []);

    const imageUrl = useCallback((name: string) => api.imageUrl(activeBook?.id ?? 0, name), [activeBook?.id]);
    const sheet = { paras: allParas, threads, focusedId: thread?.id ?? null, type, imageUrl, imageHeight, by, onMark: openMark };
    const shownPage = slide ?? page;
    const shownChapter = chapters[slide == null ? currentChapterIdx : chapterAt(allParas[pageBreaks[slide - 1]?.paraIndex]?.idx)]?.title.replace(/^#+\s*/, '');
    const letGo = () => { if (slide != null) { setSlide(null); if (slide !== page) { visitingRef.current = false; navigateToPage(slide); } } };
    const open = (name: LeafName) => { setShowBar(false); setMarking(false); setLeaf(name); };
    const bare = !thread && !writing && !leaf && !selection;
    const stay = (e: React.SyntheticEvent) => e.stopPropagation();

    return (
        <div ref={rootRef} className={`room${thread ? ' is-open' : ''}`} style={{
            height: reading && readerShellHeight ? readerShellHeight : '100%',
            '--paper': colors.paper, '--ink': colors.ink, '--soft': colors.soft, '--muted': colors.muted, '--line': colors.line, '--pen': colors.pen,
            '--family': host.family, '--faint': dark ? '19%' : '14%', '--dim': readerBrightness / 100,
        } as React.CSSProperties}>
            <div ref={contentRef} className={`scroller no-scrollbar${readerMode === 'scroll' ? ' fade-scroll' : ''}`} onScroll={handleReaderScroll} onClick={reading ? tapPage : undefined} {...(swipe || {})}>
                {error ? <p className="wait">{error}</p>
                    : !reading ? (askedBook || !books ? <p className="wait">Opening…</p> : (
                        <div className="shelf"><h2>books</h2>{books.map(book => <button key={book.id} className="row" onClick={() => void openBook(book)}><span>{book.title}</span></button>)}</div>
                    ))
                    : readingLoading ? <p className="wait">{paginateProgress == null ? 'Opening…' : `Setting the pages, ${Math.round(paginateProgress * 100)}%`}</p>
                    : allParas.length === 0 ? <p className="wait">Nothing on this page.</p>
                    : readerMode === 'paged' ? <PageSheet key={page} fragments={fragments} {...sheet} />
                    : <>
                        <div aria-hidden style={{ height: flowAt(scrollWindow.start - 1) }} />
                        {Array.from({ length: scrollWindow.end - scrollWindow.start + 1 }, (_, i) => scrollWindow.start + i).map(number => <FlowPage key={number} number={number} breaks={pageBreaks} {...sheet} />)}
                        <div aria-hidden style={{ height: Math.max(0, flowAt(totalPages) - flowAt(scrollWindow.end)) }} />
                    </>}
                {reading && <div ref={measureRef} aria-hidden className="sheet is-flow" style={{ position: 'fixed', top: 0, left: 0, width: readerContentWidth, visibility: 'hidden', pointerEvents: 'none', zIndex: -1 }} />}
            </div>

            {reading && (
                <div className="foot">
                    <span>{returnPage > 0 && returnPage !== page && <button className="link is-soft" onClick={returnToReadingPosition}>{`Back to ${returnPage}`}</button>}</span>
                    <small>{readingLoading ? '' : page}</small>
                    <span>{newReplies.length > 0 && <button className="link is-pen" onClick={() => (newReplies.length === 1 ? openReplyNotice(newReplies[0]) : open('unread'))}>{newReplies.length === 1 ? `${by(newReplies[0].from_who || 'cc')} wrote ${newReplies[0].reply_to ? 'back' : 'here'}` : `${newReplies.length} new notes`}</button>}</span>
                </div>
            )}

            {thread && picked && <OldWriting thread={thread} picked={picked.id} show={pickedNote} by={by} side={readerSidePadding} onPick={id => { setPickedNote(id); setSure(false); }} />}
            {thread && picked && !writing && (
                <div className="bar" onClick={stay}>
                    <small>{sure ? 'Gone for good' : `${by(picked.from_who)}, ${formatCommentTime(picked.created_at)}`}</small>
                    {sure ? <>
                        <button className="link" onClick={() => setSure(false)}>Keep</button>
                        <button className="link is-pen" onClick={() => void handleDeleteComment(picked)}>Delete</button>
                    </> : <>
                        {(focused?.near.length ?? 0) > 1 && <button className="link" onClick={() => { const { near } = focused!; const at = near.findIndex(id => id === thread.id); setPickedNote(null); setFocused({ id: near[(at + 1) % near.length], near }); }}>Next</button>}
                        <button className="link" onClick={() => write({ para: picked.paragraph_idx, replyTo: picked })}>Reply</button>
                        {by(picked.from_who) === humanName && <button className="link is-soft" onClick={() => setSure(true)}>Delete</button>}
                        <button className="link is-soft" onClick={closeThread}>Close</button>
                    </>}
                </div>
            )}
            {selection && !writing && !thread && !leaf && (
                <div className="bar" onClick={stay} onPointerDown={e => e.preventDefault()}>
                    <small>{flat(selection.text)}</small>
                    <button className="link" onClick={() => write({ para: selection.startPara, selection })}>Write</button>
                </div>
            )}
            {writing && (
                <form className="bar is-writing" onClick={stay} onSubmit={handleAddComment}>
                    <small>{writing.replyTo ? `${by(writing.replyTo.from_who)}: ${flat(writing.replyTo.content)}` : flat(writing.selection?.text ?? '')}</small>
                    <textarea ref={commentEditorRef} value={commentText} onChange={e => setCommentText(e.target.value)} aria-label={writing.replyTo ? 'Reply' : 'Note'} placeholder="Write here"
                        onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void handleAddComment(); }} />
                    <button className="link" disabled={!commentText.trim()}>Save</button>
                    <button type="button" className="link is-soft" onClick={() => { setWriting(null); setCommentText(''); }}>Cancel</button>
                </form>
            )}
            {showBar && bare && !readingLoading && (
                <div className="bar" onClick={stay}>
                    <small>{shownChapter || activeBook?.title}</small>
                    <em>{`${shownPage} / ${totalPages}`}</em>
                    <div className="turn">
                        <button aria-label="Previous page" disabled={page <= 1} onClick={() => { visitingRef.current = false; navigateToPage(page - 1); }}>‹</button>
                        <input type="range" aria-label="Page" min={1} max={totalPages} value={shownPage} disabled={totalPages < 2} style={{ '--at': (shownPage - 1) / Math.max(1, totalPages - 1) } as React.CSSProperties}
                            onChange={e => setSlide(Number(e.target.value))} onPointerUp={letGo} onTouchEnd={letGo} onKeyUp={letGo} onBlur={letGo} />
                        <button aria-label="Next page" disabled={page >= totalPages} onClick={() => { visitingRef.current = false; navigateToPage(page + 1); }}>›</button>
                    </div>
                    {marking ? <>
                        <button className="link" onClick={() => void saveBookmark()}>Mark this page</button>
                        <button className="link" onClick={jumpToBookmark}>{`Go to ${bookmarkPage || bookmark?.page}`}</button>
                        <button className="link is-soft" onClick={() => setMarking(false)}>Close</button>
                    </> : <>
                        <button className="link" onClick={() => open('contents')}>Contents</button>
                        <button className="link" onClick={() => open('type')}>Type</button>
                        <button className={`link${bookmarkPage === page ? ' is-pen' : ''}`} onClick={() => (bookmark && bookmarkPage !== page ? setMarking(true) : void saveBookmark())}>Mark</button>
                        <button className="link" onClick={() => open('notes')}>Notes</button>
                    </>}
                </div>
            )}

            {leaf === 'contents' && <Contents chapters={chapters} current={currentChapterIdx} onOpen={jumpToChapter} onClose={() => setLeaf(null)} />}
            {leaf === 'notes' && activeBook && <Notes bookId={activeBook.id} page={page} who={owner} onExport={handleExport} onClose={() => setLeaf(null)} />}
            {leaf === 'unread' && (
                <Leaf name="unread" about={newReplies.length ? `${newReplies.length} new note${newReplies.length > 1 ? 's' : ''}` : 'nothing left'} onClose={() => setLeaf(null)}>
                    {newReplies.map(reply => (
                        <button key={reply.id} className="said-back" onClick={() => openReplyNotice(reply)}>
                            <small>{[by(reply.from_who || 'cc'), `p. ${findPageForParaIdx(reply.paragraph_idx, totalPages, reply.sel_start_idx ?? 0) + 1}`, formatCommentTime(reply.created_at)].filter(Boolean).join(', ')}</small>
                            {reply.parent_content && <small className="to">{`${by(reply.parent_from || '')}: ${flat(reply.parent_content)}`}</small>}
                            <p>{reply.content}</p>
                        </button>
                    ))}
                    {newReplies.length > 0 && <button className="link is-soft" onClick={() => { markSeen(newReplies.map(({ id }) => id)); setLeaf(null); }}>Mark all read</button>}
                </Leaf>
            )}
            {leaf === 'type' && (
                <Leaf name="type" half onClose={() => setLeaf(null)}>
                    <Pick name="Turn" value={readerMode} options={[['paged', 'Pages'], ['scroll', 'Scroll']]} onPick={keep<ReaderMode>('coread-reader-mode', setReaderMode)} />
                    <Slide name="Size" value={readerFontSize} min={12} max={24} slow onSlide={keep<number>('coread-font-size', setReaderFontSize)} />
                    <Pick name="Lines" value={readerLineSpacing} options={[['tight', 'Close'], ['normal', 'Even'], ['loose', 'Loose']]} onPick={keep<ReaderLineSpacing>('coread-line-spacing', setReaderLineSpacing)} />
                    <Pick name="Margin" value={readerMargin} options={[['small', 'Slim'], ['medium', 'Medium'], ['large', 'Wide']]} onPick={keep<ReaderMargin>('coread-page-margin', setReaderMargin)} />
                    <Pick name="Paper" value={readerPaper} options={PAPERS.map(({ id, name }) => [id, <i key={id} role="img" aria-label={name} style={{ background: paperOf(id) }} />] as const)} onPick={changePaper} />
                    <Slide name="Light" value={readerBrightness} min={30} max={100} onSlide={keep<number>('coread-brightness', setReaderBrightness)} />
                    <Pick name="Context" value={contextCustom ? 'other' : String(contextChars)} options={[...CONTEXT_PRESETS.map(value => [value as string, value] as const), ['other', 'Other']]} onPick={value => { setContextCustom(value === 'other'); if (value !== 'other') setContextChars(Number(value)); }} />
                    {contextCustom && <label className="pick"><small>Around</small><input type="number" inputMode="numeric" aria-label="Characters around the underlined words" min={0} max={5000} value={contextChars} onChange={e => setContextChars(parseInt(e.target.value || '0', 10))} /><em>chars</em></label>}
                </Leaf>
            )}
            {said && <p className="said" role="status">{said}</p>}
        </div>
    );
};

const FlowPage = React.memo(({ number, breaks, ...sheet }: { number: number; breaks: PageBreak[] } & Omit<React.ComponentProps<typeof PageSheet>, 'fragments' | 'flow'>) => {
    const fragments = useMemo(() => readerPageFragments(sheet.paras, breaks, number), [sheet.paras, breaks, number]);
    return <PageSheet flow fragments={fragments} {...sheet} />;
});

export default StudyApp;
