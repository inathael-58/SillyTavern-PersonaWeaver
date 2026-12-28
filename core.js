// Persona Weaver — pure helpers.
// No SillyTavern imports here, so everything in this file can be tested in plain Node.

export const SECTION_KEYS = ['core', 'look', 'tension', 'voice', 'samples', 'asymmetry', 'rules'];

export const LABELS = {
    en: {
        core: 'Core',
        look: 'Appearance',
        tension: 'Inner conflict',
        voice: 'Voice',
        samples: 'Voice samples',
        asymmetry: 'What each knows',
        rules: 'Writing rules',
    },
    th: {
        core: 'แก่นตัวตน',
        look: 'รูปลักษณ์',
        tension: 'ความขัดแย้งภายใน',
        voice: 'น้ำเสียง',
        samples: 'ตัวอย่างคำพูด',
        asymmetry: 'สิ่งที่แต่ละฝ่ายรู้',
        rules: 'กฎการเขียนเทิร์น',
    },
};

const THAI_RANGE = '\\u0E00-\\u0E7F';

// ---------------------------------------------------------------------------
// Persona size. The persona sits in every prompt, so every token in it is paid on every
// turn. Each size sets a total budget and how many lines the list-shaped layers may have;
// the caps are enforced on the model's output too, not only asked for.
// ---------------------------------------------------------------------------

export const SIZES = {
    lean: { tokens: 320, lookWords: 38, coreWords: 55, voiceWords: 30, lineWords: 16, lines: { tension: 2, samples: 3, asymmetry: 2, rules: 3 } },
    standard: { tokens: 480, lookWords: 52, coreWords: 75, voiceWords: 45, lineWords: 20, lines: { tension: 3, samples: 4, asymmetry: 3, rules: 4 } },
    rich: { tokens: 760, lookWords: 70, coreWords: 105, voiceWords: 65, lineWords: 24, lines: { tension: 4, samples: 5, asymmetry: 4, rules: 5 } },
};

export const FREEDOM_LEVELS = Object.freeze(['open', 'balanced', 'defined']);

// An older draft has no choice of its own. Invalid stored values always fall back to Balanced.
export function freedomKey(value, savedDefault = 'balanced') {
    const choice = value === undefined ? savedDefault : value;
    return FREEDOM_LEVELS.includes(choice) ? choice : 'balanced';
}

export function sizeKey(size) {
    return Object.hasOwn(SIZES, size) ? size : 'lean';
}

export function sizeSpec(size) {
    return SIZES[sizeKey(size)];
}

/** One size up, for a persona that grows: lean -> standard -> rich (rich stays rich). */
export function nextSize(size) {
    const order = Object.keys(SIZES);
    const i = order.indexOf(sizeKey(size));
    return order[Math.min(i + 1, order.length - 1)];
}

/** Keep at most `max` non-empty lines. Used on model output for the list-shaped layers. */
export function capLines(text, max) {
    const lines = String(text ?? '').split('\n').map(l => l.trimEnd()).filter(l => l.trim());
    return (max > 0 ? lines.slice(0, max) : lines).join('\n');
}

/** Apply the size's line caps to one layer of model output. */
export function fitLayer(key, text, size) {
    const max = sizeSpec(size).lines[key];
    return max ? capLines(text, max) : String(text ?? '').trim();
}

/**
 * Apply the line cap to new layers. For existing layers, keep the whole original if
 * capping would discard any proposed lines: we cannot tell which ones carry old facts.
 */
export function planLayerUpdate(base, proposed, keys, size) {
    const patch = {};
    const kept = [];
    for (const key of keys) {
        const text = String(proposed[key] ?? '').trim();
        if (!text) continue;
        const fitted = fitLayer(key, text, size);
        const lineCap = sizeSpec(size).lines[key];
        if (String(base[key] ?? '').trim() && lineCap && fitted !== capLines(text, 0)) {
            kept.push(key);
        } else {
            patch[key] = fitted;
        }
    }
    return { patch, kept };
}

/** True when version string a is newer than b (1.10.0 > 1.9.3). */
export function newerVersion(a, b) {
    const pa = String(a ?? '').split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b ?? '').split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
}

export function emptySections() {
    return Object.fromEntries(SECTION_KEYS.map(k => [k, '']));
}

export function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Resolve 'auto' to 'th' or 'en' from a sample of the user's own text. */
export function resolveLang(lang, sample = '') {
    if (lang === 'th' || lang === 'en') return lang;
    const text = String(sample ?? '');
    const thai = (text.match(/[฀-๿]/g) || []).length;
    const letters = (text.match(/[A-Za-z฀-๿]/g) || []).length;
    return letters > 0 && thai / letters > 0.3 ? 'th' : 'en';
}

/** Thai prose needs a local call name when the SillyTavern name is Latin-script. */
export function isCrossScriptPersonaName(name, outputLang) {
    const text = String(name ?? '');
    return outputLang === 'th' && /\p{Script=Latin}/u.test(text) && !/\p{Script=Thai}/u.test(text);
}

export const THAI_CALL_NAME_LABEL = 'ชื่อเรียกในเรื่อง';
export const THAI_CALL_NAME_REPLY = '@@CALL_NAME';
const THAI_CALL_NAME_PATTERN = /^[ก-๙]+(?:[ -][ก-๙]+)*$/u;

