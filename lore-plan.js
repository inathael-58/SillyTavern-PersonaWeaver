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

export function loreEntryFields(entry, index = 0) {
    return {
        key: [...entry.keys],
        comment: entry.title,
        content: entry.content,
        order: 100 + index,
    };
}

const COMMON_KEYS = new Set(['and', 'the', 'you', 'we', 'they', 'thing', 'person', 'อยู่', 'คน', 'เป็น', 'ที่', 'และ', 'หรือ', 'แล้ว']);
const BROAD_THAI_KEYS = new Set(['กรง', 'ชื่อ', 'หู', 'ตา', 'มือ', 'หน้า', 'ใจ', 'ตัว', 'คน', 'งาน', 'หาง', 'ผู้ติดเชื้อ', 'เลือด']);

/** Flag Thai primary keys that can fire on their own. Accept draft or World Info fields. */
export function findRiskyThaiKeys(entry) {
    const secondary = normalizeKeys(entry.secondary ?? entry.keysecondary);
    const gated = entry.logic !== undefined ? entry.logic === 'and_any'
        : entry.selective === true && [undefined, 0, 3].includes(entry.selectiveLogic);
    if (gated && secondary.length) return [];
    return normalizeKeys(entry.primary ?? entry.key).filter(key =>
        /^[ก-๙]+$/u.test(key) && /[ก-ฮ]/u.test(key)
        && (BROAD_THAI_KEYS.has(key) || (key.match(/[ก-ฮ]/gu)?.length ?? 0) <= 3));
}

