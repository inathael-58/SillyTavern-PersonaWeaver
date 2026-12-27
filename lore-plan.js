// Pure helpers for Lorebook drafts, replies and the existing save format.

function stripFences(text) {
    return String(text ?? '').replace(/^[ \t]*```[a-zA-Z]*[ \t]*$/gm, '');
}

function cleanLegacyKeys(parts) {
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
    return cleanLegacyKeys(String(raw ?? '').split(/[,،、]/));
}

export function splitKeys(raw) {
    return readKeys(raw).slice(0, 8);
}

/** Normalize literal keyword groups without discarding keys beyond the review limit. */
export function normalizeKeys(input) {
    const parts = Array.isArray(input) ? input : String(input ?? '').split(/[,،、，]/);
    return cleanLegacyKeys(parts.map(key => String(key ?? '').normalize('NFC')));
}

export function isRegexKey(key) {
    return /^\/.*\/[a-z]*$/i.test(key);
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
        for (const letter of text.match(/\p{L}/gu) ?? []) {
            if (/\p{Script=Thai}/u.test(letter)) thai++;
            else if (/\p{Script=Latin}/u.test(letter)) latin++;
        }
        sampled++;
    }
    const total = thai + latin;
    if (!total) return labels[contentLang] ?? labels.en;
    if (thai / total >= 0.25 && latin / total >= 0.25) return labels['th-en'];
    return thai > latin ? labels.th : labels.en;
}

function expansionKeys(text) {
    const keys = normalizeKeys(text);
    if (!keys.length || keys.some(key => key.includes('|') || isRegexKey(key))) return null;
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

/** Preserve unfinished key input for the editor alongside the normalized list. */
export function withLoreKeyText(entry, group, text) {
    const keys = normalizeKeys(text);
    const field = group + 'Text';
    const next = { ...entry, [group]: keys };
    if (text === keys.join(', ')) delete next[field];
    else next[field] = text;
    return next;
}

export function restoreLoreDraft(entries) {
    if (!Array.isArray(entries)) return [];
    return entries.filter(entry => entry && typeof entry === 'object').map(entry => {
        const draft = {
            title: String(entry.title ?? ''),
            primary: Array.isArray(entry.primary) ? normalizeKeys(entry.primary) : [],
            secondary: Array.isArray(entry.secondary) ? normalizeKeys(entry.secondary) : [],
            logic: typeof entry.logic === 'string' ? entry.logic : 'primary',
            content: String(entry.content ?? ''),
        };
        if (Array.isArray(entry.primary)) {
            for (const field of ['primaryText', 'secondaryText']) {
                if (typeof entry[field] === 'string') draft[field] = entry[field];
            }
            return draft;
        }
        return withLoreKeyText(draft, 'primary', String(entry.keysText ?? ''));
    });
}

export function copyLoreDraft(entries) {
    return entries.map(entry => ({ ...entry, primary: [...entry.primary], secondary: [...entry.secondary] }));
}

export function legacySaveEntries(entries) {
    return entries
        .map(e => ({ title: e.title.trim(), keys: normalizeKeys(e.primary), content: e.content.trim() }))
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

const COMMON_KEYS = new Set(['and', 'the', 'you', 'we', 'they', 'thing', 'person', 'อยู่', 'คน', 'เป็น', 'ที่', 'และ', 'หรือ', 'แล้ว']);

function foldedKey(key) {
    return key.normalize('NFC').toLowerCase();
}

export function loreKeyErrors(entry) {
    const primary = normalizeKeys(entry.primary);
    const secondary = normalizeKeys(entry.secondary);
    const issues = [];
    if (!primary.length) issues.push({ code: 'loreMissingPrimary' });
    if (entry.logic === 'and_any' && !secondary.length) issues.push({ code: 'loreMissingSecondary' });
    if (entry.logic === 'primary' && secondary.length) issues.push({ code: 'loreUnusedSecondary' });
    if (entry.logic !== 'primary' && entry.logic !== 'and_any') issues.push({ code: 'loreUnknownLogic' });
    if (primary.length > 8 || secondary.length > 8) issues.push({ code: 'loreKeyLimit' });
    for (const key of normalizeKeys([...primary, ...secondary])) {
        if (isRegexKey(key) || key.includes('|')) issues.push({ code: 'loreLiteralKey', key });
    }
    return issues;
}

/** Check the supplied draft and target book only. SillyTavern evaluates actual triggers. */
export function checkLoreKeys(entries, {
    names = [], texts = [], bookEntries = [],
    segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('th', { granularity: 'word' }) : null,
} = {}) {
    const namesByKey = new Set(normalizeKeys(names).map(foldedKey));
    const sources = new Map();
    for (const entry of [...entries, ...bookEntries]) {
        for (const key of normalizeKeys([...(entry.primary ?? []), ...(entry.secondary ?? [])])) {
            if (isRegexKey(key)) continue;
            const id = foldedKey(key);
            if (!sources.has(id)) sources.set(id, []);
            sources.get(id).push(entry);
        }
    }

    const hasThaiKeys = entries.some(entry =>
        [...entry.primary, ...entry.secondary].some(key => /\p{Script=Thai}/u.test(key)));
    const thaiWords = new Set();
    if (hasThaiKeys && segmenter) {
        for (const text of [...texts, ...entries.map(entry => entry.content)]) {
            for (const word of segmenter.segment(String(text ?? '').normalize('NFC'))) {
                if (word.isWordLike && /\p{Script=Thai}/u.test(word.segment)) thaiWords.add(word.segment);
            }
        }
    }

    return {
        limitedThaiCheck: hasThaiKeys && !segmenter,
        entries: entries.map(entry => {
            const errors = loreKeyErrors(entry);
            const warnings = [];
            const primary = new Set(normalizeKeys(entry.primary).map(foldedKey));
            const secondary = new Set(normalizeKeys(entry.secondary).map(foldedKey));
            for (const key of normalizeKeys([...entry.primary, ...entry.secondary])) {
                if (isRegexKey(key)) continue;
                const id = foldedKey(key);
                if (namesByKey.has(id) || /^(?:\{\{[^{}]+\}\}|\[\[\s*(?:user|char)\s*\]\])$/i.test(key)) {
                    warnings.push({ code: 'loreSpeakerKey', key });
                } else if (COMMON_KEYS.has(id) || /^\p{N}+$/u.test(key) || [...key.replace(/\p{M}/gu, '')].length < 3) {
                    warnings.push({ code: entry.logic === 'primary' ? 'loreBroadPrimary' : 'loreBroadKey', key });
                }
                if (primary.has(id) && secondary.has(id)) warnings.push({ code: 'loreBothGroups', key });

                const others = (sources.get(id) ?? []).filter(source => source !== entry);
                if (others.length) warnings.push({ code: 'loreSharedKey', key, example: others.map(source => source.title).filter(Boolean).join(', ') });
                if (/\p{Script=Thai}/u.test(key)) {
                    const example = [...thaiWords].find(word => word !== key && word.includes(key));
                    if (example) warnings.push({ code: 'loreThaiSubstring', key, example });
                }
            }
            return { errors, warnings };
        }),
    };
}