function normalizeThaiCallName(candidate) {
    const [name] = candidate.split(/[—–(]|[ \t]+-[ \t]+/u, 1);
    const value = name.trim().replace(/^["'“”‘’]|["'“”‘’]$/gu, '').trim();
    return THAI_CALL_NAME_PATTERN.test(value) ? value : '';
}

/** Reuse the call name recorded by a previous Weave or Grow. */
export function readThaiCallName(coreText) {
    const line = new RegExp(`^${THAI_CALL_NAME_LABEL}[ \\t]*:[ \\t]*([^\\r\\n]*)`, 'm');
    return normalizeThaiCallName(String(coreText ?? '').match(line)?.[1] ?? '');
}

/** Extract a first-line call name from replies that may have no CORE block. */
export function splitThaiCallNameReply(raw) {
    const text = String(raw ?? '');
    const header = new RegExp(`^(\\s*(?:(?:\x60{3,}|~{3,})[\\w-]*[ \\t]*\\r?\\n)?[ \\t]*)${THAI_CALL_NAME_REPLY}[ \\t]*\\|([^\\r\\n]*)(?:\\r?\\n|$)`, 'i');
    const match = text.match(header);
    if (!match) return { text, callName: '' };
    return { text: match[1] + text.slice(match[0].length), callName: normalizeThaiCallName(match[2]) };
}

// ---------------------------------------------------------------------------
// Macro masking. generateRaw() runs substituteParams() over every message, so a
// literal {{user}} would be swapped for the real name before the model sees it.
// We hide the two macros behind plain-ASCII placeholders and restore them after.
// ---------------------------------------------------------------------------

export function maskMacros(text) {
    return String(text ?? '')
        .replace(/\{\{\s*user\s*\}\}/gi, '[[user]]')
        .replace(/\{\{\s*char\s*\}\}/gi, '[[char]]')
        .replace(/\{\{/g, '{​{')
        .replace(/\}\}/g, '}​}');
}

export function unmaskMacros(text) {
    return String(text ?? '')
        .replace(/\[\[\s*user\s*\]\]/gi, '{{user}}')
        .replace(/\[\[\s*char\s*\]\]/gi, '{{char}}')
        .replace(/\{​\{/g, '{{')
        .replace(/\}​\}/g, '}}')
        .replace(/​/g, '');
}

// ---------------------------------------------------------------------------
// Thai spacing: models copy the spacing they see around names, so a space in
// "ไป {{user}} ที่" gets repeated forever. Remove spaces that sit between a Thai
// character and a name/macro. Spaces next to English text are left alone.
// ---------------------------------------------------------------------------

export function fixThaiNameSpacing(text, names = []) {
    const tokens = ['{{user}}', '{{char}}', ...names]
        .map(n => String(n ?? '').trim())
        .filter(Boolean);
    const unique = [...new Set(tokens)].sort((a, b) => b.length - a.length);
    if (!unique.length) return String(text ?? '');

    const alt = unique.map(escapeRegExp).join('|');
    const before = new RegExp(`([${THAI_RANGE}])[ \\t]+(${alt})`, 'g');
    const after = new RegExp(`(${alt})[ \\t]+([${THAI_RANGE}])`, 'g');

    let out = String(text ?? '');
    // Run until stable so chains like "ก {{user}} ข {{char}} ค" settle in one call.
    for (let i = 0; i < 4; i++) {
        const next = out.replace(before, '$1$2').replace(after, '$1$2');
        if (next === out) break;
        out = next;
    }
    return out;
}

/** Add a boundary around a retained user macro before it expands to a Latin name. */
export function normalizeMacroSpacingInThai(text) {
    return String(text ?? '')
        .replace(/(\p{Script=Thai})(\{\{\s*user\s*\}\})/giu, '$1 $2')
        .replace(/(\{\{\s*user\s*\}\})(\p{Script=Thai})/giu, '$1 $2');
}

/** Apply name spacing to generated or edited prose while keeping macros literal. */
export function spacePersonaProse(text, { name, charName, lang, callName, thaiSpacing } = {}) {
    const crossScript = isCrossScriptPersonaName(name, lang);
    let out = text;
    if (thaiSpacing) {
        const names = [crossScript ? callName : name, charName];
        const compact = lang === 'th' ? names.filter(value => /\p{Script=Thai}/u.test(value) && !/\p{Script=Latin}/u.test(value)) : names;
        out = fixThaiNameSpacing(out, compact);
    }
    return crossScript ? normalizeMacroSpacingInThai(out) : out;
}

/** Restore macros in a model reply and use the chosen Thai call name in its prose. */
export function tidyGeneratedProse(text, options = {}) {
    const { name, lang, callName } = options;
    let out = unmaskMacros(text);
    if (isCrossScriptPersonaName(name, lang) && callName) out = out.replace(/\{\{\s*user\s*\}\}/gi, () => callName);
    return spacePersonaProse(out, options);
}

// ---------------------------------------------------------------------------
// Parsing model output
// ---------------------------------------------------------------------------

function stripFences(text) {
    return String(text ?? '').replace(/^[ \t]*```[a-zA-Z]*[ \t]*$/gm, '');
}

function cleanBlock(text) {
    return String(text ?? '')
        .replace(/\r\n/g, '\n')
        .replace(/^\s*\n+/, '')
        .replace(/\n+\s*$/, '')
        .trim();
}

/**
 * Parse `<<KEY>> ... <</KEY>>` blocks. Closing tags are optional; a block ends at
 * the next marker of any kind. Unknown keys and any chatter outside blocks are ignored.
 */
export function parseTagged(raw, keys = SECTION_KEYS, { includeEmpty = false } = {}) {
    const text = stripFences(raw);
    const wanted = new Map(keys.map(k => [k.toUpperCase(), k]));
    const re = /<<\s*(\/?)\s*([A-Za-z_]+)\s*>>/g;
    const marks = [];
    let m;
    while ((m = re.exec(text))) {
        marks.push({ close: m[1] === '/', name: m[2].toUpperCase(), start: m.index, end: re.lastIndex });
    }
    const out = {};
    for (let i = 0; i < marks.length; i++) {
        const mark = marks[i];
        if (mark.close) continue;
        const key = wanted.get(mark.name);
        if (!key) continue;
        const next = marks[i + 1];
        const body = cleanBlock(text.slice(mark.end, next ? next.start : text.length));
        if (body || (includeEmpty && !Object.hasOwn(out, key) && next?.close && next.name === mark.name)) {
            out[key] = body;
        }
    }
    return out;
}

const EVIDENCE_REPLY_KEYS = [...SECTION_KEYS, 'evidence', 'summary', 'title'];
const EVIDENCE_LEVELS = ['moment', 'pattern', 'change'];

// A fence may wrap the whole reply or just the evidence rows. null means it
// opened but did not close. Keep the unfenced text intact for tag validation.
function unwrapReplyFence(text) {
    const trimmed = text.trim();
    const open = trimmed.match(/^(`{3,}|~{3,})[^\n`~]*(?:\n|$)/);
    if (!open) return text;
    const close = new RegExp(`^${open[1][0]}{${open[1].length},}$`);
    const lastLine = trimmed.lastIndexOf('\n');
    if (lastLine < 0 || !close.test(trimmed.slice(lastLine + 1).trim())) return null;
    return trimmed.slice(open[0].length, lastLine);
}

function inspectEvidenceBlocks(text) {
    const markers = [...text.matchAll(/<<\s*(\/?)\s*([A-Za-z_]+)\s*>>/g)];
    const hasCloser = markers.some(mark => mark[1]);
    const blocks = new Map();
    let open = '';
    for (let i = 0; i < markers.length; i++) {
        const [tag, slash, name] = markers[i];
        const key = name.toLowerCase();
        if (slash) {
            if (open !== key) return { error: 'invalid-tags', block: key };
            open = '';
            continue;
        }
        if (blocks.has(key)) return { error: 'duplicate-block', block: key };
        if (open) return { error: 'truncated', block: open };
        if (!EVIDENCE_REPLY_KEYS.includes(key)) return { error: 'invalid-tags', block: key };
        if (hasCloser) open = key;
        blocks.set(key, text.slice(markers[i].index + tag.length, markers[i + 1]?.index));
    }
    // Like detectTruncation in api.js, allow the model to omit every closer
    // if the required output is present. A partial tag is evidence of a cut.
    if (open || /<<[^<>\r\n]*>?$/.test(text.trimEnd())) return { error: 'truncated', block: open };
    const last = markers.at(-1)?.[2].toLowerCase();
    if (!hasCloser && last && !blocks.get(last).trim()) {
        return { error: 'truncated', block: last };
    }
    if (!blocks.get('summary')?.trim()) {
        return { error: markers.length && !hasCloser ? 'truncated' : 'missing-summary', block: 'summary' };
    }
    return { blocks };
}

function readEvidenceRows(body, byId, hasFocus) {
    const claims = [];
    const lines = body.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const row = lines[i].trim();
        if (!row) continue;
        const fields = row.match(/^([^|]*)\|([^|]*)\|([^|]*)\|(.*)$/u);
        const [section, requestedLevel, refsField, claim] = fields?.slice(1).map(field => field.trim()) ?? [];
        const key = section?.toLowerCase();
        const level = requestedLevel?.toLowerCase();
        const line = i + 1;
        if (!SECTION_KEYS.includes(key) || !EVIDENCE_LEVELS.includes(level) || !refsField || !claim) {
            return { error: 'malformed-evidence', line };
        }

        const refs = [...new Set(refsField.split(',').map(ref => ref.trim().toLowerCase()))];
        let playerCount = 0;
        let focus = false;
        for (const ref of refs) {
            if (!ref) return { error: 'malformed-evidence', line };
            if (ref === 'focus' && hasFocus === true) {
                focus = true;
                continue;
            }
            if (ref === 'focus' || !Object.hasOwn(byId, ref)) return { error: 'unknown-ref', line, ref };
            const entry = byId[ref];
            if (entry.role === 'player' && !entry.truncated) playerCount++;
        }
        const supported = level === 'moment'
            || (level === 'pattern' && playerCount >= 2)
            || (level === 'change' && (playerCount >= 1 || focus));
        claims.push({ section: key, level: supported ? level : 'moment', refs, claim });
    }
    return { claims };
}

/**
 * Validate an Evolve/Grow reply against its own buildEvidenceWindow().byId.
 * patch contains eligible proposals for review. The helper never applies them.
 * conflictingSections accepts known conflicts from the caller. A model can
 * describe conflicting evidence in a Moment claim. ID checks verify provenance,
 * while the meaning of free-form claims still requires author review.
 * rawHtml on errors is escaped for display.
 */
export function validateEvidenceReply(raw, {
    byId = {},
    hasFocus = false,
    finishReason = '',
    truncated = false,
    conflictingSections = [],
} = {}) {
    const rawText = String(raw ?? '');
    const fail = ({ error, ...details }) => ({
        status: 'error',
        error,
        ...details,
        patch: {},
        rawHtml: rawText.replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        })[char]),
    });
    if (truncated || /^(MAX_TOKENS|length)$/i.test(String(finishReason).trim())) {
        return fail({ error: 'truncated' });
    }
    const source = unwrapReplyFence(rawText.replace(/\r\n?/g, '\n'));
    if (source === null) return fail({ error: 'truncated' });
    const structure = inspectEvidenceBlocks(source);
    if (structure.error) return fail(structure);

    const body = unwrapReplyFence(structure.blocks.get('evidence') ?? '');
    if (body === null) return fail({ error: 'truncated', block: 'evidence' });
    const evidence = readEvidenceRows(body.trim(), byId, hasFocus);
    if (evidence.error) return fail(evidence);
    const { claims } = evidence;
    const conflicts = new Set(Array.from(conflictingSections, key => key.trim().toLowerCase()));

    const sections = {};
    const patch = {};
    for (const key of SECTION_KEYS) {
        if (!structure.blocks.has(key)) continue;
        const text = structure.blocks.get(key).trim();
        const sectionClaims = claims.filter(claim => claim.section === key);
        let level = null;
        if (sectionClaims.some(claim => claim.level === 'moment')) level = 'moment';
        else if (sectionClaims.some(claim => claim.level === 'pattern')) level = 'pattern';
        else if (sectionClaims.length) level = 'change';
        const conflicting = conflicts.has(key);
        const acceptable = Boolean(text && level && level !== 'moment' && !conflicting);
        sections[key] = { text, level, acceptable, conflicting, batchEligible: acceptable && level === 'change' };
        if (acceptable) patch[key] = text;
    }
    return {
        status: Object.keys(sections).length ? 'proposal' : 'no-change',
        sections,
        patch,
        claims,
        summary: structure.blocks.get('summary').trim(),
        title: structure.blocks.get('title')?.trim() ?? '',
    };
}


/** Prepare the before/after review without trimming evidence-backed facts to fit a layer. */
export function planEvidenceReview(result, base, size, normalize = unmaskMacros) {
    const proposals = {};
    for (const key of SECTION_KEYS) {
        const section = result.sections[key];
        if (!section?.text) continue;
        const text = normalize(section.text);
        if (!text.trim() || text.trim() === String(base[key] ?? '').trim()) continue;
        const lineCap = sizeSpec(size).lines[key];
        const overflow = section.acceptable && Boolean(lineCap && fitLayer(key, text, size) !== capLines(text, 0));
        proposals[key] = {
            ...section,
            text,
            overflow,
            acceptable: section.acceptable && !overflow,
            batchEligible: section.batchEligible && !overflow,
        };
    }
    return proposals;
}

/** Clicking a Pattern is both its confirmation and its selection. */
export function selectEvidenceChanges(proposals, selected, action) {
    const next = { ...selected };
    if (action === 'all') {
        for (const [key, proposal] of Object.entries(proposals)) {
            if (proposal.batchEligible) next[key] = true;
        }
    } else if (Object.hasOwn(proposals, action) && proposals[action].acceptable) {
        next[action] = !next[action];
    }
    return next;
}

export function selectedEvidencePatch(proposals, selected) {
    return Object.fromEntries(Object.entries(proposals)
        .filter(([key, proposal]) => proposal.acceptable && selected[key] === true)
        .map(([key, proposal]) => [key, proposal.text]));
}

export { splitKeys, parseLore, parseLoreReply, loreEntryFields } from './lore-plan.js';

export const IDEA_KINDS = ['fit', 'wild'];
export const IDEA_MIXES = ['mix', 'fit', 'wild'];
export const IDEAS_PER_BATCH = 6;
const MAX_IDEAS = 24;

/**
 * Parse `@@IDEA | kind | Title` (kind is fit or wild) followed by a few lines of pitch.
 * `@@IDEA | Title` without a kind is read as kind 'fit'.
 */
export function parseIdeas(raw) {
    const text = stripFences(raw).replace(/\r\n/g, '\n');
    const ideas = [];
    let current = null;
    for (const line of text.split('\n')) {
        const m = line.match(/^\s*@@IDEA\s*\|?\s*(.*?)\s*$/i);
        if (m) {
            if (current) ideas.push(current);
            const fields = m[1].split('|').map(f => f.trim()).filter(Boolean);
            let kind = 'fit';
            const tag = (fields[0] ?? '').toLowerCase().replace(/[^a-z]/g, '');
            if (fields.length > 1 && IDEA_KINDS.includes(tag)) {
                kind = tag;
                fields.shift();
            }
            current = { kind, title: fields.join(' | '), lines: [] };
            continue;
        }
        if (current) current.lines.push(line);
    }
    if (current) ideas.push(current);
    return ideas
        .map(i => ({ kind: i.kind, title: i.title || 'Idea', text: i.lines.join('\n').trim() }))
        .filter(i => i.text)
        .slice(0, MAX_IDEAS);
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

export const NAME_SOURCES = ['mix', 'world', 'new'];
// ---------------------------------------------------------------------------
// Naming script. Models follow the language of the author's notes when they name
// someone, so Thai notes for a Western bot gave Thai names. The script the bot's
// world writes names in is worked out here, told to the model, and checked after.
// ---------------------------------------------------------------------------

const SCRIPTS = {
    thai: /[\u0E00-\u0E7F]/g,
    latin: /[A-Za-z\u00C0-\u024F]/g,
    cjk: /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/g,
};

/** The script most of the letters in a text are written in: 'thai' | 'latin' | 'cjk' | ''. */
export function scriptOf(text) {
    // Macros such as {{user}} and [[char]] are Latin letters in every card; they say nothing.
    const s = String(text ?? '').replace(/\{\{[^}]*\}\}|\[\[[^\]]*\]\]/g, ' ');
    let best = '';
    let most = 0;
    for (const [name, re] of Object.entries(SCRIPTS)) {
        const n = (s.match(re) || []).length;
        if (n > most) { best = name; most = n; }
    }
    return best;
}

/**
 * The script names are written in inside the bot's world. The bot's own name decides;
 * without one, its lorebook's titles, then its card.
 */
export function namingScript({ charName = '', worldNames = '', cardText = '' } = {}) {
    for (const sample of [charName, worldNames, cardText]) {
        const s = scriptOf(sample);
        if (s) return s;
    }
    return '';
}

/**
 * Keep only the world names written in the world's own script. A lorebook whose titles were
 * written in the author's language (Thai titles for a Western bot) would otherwise pull every
 * suggestion toward the author's culture.
 */
export function worldNamesInScript(worldNames, script) {
    const list = String(worldNames ?? '').split(/\s*,\s*/).filter(Boolean);
    if (!script) return list.join(', ');
    return list.filter(n => {
        const s = scriptOf(n);
        return !s || s === script;
    }).join(', ');
}

/** Drop suggested names written in another script than the world's. */
export function keepNamesInScript(names, script) {
    if (!script) return names;
    return names.filter(n => {
        const s = scriptOf(n?.name);
        return !s || s === script;
    });
}

export const NAMES_PER_BATCH = 8;
const MAX_NAMES = 24;

/**
 * Read name suggestions, one per line: `Full name | meaning | gimmick`.
 * Two fields (`Full name | gimmick`) and an em dash or " - " separator are accepted too,
 * as are list bullets, numbering and bold.
 */
export function parseNameLines(text) {
    const out = [];
    const seen = new Set();
    const clean = v => String(v ?? '').trim().replace(/^\*\*|\*\*$/g, '').replace(/^["“'‘]+|["”'’]+$/g, '').trim();
    for (const raw of String(text ?? '').replace(/\r\n/g, '\n').split('\n')) {
        const line = raw.trim().replace(/^(?:[-•*]|\d+[.)])\s*/, '').replace(/^\*\*(.+?)\*\*/, '$1');
        if (!line || /^<<|^@@/.test(line)) continue;
        let name;
        let meaning = '';
        let hook = '';
        if (line.includes('|')) {
            const parts = line.split('|').map(clean);
            name = parts[0];
            if (parts.length >= 3) {
                meaning = parts[1];
                hook = parts.slice(2).filter(Boolean).join(' | ');
            } else {
                hook = parts[1] ?? '';
            }
        } else {
            const m = line.match(/^(.+?)\s*(?:—|–|\s-\s)\s*(.*)$/);
            name = clean(m ? m[1] : line);
            hook = clean(m ? m[2] : '');
        }
        if (!name || name.length > 60) continue;
        const id = name.toLowerCase();
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ name, meaning, hook });
    }
    return out.slice(0, MAX_NAMES);
}

export function mergeNames(existing, batch) {
    const seen = new Set((existing ?? []).map(n => String(n.name).trim().toLowerCase()));
    const out = [...(existing ?? [])];
    for (const n of batch ?? []) {
        const id = String(n.name).trim().toLowerCase();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(n);
    }
    return out.slice(-MAX_NAMES);
}

const LORE_SKIP_TITLE_RE = /\b(secret|gm[- ]?only|spoiler|always on|forms of address|rules?|system|mechanics?|instructions?)\b/i;

/**
 * A short list of the names a lorebook knows (entry titles and first keys), for flavour:
 * houses, clans, places, naming patterns. Entry contents are not sent.
 */
export function worldNameList(entries, maxChars = 900) {
    const seen = new Set();
    const names = [];
    const add = (v) => {
        const n = String(v ?? '').replace(/\s+/g, ' ').trim();
        if (!n || n.length > 40 || /^\d+$/.test(n)) return;
        const id = n.toLowerCase();
        if (seen.has(id)) return;
        seen.add(id);
        names.push(n);
    };
    // Works for ST world files (key, comment, disable) and for a card's embedded
    // character_book (keys, comment/name, enabled).
    const list = Array.isArray(entries) ? entries : Object.values(entries ?? {});
    for (const e of list) {
        if (!e || e.disable || e.enabled === false) continue;
        // GM-only and rule entries are not names; their titles may even spoil a secret.
        if (LORE_SKIP_TITLE_RE.test(String(e.comment || e.name || ''))) continue;
        // Bracketed parts of a title often hold a true identity or a note; leave them out.
        add(String(e.comment || e.name || '').replace(/^\s*(?:npc|place|item|world|lore)\s*[·:|-]\s*/i, '').replace(/\s*[([（【][^)\]）】]*[)\]）】]/g, ''));
        const keys = Array.isArray(e.key) ? e.key : Array.isArray(e.keys) ? e.keys : [];
        if (keys.length) add(keys[0]);
    }
    let out = '';
    for (const n of names) {
        const next = out ? `${out}, ${n}` : n;
        if (next.length > maxChars) break;
        out = next;
    }
    return out;
}

/**
 * Strips decorative HTML, CSS, SVG, script/iframe blocks, base64 image blobs,
 * and fenced html/css/js code blocks so bot card/lore budgets go to real story text.
 */
export function stripBotCodeNoise(raw) {
    const src = String(raw ?? '');
    if (!src) return '';
    return src
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, ' ')
        .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, ' ')
        .replace(/```(?:html|css|js|javascript)\b[\s\S]*?```/gi, ' ')
        .replace(/<\/?[a-z][a-z0-9-]*(?:\s+[^>]*)?>/gi, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Fallback world reader when Cadence Pre-Flight data is unavailable.
 * Reads enabled constant entries from ST World Info objects or embedded character_book arrays,
 * skips GM-only/spoiler/system/rules entries, strips HTML/CSS noise, and caps at maxChars.
 */
export function extractConstantLore(entries, maxChars = 2200) {
    const list = Array.isArray(entries) ? entries : Object.values(entries ?? {});
    const parts = [];
    let used = 0;

    for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e || e.disable === true || e.enabled === false || e.constant !== true) continue;
        const title = String(e.comment || e.name || '').replace(/\s+/g, ' ').trim();
        if (LORE_SKIP_TITLE_RE.test(title)) continue;
        const clean = stripBotCodeNoise(e.content);
        if (!clean) continue;
        const header = title || `Entry ${i + 1}`;
        const block = `[${header}]\n${clean}`;
        const sep = parts.length ? '\n\n' : '';
        if (used + sep.length + block.length > maxChars) {
            const room = maxChars - used - sep.length;
            if (room > header.length + 24) {
                parts.push(block.slice(0, room).trimEnd());
            }
            break;
        }
        parts.push(block);
        used += sep.length + block.length;
    }

    return parts.join('\n\n');
}

/**
 * Normalizes the spoiler-safe object returned by globalThis.Cadence?.getWorldContext?.(botKey).
 * Backward-compatible with 4-field grounding (Cadence < 0.5.6) and full grounding + worldFabric (0.5.6+).
 * Defensively strips any secret/seed field if ever passed.
 */
export function sanitizeCadenceContext(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const g = raw.grounding && typeof raw.grounding === 'object' ? raw.grounding : {};
    const grounding = {
        theme_tone: String(g.theme_tone ?? '').trim(),
        period_era: String(g.period_era ?? '').trim(),
        setting: String(g.setting ?? '').trim(),
        logic_boundaries: String(g.logic_boundaries ?? '').trim(),
    };

    const wf = (raw.worldFabric && typeof raw.worldFabric === 'object')
        ? raw.worldFabric
        : (raw.world_fabric && typeof raw.world_fabric === 'object' ? raw.world_fabric : {});
    const cardKind = raw.cardKind === 'world' || wf.card_kind === 'world' ? 'world' : 'character';
    const worldFabric = {
        card_kind: cardKind,
        social_strata: String(wf.social_strata ?? '').trim(),
        culture_naming: String(wf.culture_naming ?? '').trim(),
        protagonist_hooks: String(wf.protagonist_hooks ?? '').trim(),
    };

    const hasContent = Boolean(
        grounding.theme_tone
        || grounding.period_era
        || grounding.setting
        || grounding.logic_boundaries
        || worldFabric.social_strata
        || worldFabric.culture_naming
        || worldFabric.protagonist_hooks,
    );
    const hasPreflight = raw.hasPreflight === undefined ? hasContent : (Boolean(raw.hasPreflight) && hasContent);

    const t = raw.toggles && typeof raw.toggles === 'object' ? raw.toggles : {};
    const toggles = {
        writingStyle: String(t.writingStyle ?? 'card').trim() || 'card',
        resistance: String(t.resistance ?? 'card').trim() || 'card',
        pov: String(t.pov ?? 'card').trim() || 'card',
        hudTheme: String(t.hudTheme ?? 'clean').trim() || 'clean',
    };

    const tags = Array.isArray(raw.tags)
        ? [...new Set(raw.tags.map(x => String(x ?? '').trim()).filter(Boolean))]
        : [];

    const oppHidden = raw.opposition?.depth === 'hidden';
    const oppositionSurface = oppHidden ? '' : String(raw.oppositionSurface ?? '').trim();

    return {
        hasPreflight,
        cardKind,
        grounding,
        worldFabric,
        toggles,
        tags,
        oppositionSurface,
    };
}

// ---------------------------------------------------------------------------
// The user's role as the card fixes it
// ---------------------------------------------------------------------------

const ROLE_HEADING = /^\s*#{1,6}\s*.*\b(premise|protagonist|player|user|your role|you are|role|setup|set-up|backstory|background|scenario|story)\b|^\s*#{1,6}\s*.*(บทบาท|ผู้เล่น|ตัวเอก|ปูเรื่อง|เนื้อเรื่อง|ฉากหลัง)/i;
const ROLE_LINE = /^\s*(?:[-*•]\s*)?(?:unknown to \{\{user\}\},\s*)?\{\{user\}\}(?:'s)?\s+(?:is|was|are|were|has|had|wears|carries|calls|lives|works|serves|belongs|became|becomes|starts|begins|arrives|must)\b|^\s*(?:[-*•]\s*)?\{\{user\}\}\s*(?:เป็น|คือ|ถูก|มี|อาศัย|ทำงาน)|^\s*(?:[-*•]\s*)?you (?:are|play)\b/i;
const WRITING_RULE = /\b(?:never|don'?t|do not|avoid|must not|only)\b[^.\n]*\b(?:write|speak|act|decide|narrat|control|impersonat|describe)|\b(?:write|speak|act|decide|control)\s+(?:for|as)\s+\{\{user\}\}|\{\{user\}\}'s\s+(?:dialogue|thoughts|actions|decisions|turns?|lines)\b/i;

/**
 * Pull out what a card fixes about {{user}}: sections whose heading reads like the premise or
 * the player's role, plus lines elsewhere that say what {{user}} is ("{{user}} is…", "you are…").
 * Writing rules about {{user}} ("never write {{user}}'s dialogue") are skipped. The scenario is
 * included first because it usually states the set-up.
 * @param {{description?:string, personality?:string, scenario?:string}} card
 */
export function extractUserRole(card, maxChars = 1800) {
    const chunks = [];
    const seen = new Set();
    const push = (text) => {
        const t = String(text ?? '').replace(/\n{3,}/g, '\n\n').trim();
        if (!t) return;
        const id = t.toLowerCase();
        if (seen.has(id)) return;
        seen.add(id);
        chunks.push(t);
    };

    const scenario = String(card?.scenario ?? '').trim();
    if (/\{\{user\}\}|\byou\b/i.test(scenario)) push(scenario);

    for (const field of [card?.description, card?.personality]) {
        const lines = String(field ?? '').replace(/\r\n/g, '\n').split('\n');
        let inRole = false;
        let section = [];
        const flush = () => { if (section.length) push(section.join('\n')); section = []; };
        for (const line of lines) {
            if (/^\s*#{1,6}\s/.test(line)) {
                flush();
                inRole = ROLE_HEADING.test(line);
                continue;
            }
            if (inRole) {
                if (!WRITING_RULE.test(line)) section.push(line);
                continue;
            }
            for (const sentence of line.split(/(?<=[.!?。])\s+/)) {
                if (ROLE_LINE.test(sentence) && !WRITING_RULE.test(sentence)) push(sentence.replace(/^\s*[-*•]\s*/, ''));
            }
        }
        flush();
    }

    let out = '';
    for (const c of chunks) {
        const next = out ? `${out}\n\n${c}` : c;
        if (next.length > maxChars) {
            if (!out) out = c.slice(0, maxChars);
            break;
        }
        out = next;
    }
    return out;
}

/** Add a new batch to the ideas already shown, skipping repeated titles, keeping the list bounded. */
export function mergeIdeas(existing, batch) {
    const seen = new Set((existing ?? []).map(i => String(i.title).trim().toLowerCase()));
    const out = [...(existing ?? [])];
    for (const idea of batch ?? []) {
        const id = String(idea.title).trim().toLowerCase();
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(idea);
    }
    return out.slice(-MAX_IDEAS);
}

/** How many fitting and wild ideas a batch should hold for a mix setting. */
export function ideaSplit(mix, total = IDEAS_PER_BATCH) {
    if (mix === 'fit') return { fit: total, wild: 0 };
    if (mix === 'wild') return { fit: 0, wild: total };
    const wild = Math.ceil(total / 2);
    return { fit: total - wild, wild };
}

// ---------------------------------------------------------------------------
// Persona text <-> sections
// ---------------------------------------------------------------------------

function normalizeSamples(text) {
    return String(text ?? '')
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
        .map(l => `- ${l.replace(/^[-•*]\s*/, '')}`)
        .join('\n');
}

export function assemblePersona(sections, lang = 'en') {
    const labels = LABELS[lang] ?? LABELS.en;
    const blocks = [];
    for (const key of SECTION_KEYS) {
        const value = String(sections?.[key] ?? '').trim();
        if (!value) continue;
        blocks.push(key === 'samples'
            ? `${labels[key]}:\n${normalizeSamples(value)}`
            : `${labels[key]}: ${value}`);
    }
    return blocks.join('\n\n');
}

/** Inverse of assemblePersona. Text with no recognised labels becomes `core`. */
export function parsePersona(text) {
    const result = emptySections();
    const src = String(text ?? '').replace(/\r\n/g, '\n');

    const labelMap = new Map();
    for (const lang of Object.keys(LABELS)) {
        for (const key of SECTION_KEYS) labelMap.set(LABELS[lang][key].toLowerCase(), key);
    }

    const lineRe = /^\s*([^\n:：]{1,40}?)\s*[:：]\s*(.*)$/;
    const preamble = [];
    let current = null;
    let matched = false;

    for (const line of src.split('\n')) {
        const m = line.match(lineRe);
        const key = m ? labelMap.get(m[1].trim().toLowerCase()) : undefined;
        if (key) {
            current = key;
            matched = true;
            result[key] = result[key] ? `${result[key]}\n${m[2]}` : m[2];
            continue;
        }
        if (current) result[current] += `\n${line}`;
        else preamble.push(line);
    }

    if (!matched) {
        result.core = src.trim();
        return result;
    }
    const lead = preamble.join('\n').trim();
    if (lead) result.core = result.core ? `${lead}\n${result.core}` : lead;
    for (const key of SECTION_KEYS) result[key] = result[key].trim();
    return result;
}

/** Non-empty patch values replace the base; everything else is kept. */
export function applyPatch(base, patch) {
    const merged = { ...emptySections(), ...(base ?? {}) };
    for (const key of SECTION_KEYS) {
        const v = String(patch?.[key] ?? '').trim();
        if (v) merged[key] = v;
    }
    return merged;
}

export function changedKeys(before, after) {
    return SECTION_KEYS.filter(k => String(before?.[k] ?? '').trim() !== String(after?.[k] ?? '').trim());
}

export function estimateTokens(text) {
    const s = String(text ?? '');
    const thai = (s.match(/[฀-๿]/g) || []).length;
    return Math.ceil(thai / 1.6 + (s.length - thai) / 4);
}

// ---------------------------------------------------------------------------
// Thinking models (DeepSeek reasoner, R1, o-series, Gemini thinking...)
//
// Their reasoning counts against max_tokens. With a small budget they can spend all of it
// thinking and send back reasoning with no answer: the provider bills the tokens, but the
// answer the extension gets is empty. Some providers return the reasoning in its own field,
// others inline as <think>...</think> at the start of the content.
// ---------------------------------------------------------------------------

/** Answer budget for a source known to think first. */
export const THINKING_MULTIPLIER = 4;
export const THINKING_CAP = 16000;
export function thinkingBudget(base) {
    const n = Math.max(1, Math.round(Number(base) || 0));
    return Math.max(n, Math.min(n * THINKING_MULTIPLIER, THINKING_CAP));
}

/**
 * Split a reply into the answer and the model's thinking.
 * Removes complete <think>/<thinking>/<reasoning> blocks, and an unclosed one at the start
 * (the model was cut off mid-thought).
 * @returns {{text:string, thinking:boolean}} thinking: there was reasoning, in its own field or inline
 */
export function splitThinking(content, reasoning = '') {
    let text = String(content ?? '');
    let thinking = Boolean(String(reasoning ?? '').trim());
    const closed = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
    if (closed.test(text)) { thinking = true; text = text.replace(closed, ''); }
    const open = /^\s*<(think|thinking|reasoning)>[\s\S]*$/i;
    if (open.test(text)) { thinking = true; text = ''; }
    return { text: text.trim() ? text.replace(/^\s+/, '') : '', thinking };
}

// ---------------------------------------------------------------------------
// Chat -> transcript / style statistics
// ---------------------------------------------------------------------------

function compact(text, maxChars) {
    let s = String(text ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (s.length > maxChars) s = `${s.slice(0, maxChars)}…`;
    return s;
}

function visibleMessages(chat) {
    return (Array.isArray(chat) ? chat : [])
        .filter(m => m && !m.is_system && typeof m.mes === 'string' && m.mes.trim());
}

export function buildTranscript(chat, {
    maxMessages = 40,
    maxChars = 12000,
    perMessageChars = 1500,
    onlyUser = false,
    userName = 'User',
    charName = 'Character',
} = {}) {
    const msgs = visibleMessages(chat);
    const picked = (onlyUser ? msgs.filter(m => m.is_user) : msgs).slice(-maxMessages);
    const lines = picked.map(m => `${m.is_user ? userName : (m.name || charName)}: ${compact(m.mes, perMessageChars)}`);

    const kept = [];
    let total = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
        if (total + lines[i].length > maxChars && kept.length) break;
        kept.unshift(lines[i].slice(0, maxChars));
        total += lines[i].length + 1;
    }
    return kept.join('\n');
}

function cutEvidenceText(text, limit) {
    if (limit <= 0) return '';
    if (limit >= text.length) return text;
    for (const macro of text.matchAll(/\[\[\s*(?:user|char)\s*\]\]/gi)) {
        if (macro.index < limit && limit < macro.index + macro[0].length) {
            return text.slice(0, macro.index).trimEnd();
        }
    }
    // Keep UTF-16 surrogate pairs intact at the cutoff.
    if (/[\uD800-\uDBFF]/.test(text[limit - 1])) limit--;
    return text.slice(0, limit).trimEnd();
}

function evidenceHeader(id, { role, truncated }) {
    return `[${id}|${role}${truncated ? '|cut' : ''}] `;
}

/** The newest visible window, with IDs assigned in chronological order per request. */
export function buildEvidenceWindow(chat, {
    msgCount = 40,
    maxChars = 12000,
    perMessageChars = 1500,
} = {}) {
    const messages = visibleMessages(chat);
    const kept = [];
    let total = 0;
    for (let i = messages.length - 1; i >= 0 && kept.length < msgCount; i--) {
        const message = messages[i];
        const role = message.is_user === true ? 'player' : 'other';
        const content = maskMacros(compact(message.mes
            .replace(/<<|>>/g, tag => tag === '<<' ? '＜＜' : '＞＞')
            .replace(/\[\s*m\d+\s*\|\s*(?:player|other)\s*(?:\|\s*cut\s*)?\]/gi, header => `［${header.slice(1, -1)}］`)
            .replace(/[\r\n\u0085\u2028\u2029]+/g, ' '), Infinity));
        const entry = {
            role,
            truncated: content.length > perMessageChars,
            text: cutEvidenceText(content, perMessageChars),
        };
        // Adding an older message renumbers the window. Across all headers,
        // the net ID cost is exactly the width of the next sequential ID.
        const id = `m${kept.length + 1}`;
        const separator = kept.length ? 1 : 0;
        let header = evidenceHeader(id, entry);
        if (total + separator + header.length + entry.text.length > maxChars) {
            // Match the transcript's newest contiguous window. Only the newest
            // message may be shortened to fit the total budget.
            if (kept.length) break;
            entry.truncated = true;
            header = evidenceHeader(id, entry);
            if (header.length > maxChars) break;
            entry.text = cutEvidenceText(entry.text, maxChars - header.length);
        }
        total += separator + header.length + entry.text.length;
        kept.push({ entry, source: message.mes });
    }
    kept.reverse();
    const entries = kept.map(({ entry }, i) => ({ id: `m${i + 1}`, ...entry }));
    const byId = Object.fromEntries(entries.map(entry => [entry.id, entry]));
    const text = entries.map(entry => evidenceHeader(entry.id, entry) + entry.text).join('\n');
    const sources = Object.fromEntries(entries.map(({ id }, i) => [id, kept[i].source]));
    return { text, entries, byId, sources };
}

export function styleStats(chat, { maxMessages = 60 } = {}) {
    const mine = visibleMessages(chat).filter(m => m.is_user).slice(-maxMessages).map(m => compact(m.mes, 4000));
    if (!mine.length) return null;

    const lengths = mine.map(s => s.length).sort((a, b) => a - b);
    const pct = (pred) => Math.round((mine.filter(pred).length / mine.length) * 100);
    const median = lengths.length % 2
        ? lengths[(lengths.length - 1) / 2]
        : Math.round((lengths[lengths.length / 2 - 1] + lengths[lengths.length / 2]) / 2);

    return {
        count: mine.length,
        medianChars: median,
        avgChars: Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length),
        shortPct: pct(s => s.length <= 80),
        questionPct: pct(s => /[?？]/.test(s)),
        exclaimPct: pct(s => /[!！]/.test(s)),
        ellipsisPct: pct(s => /(\.{3}|…)/.test(s)),
        quotedSpeechPct: pct(s => /["“”「」『』]/.test(s)),
        actionMarkupPct: pct(s => /\*[^*\n]+\*/.test(s)),
    };
}

export function formatStats(stats) {
    if (!stats) return '';
    return [
        `messages analysed: ${stats.count}`,
        `length (characters): median ${stats.medianChars}, average ${stats.avgChars}`,
        `short messages (80 characters or fewer): ${stats.shortPct}%`,
        `contain a question: ${stats.questionPct}%`,
        `contain "!": ${stats.exclaimPct}%`,
        `contain an ellipsis: ${stats.ellipsisPct}%`,
        `contain quoted speech: ${stats.quotedSpeechPct}%`,
        `contain *action* markup: ${stats.actionMarkupPct}%`,
    ].join('\n');
}

// ---------------------------------------------------------------------------
// Lorebook helpers
// ---------------------------------------------------------------------------

const FILE_UNSAFE = /[\\/:*?"<>|]/g;

/**
 * `PW - <name>`. A grown persona shares its name with the one it grew from, so its book
 * carries the stage title too (`PW - <name> (<stage>)`) and never overwrites the original's.
 */
export function loreBookName(personaName, stage = '') {
    const clean = String(personaName ?? '').replace(FILE_UNSAFE, '').trim() || 'Persona';
    const tag = String(stage ?? '').replace(FILE_UNSAFE, '').replace(/[()]/g, '').replace(/\s+/g, ' ').trim();
    return tag ? `PW - ${clean} (${tag})` : `PW - ${clean}`;
}

/** A short stage title from model output: first line, no quotes or bullets, at most 40 characters. */
export function cleanStageTitle(text) {
    const line = String(text ?? '').split('\n').map(l => l.trim()).find(Boolean) ?? '';
    const t = line.replace(/^(?:[-•*]|\d+[.)])\s*/, '').replace(/^\*\*|\*\*$/g, '').replace(/^["“'‘「]+|["”'’」]+$/g, '').trim();
    return t.length > 40 ? `${t.slice(0, 39).trimEnd()}…` : t;
}
