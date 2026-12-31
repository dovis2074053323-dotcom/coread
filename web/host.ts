// Morrow 把这一页放在同源的 iframe 里。外面换主题、换字体，这里跟着换；读不到外面（单独打开）就用自己这份浅色。
export interface Colors { paper: string; ink: string; soft: string; muted: string; line: string; pen: string; }
export interface Host { dark: boolean; family: string; colors: Colors; }
export const LIGHT: Colors = { paper: '#f8f8f6', ink: '#3d3929', soft: '#6b665e', muted: '#9a958b', line: '#ebe7e1', pen: '#bd5d3a' };
export const DARK: Colors = { paper: '#1f1e1b', ink: '#e8e1d6', soft: '#b6aea2', muted: '#817a70', line: '#3d3932', pen: '#c56f50' };
const SERIF = "Georgia, 'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', serif";

function outside(): HTMLElement | null {
    try { return window.parent !== window ? window.parent.document.documentElement : null; } catch { return null; }
}

export function readHost(): Host {
    const root = outside();
    if (!root) return { dark: false, family: SERIF, colors: LIGHT };
    const dark = root.getAttribute('data-theme') === 'dark';
    const style = window.parent.getComputedStyle(root);
    const value = (name: string, own: string) => style.getPropertyValue(name).trim() || own;
    const own = dark ? DARK : LIGHT;
    return {
        dark,
        family: value('--font-body', SERIF),
        colors: { paper: value('--bg', own.paper), ink: value('--text', own.ink), soft: value('--text-soft', own.soft), muted: value('--muted', own.muted), line: value('--line', own.line), pen: own.pen },
    };
}

export function followHost(onChange: () => void): () => void {
    const root = outside();
    if (!root) return () => {};
    const eye = new MutationObserver(onChange);
    eye.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-font', 'style'] });
    return () => eye.disconnect();
}

// 正文用的那套字体是外面样式表里切成几百片的 webfont：把同名的 @font-face 抄进来，用到哪片取哪片。
// 整本书排版时要是也用它，会把几百片全拉下来；汉字都是一格宽，只有西文和标点宽窄不同，
// 所以另起一个名字，只装西文和标点那几片，专门拿来量。返回的就是量的时候用的字体。
const NARROW = 'azAZ09.,;:!?\'"-()&“”‘’…—·，。、！？：；（）《》「」『』【】　';
const holds = (rule: string) => {
    const range = /unicode-range:\s*([^;}]+)/i.exec(rule)?.[1];
    return !range || range.split(',').some(part => {
        const [from, to = from] = part.trim().replace(/^U\+/i, '').split('-');
        const [low, high] = [parseInt(from.replace(/\?/g, '0'), 16), parseInt(to.replace(/\?/g, 'F'), 16)];
        return [...NARROW].some(char => char.codePointAt(0)! >= low && char.codePointAt(0)! <= high);
    });
};
const borrowed = new Map<string, Promise<string>>();
export function borrowFont(family: string): Promise<string> {
    if (!borrowed.has(family)) borrowed.set(family, borrow(family).catch(() => family));
    return borrowed.get(family)!;
}
async function borrow(family: string): Promise<string> {
    const [first, ...rest] = family.split(',').map(name => name.trim());
    const name = first.replace(/^["']|["']$/g, '');
    if (!outside()) return family;
    const faces: string[] = [];
    for (const sheet of Array.from(window.parent.document.styleSheets)) {
        let rules: CSSRule[] = [];
        try { rules = Array.from(sheet.cssRules); } catch { continue; }
        for (const { cssText } of rules) {
            if (!cssText.startsWith('@font-face') || !cssText.includes(name)) continue;
            const face = cssText.replace(/url\((["']?)([^"')]+)\1\)/g, (_, __, url) => `url("${new URL(url, sheet.href || window.parent.location.href).href}")`);
            faces.push(face);
            if (holds(face)) faces.push(face.replace(/font-family:\s*[^;]+;/, `font-family: "${name} rule";`));
        }
    }
    if (!faces.length) return family;
    document.head.appendChild(Object.assign(document.createElement('style'), { textContent: faces.join('\n') }));
    await Promise.race([document.fonts.load(`16px "${name} rule"`, NARROW), new Promise(done => setTimeout(done, 1500))]);
    return [`"${name} rule"`, ...rest].join(', ');
}
