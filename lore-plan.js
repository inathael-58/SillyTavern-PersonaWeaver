// Pure helpers for Lorebook drafts, replies and the existing save format.

function stripFences(text) {
    return String(text ?? '').replace(/^[ \t]*```[a-zA-Z]*[ \t]*$/gm, '');
}

function normalizeKeys(parts) {
    const seen = new Set();
    const keys = [];
    for (const part of parts) {
        const k = part.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
        const id = k.toLowerCase();
        if (k && !seen.has(id)) {
            seen.add(id);
            keys.push(k);
        }
    }
    return keys;
}

function readKeys(raw) {
    return normalizeKeys(String(raw ?? '').split(/[,،、]/));
}

export function splitKeys(raw) {
    return readKeys(raw).slice(0, 8);
}

/** Parse `@@ENTRY | Title | key1, key2` followed by content lines. */
export function parseLore(raw) {
    const text = stripFences(raw).replace(/\r\n/g, '\n');
    const entries = [];
    let current = null;
    for (const line of text.split('\n')) {
        const m = line.match(/^\s*@@ENTRY\s*\|\s*([^|]*?)\s*\|\s*(.*?)\s*$/i);
        if (m) {
            if (current) entries.push(current);
            current = { title: m[1], keys: splitKeys(m[2]), content: [] };
            continue;
        }
        if (current) current.content.push(line);
    }
    if (current) entries.push(current);
    return entries
        .map(e => ({ title: e.title || 'Entry', keys: e.keys, content: e.content.join('\n').trim() }))
        .filter(e => e.content && e.keys.length);
}

/** Distinguish an explicit no-op from an unreadable or mixed Lore response. */
export function parseLoreReply(raw) {
    const text = stripFences(raw).trim();
    if (/^@@NONE$/i.test(text)) return { kind: 'none' };
    if (/^\s*@@NONE\b/im.test(text)) return { kind: 'invalid' };
    const entries = parseLore(text);
    return entries.length ? { kind: 'entries', entries } : { kind: 'invalid' };
}

export const KEYWORD_LANGUAGES = ['auto', 'th', 'en', 'th-en', 'custom'];

export function keywordLanguageKey(value) {
    return KEYWORD_LANGUAGES.includes(value) ? value : 'auto';
}

export function resolveKeywordLanguage(value, custom, contentLang, chat = []) {
    const language = keywordLanguageKey(value);
    if (language === 'custom') {
        const name = String(custom ?? '').trim();
        return /^\p{L}[\p{L}\p{M}\p{N}]*(?:[ -][\p{L}\p{M}\p{N}]+)*$/u.test(name) && name.length <= 64 ? name : '';
    }
    const labels = { th: 'Thai', en: 'English', 'th-en': 'Thai + English' };
    if (language !== 'auto') return labels[language];

    let thai = 0;
    let latin = 0;
    let sampled = 0;
    for (let i = chat.length - 1; i >= 0 && sampled < 20; i--) {
        const message = chat[i];
        if (message?.is_user !== true || message.is_system || typeof message.mes !== 'string' || !message.mes.trim()) continue;
        const text = message.mes.replace(/\{\{[^{}]*\}\}/g, '');
        thai += (text.match(/[ก-ฮ]/g) ?? []).length;
        latin += (text.match(/\p{Script=Latin}/gu) ?? []).length;
        sampled++;
    }
    const total = thai + latin;
    if (!total) return labels[contentLang] ?? labels.en;
    if (thai / total >= 0.25 && latin / total >= 0.25) return labels['th-en'];
    return thai > latin ? labels.th : labels.en;
}

function expansionKeys(text) {
    const keys = readKeys(text);
    if (!keys.length || keys.some(key => key.includes('|') || /^\/.*\/[a-z]*$/i.test(key))) return null;
    return keys;
}

/** Read an entire Expand reply before accepting any entry. */
export function parseLoreExpansion(raw) {
    const source = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
    const fence = source.match(/^```[\w-]*[ \t]*\n([\s\S]*?)\n```$/);
    const text = (fence?.[1] ?? source).trim();
    const invalid = { kind: 'invalid' };
    if (text.toUpperCase() === '@@NONE') return { kind: 'none' };

    const entries = [];
    let current;
    for (const line of text.split('\n')) {
        const row = line.trim();
        const header = row.match(/^@@ENTRY\s*\|([^|]*)\|([^|]*)$/i);
        if (header) {
            const title = header[1].trim();
            const primary = expansionKeys(header[2]);
            if (!title || !primary || entries.length === 6) return invalid;
            current = { title, primary, secondary: [], logic: 'primary', lines: [] };
            entries.push(current);
            continue;
        }

        const secondary = row.match(/^@@AND_ANY\s*\|([^|]*)$/i);
        if (secondary) {
            if (!current || current.logic !== 'primary' || current.lines.length) return invalid;
            const keys = expansionKeys(secondary[1]);
            if (!keys) return invalid;
            current.secondary = keys;
            current.logic = 'and_any';
        } else {
            if (!current || row.startsWith('@@') || row.startsWith('```')) return invalid;
            current.lines.push(line);
        }
    }
    const parsed = entries.map(({ lines, ...entry }) => ({ ...entry, content: lines.join('\n').trim() }));
    if (!parsed.length || parsed.some(entry => !entry.content)) return invalid;
    if (parsed.some(entry => entry.primary.length > 8 || entry.secondary.length > 8)) return { kind: 'too-many-keys' };
    return { kind: 'entries', entries: parsed };
}

/** Preserve unfinished key input for the editor while keeping parsed keys in the draft. */
export function withPrimaryText(entry, text) {
    const primary = readKeys(text);
    const next = { ...entry, primary };
    if (text === primary.join(', ')) delete next.primaryText;
    else next.primaryText = text;
    return next;
}

export function restoreLoreDraft(entries) {
    if (!Array.isArray(entries)) return [];
    return entries.filter(entry => entry && typeof entry === 'object').map(entry => {
        const draft = {
            title: String(entry.title ?? ''),
            primary: Array.isArray(entry.primary) ? entry.primary.map(String) : [],
            secondary: Array.isArray(entry.secondary) ? entry.secondary.map(String) : [],
            logic: entry.logic === 'and_any' ? 'and_any' : 'primary',
            content: String(entry.content ?? ''),
        };
        if (Array.isArray(entry.primary)) {
            if (typeof entry.primaryText === 'string') draft.primaryText = entry.primaryText;
            return draft;
        }
        return withPrimaryText(draft, String(entry.keysText ?? ''));
    });
}

export function copyLoreDraft(entries) {
    return entries.map(entry => ({ ...entry, primary: [...entry.primary], secondary: [...entry.secondary] }));
}

export function legacySaveEntries(entries) {
    return entries
        .map(e => ({ title: e.title.trim(), keys: normalizeKeys(e.primary).slice(0, 8), content: e.content.trim() }))
        .filter(e => e.title && e.keys.length && e.content);
}

export function loreEntryFields(entry, index = 0) {
    return {
        key: [...entry.keys],
        comment: entry.title,
        content: entry.content,
        order: 100 + index,
    };
}