function foldedKey(key) {
    return String(key ?? '').normalize('NFC').toLowerCase();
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
            const riskyThai = new Set(findRiskyThaiKeys(entry));
            for (const key of normalizeKeys([...entry.primary, ...entry.secondary])) {
                if (isRegexKey(key)) continue;
                const id = foldedKey(key);
                if (namesByKey.has(id) || /^(?:\{\{[^{}]+\}\}|\[\[\s*(?:user|char)\s*\]\])$/i.test(key)) {
                    warnings.push({ code: 'loreSpeakerKey', key });
                } else if (riskyThai.has(key)) {
                    warnings.push({ code: 'loreBroadPrimary', key });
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

/** Prefer an unused name, including names still referenced by a persona or another context. */
export function nextLoreBookName(base, names) {
    const occupied = new Set(names.map(foldedKey));
    if (!occupied.has(foldedKey(base))) return base;
    let number = 2;
    while (occupied.has(foldedKey(`${base} ${number}`))) number++;
    return `${base} ${number}`;
}

export function chooseLoreDestination({
    base, linkedBook = '', seedBook = '', names = [], sharedBooks = [], hasChanges = true, sharedChoice,
}) {
    const occupied = [...names, ...sharedBooks, ...(linkedBook ? [linkedBook] : []), ...(seedBook ? [seedBook] : [])];
    if (!hasChanges) return { book: linkedBook || seedBook, source: '', mode: 'keep' };

    if (linkedBook) {
        const shared = sharedBooks.some(book => foldedKey(book) === foldedKey(linkedBook));
        if (!shared || sharedChoice === 'update-shared') {
            return { book: linkedBook, source: linkedBook, mode: 'update' };
        }
        return {
            book: nextLoreBookName(linkedBook, occupied), source: linkedBook, mode: 'copy',
            requiresChoice: sharedChoice !== 'copy',
        };
    }

    const book = nextLoreBookName(base, occupied);
    return { book, source: seedBook, mode: seedBook ? 'copy' : 'create' };
}

// SillyTavern World Info and Lore Master use 0 for AND ANY.
const AND_ANY = 0;
const LORE_ORDER = { low: 90, normal: 100, high: 110 };

function newLoreFields(entry) {
    return {
        comment: entry.title.trim(),
        content: entry.content.trim(),
        key: normalizeKeys(entry.primary),
        keysecondary: normalizeKeys(entry.secondary),
        selective: entry.logic === 'and_any',
        selectiveLogic: AND_ANY,
        order: Object.hasOwn(LORE_ORDER, entry.priority) ? LORE_ORDER[entry.priority] : LORE_ORDER.normal,
        constant: false,
        disable: false,
        probability: 100,
        excludeRecursion: true,
        preventRecursion: true,
    };
}

function sameLiteralKeys(left, right) {
    const other = new Set(normalizeKeys(right).map(foldedKey));
    const keys = normalizeKeys(left).map(foldedKey);
    return keys.length === other.size && keys.every(key => other.has(key));
}

function sameProposedFields(entry, fields) {
    return entry.comment === fields.comment && entry.content === fields.content
        && sameLiteralKeys(entry.key, fields.key) && sameLiteralKeys(entry.keysecondary, fields.keysecondary)
        && (!fields.selective || (Boolean(entry.selective) && (entry.selectiveLogic ?? AND_ANY) === fields.selectiveLogic));
}

function proseTrigrams(text) {
    const letters = [...foldedKey(String(text ?? '').trim()).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')];
    return new Set(letters.slice(2).map((letter, i) => letters[i] + letters[i + 1] + letter));
}

function isCandidate(entry, fields, proposedProse) {
    if (foldedKey(String(entry.comment ?? '').trim()) === foldedKey(fields.comment)) return true;
    const existingKeys = new Set([...normalizeKeys(entry.key), ...normalizeKeys(entry.keysecondary)].map(foldedKey));
    if ([...fields.key, ...fields.keysecondary].some(key => existingKeys.has(foldedKey(key)))) return true;
    if (foldedKey(String(entry.content ?? '').trim()) === foldedKey(fields.content)) return true;
    if (proposedProse.size < 20) return false;
    const existingProse = proseTrigrams(entry.content);
    if (existingProse.size < 20) return false;
    const overlap = [...proposedProse].filter(token => existingProse.has(token)).length;
    return 2 * overlap / (proposedProse.size + existingProse.size) >= 0.8;
}

function keyPatch(oldKeys, proposedKeys, explicitRemovals) {
    const keyId = key => foldedKey(String(key ?? '').trim());
    const removals = new Set(normalizeKeys(explicitRemovals).map(keyId));
    const kept = oldKeys.filter(key => isRegexKey(String(key ?? '').trim()) || !removals.has(keyId(key)));
    const ids = new Set(kept.map(keyId));
    // An explicitly removed key stays removed even if it appears in the proposal.
    const added = proposedKeys.filter(key => !ids.has(keyId(key)) && !removals.has(keyId(key)));
    return [...kept, ...added];
}

function approvedPatch(entry, fields, resolution) {
    const approved = new Set(resolution.fields ?? []);
    const patch = {};
    if (approved.has('title')) patch.comment = fields.comment;
    if (approved.has('content')) patch.content = fields.content;
    const editPrimary = approved.has('primary') || resolution.removePrimary?.length;
    const editSecondary = approved.has('secondary') || resolution.removeSecondary?.length;
    if (editPrimary && entry.key != null && !Array.isArray(entry.key)) return null;
    if (editSecondary && entry.keysecondary != null && !Array.isArray(entry.keysecondary)) return null;
    if (editPrimary) patch.key = keyPatch(entry.key ?? [], approved.has('primary') ? fields.key : [], resolution.removePrimary);
    if (editSecondary) patch.keysecondary = keyPatch(entry.keysecondary ?? [], approved.has('secondary') ? fields.keysecondary : [], resolution.removeSecondary);
    if (approved.has('logic')) {
        patch.selective = fields.selective;
        if (fields.selective) patch.selectiveLogic = fields.selectiveLogic;
    }
    if (approved.has('disabled') && typeof resolution.disabled === 'boolean') patch.disable = resolution.disabled;

    const changed = Object.fromEntries(Object.entries(patch).filter(([name, value]) =>
        JSON.stringify(entry[name]) !== JSON.stringify(value)));
    if ('key' in changed || 'keysecondary' in changed || 'selective' in changed || 'selectiveLogic' in changed) {
        const updated = { ...entry, ...changed };
        const primary = normalizeKeys(updated.key);
        const secondary = normalizeKeys(updated.keysecondary);
        if ('key' in changed && (!primary.length || primary.length > 8)) return null;
        if ('keysecondary' in changed && secondary.length > 8) return null;
        if ((editSecondary || approved.has('logic')) && Boolean(secondary.length) !== Boolean(updated.selective)) return null;
    }
    return changed;
}

function loreDiff(entry, fields) {
    return Object.entries(fields).map(([field, after]) => {
        const before = entry?.[field];
        const diff = { field, before, after };
        if (field === 'key' || field === 'keysecondary') {
            const oldKeys = Array.isArray(before) ? before : [];
            diff.added = after.filter(key => !oldKeys.includes(key));
            diff.removed = oldKeys.filter(key => !after.includes(key));
        }
        return diff;
    });
}

/**
 * Plan from one book snapshot. Resolutions align with selected rows, and an update
 * names a book, UID and approved fields. Candidate matches alone never authorize updates.
 */
export function planLoreMerge(snapshot, selected, resolutions = []) {
    const originals = Object.entries(snapshot.data?.entries ?? {}).filter(([, entry]) => entry);
    const entriesByUid = new Map(originals);
    const uidBook = snapshot.source || snapshot.book;
    const updatedUids = new Set();
    const createdTitles = new Set();

    const operations = selected.map((entry, index) => {
        const resolution = resolutions[index];
        const row = { index, title: entry.title };
        if (resolution?.action === 'skip') return { ...row, action: 'skip', reason: 'user' };
        if (loreKeyErrors(entry).length || !entry.title.trim() || !entry.content.trim()) {
            return { ...row, action: 'conflict', reason: 'invalid-entry' };
        }
        if (snapshot.source && !snapshot.data?.entries) return { ...row, action: 'conflict', reason: 'missing-source' };

        const fields = newLoreFields(entry);
        const proposedProse = proseTrigrams(fields.content);
        const matches = originals.filter(([, old]) => isCandidate(old, fields, proposedProse));
        const candidates = matches.map(([uid, old]) => ({ book: uidBook, uid, title: old.comment ?? '', disabled: Boolean(old.disable) }));
        const explicitUpdate = resolution?.action === 'update';
        if (explicitUpdate) {
            const uid = String(resolution.uid ?? '');
            const old = entriesByUid.get(uid);
            if (resolution.book !== uidBook || !old || updatedUids.has(uid)) return { ...row, action: 'conflict', reason: 'invalid-target', candidates };
            const patch = approvedPatch(old, fields, resolution);
            if (!patch) return { ...row, action: 'conflict', reason: 'invalid-key-patch', uid, candidates };
            const disabled = Boolean(old.disable);
            if (!Object.keys(patch).length) return { ...row, action: 'skip', reason: 'unchanged', uid, disabled };
            updatedUids.add(uid);
            return { ...row, action: 'update', uid, disabled, patch, diff: loreDiff(old, patch) };
        }

        const identical = matches.find(([, old]) => sameProposedFields(old, fields));
        if (identical) return { ...row, action: 'skip', reason: 'unchanged', uid: identical[0], disabled: Boolean(identical[1].disable) };
        if (resolution && resolution.action !== 'create') return { ...row, action: 'conflict', reason: 'invalid-resolution', candidates };
        const titleKey = foldedKey(fields.comment);
        if (resolution?.action !== 'create' && (candidates.length || createdTitles.has(titleKey))) {
            return { ...row, action: 'conflict', reason: 'choose-target', candidates };
        }
        createdTitles.add(titleKey);
        return { ...row, action: 'create', fields, diff: loreDiff(null, fields) };
    });

    // Result arrays and nested fields can be passed to a review UI without sharing the snapshot.
    return structuredClone({ book: snapshot.book, source: snapshot.source, operations });
}

/** Compare persisted JSON independently of object property order. */
export function sameLoreData(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object'
        || Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
        && keys.every(key => Object.hasOwn(right, key) && sameLoreData(left[key], right[key]));
}

export function loreSnapshotDiff(before, after) {
    const oldEntries = before?.entries ?? {};
    const newEntries = after?.entries ?? {};
    const changes = [];
    for (const uid of new Set([...Object.keys(oldEntries), ...Object.keys(newEntries)])) {
        const old = oldEntries[uid];
        const current = newEntries[uid];
        if (!old || !current) {
            changes.push({ uid, before: old, after: current });
        } else {
            for (const field of new Set([...Object.keys(old), ...Object.keys(current)])) {
                if (!sameLoreData(old[field], current[field])) changes.push({ uid, field, before: old[field], after: current[field] });
            }
        }
    }
    const { entries: oldRows, ...oldMeta } = before ?? {};
    const { entries: newRows, ...newMeta } = after ?? {};
    for (const field of new Set([...Object.keys(oldMeta), ...Object.keys(newMeta)])) {
        if (!sameLoreData(oldMeta[field], newMeta[field])) changes.push({ field, before: oldMeta[field], after: newMeta[field] });
    }
    return changes;
}
