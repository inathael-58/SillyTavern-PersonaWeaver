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
