// Persona Weaver — SillyTavern extension.
// Turns a rough persona into a layered one (inner conflict, voice samples, asymmetric knowledge,
// turn-writing rules), mines your real chat style, evolves the persona after an arc (or grows a
// sparse one into a new, more detailed persona with the same name), and can add extra details
// into a keyword-triggered lorebook.

import {
    characters,
    chat,
    eventSource,
    event_types,
    getRequestHeaders,
    name1,
    name2,
    saveSettings,
    saveSettingsDebounced,
    this_chid,
} from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';
import { getCurrentLocale } from '../../../i18n.js';
import { power_user } from '../../../power-user.js';
import { getUserAvatars, setPersonaDescription, setUserAvatar, user_avatar } from '../../../personas.js';
import { getContext } from '../../../st-context.js';
import { SlashCommand } from '../../../slash-commands/SlashCommand.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
import { createDiagnostics } from './diagnostics.js';
import { installThemePalette } from './theme-palette.js';
import { getTokenCountAsync } from '../../../tokenizers.js';
import { createWorldInfoEntry, loadWorldInfo, saveWorldInfo, updateWorldInfoList, world_names, world_info } from '../../../world-info.js';
import * as worldInfoHost from '../../../world-info.js';

import * as api from './api.js';
import * as core from './core.js';
import { SECTION_KEYS } from './core.js';
import { STRINGS, fmt, resolveUiLang } from './i18n.js';
import * as prompts from './prompts.js';
import * as lorePlan from './lore-plan.js';
import { loreAddLabel, loreCheckMarkup, lorePlanLabel, lorePlanStatusMarkup, loreReviewSummaryMarkup, renderLoreStep } from './lore-ui.js';

const MODULE = 'persona_weaver';
const VERSION = '0.10.0'; // keep in sync with manifest.json
const BASE_URL = new URL('.', import.meta.url);
/** Every file of the extension, so a hard refresh can replace all of them in the browser cache. */
const FILES = ['index.js', 'api.js', 'core.js', 'lore-plan.js', 'lore-ui.js', 'prompts.js', 'i18n.js', 'diagnostics.js', 'theme-palette.js', 'style.css', 'manifest.json'];

// Extensions > Persona Weaver > Diagnose (and /pweave-debug): opens the weaver, measures it, reports.
const DIAG = createDiagnostics({
    name: 'Persona Weaver',
    version: VERSION,
    baseUrl: BASE_URL,
    open: () => openWeaver(),
    close: () => closeWeaver(),
    isOpen: () => !!document.getElementById('pw_overlay'),
    overlay: () => document.getElementById('pw_overlay'),
    frame: () => document.querySelector('#pw_overlay .pw-panel'),
    state: () => `uiLang=${settings().uiLang} lang=${settings().lang}`,
});
const DRAFT_KEY = 'persona_weaver_draft';

const DEFAULTS = Object.freeze({
    uiLang: 'auto',
    lang: 'auto',
    keywordLanguage: 'auto',
    customKeywordLanguage: '',
    thaiSpacing: true,
    useCharCard: true,
    weaveTokens: 1500,
    otherTokens: 1000,
    messages: 40,
    size: 'lean',
    freedom: 'balanced',
    ideaMix: 'mix',
    nameSource: 'mix',
    namesWithWeave: true,
    source: 'main',
    timeoutSec: 120,
    /** Sources that once sent back reasoning with no answer: they get thinkingBudget() room. */
    thinkingSources: {},
    /** DeepSeek profiles: let the model think first (off = Weaver asks it to skip thinking). */
    deepseekThink: false,
});
/** Warn when the persona is this much over its size budget. */
const BUDGET_SLACK = 1.15;
const CHAR_CARD_CHARS_CADENCE = 1000;
const CHAR_CARD_CHARS_FALLBACK = 2200;
const CONSTANT_LORE_CHARS = 2000;
const GREETING_CHARS = 1500;

function settings() {
    extension_settings[MODULE] = Object.assign({}, DEFAULTS, extension_settings[MODULE]);
    return extension_settings[MODULE];
}

function ui() {
    return STRINGS[resolveUiLang(settings().uiLang, getCurrentLocale())] ?? STRINGS.en;
}

const state = {
    mode: 'weave',
    target: 'new',
    name: '',
    callName: '',
    autoCallName: null, // { name, value } when a reply establishes a Thai call name without editing CORE
    notes: '',
    sections: core.emptySections(),
    loreOn: false,
    lore: [],
    loreProposals: [],
    loreBookCheck: null,
    loreReview: null,
    loreDataChanges: null,
    pendingLoreWrite: null,
    lastLoreSaveKey: '',
    pendingPersonaCreates: new Map(),
    saving: false,
    selectAfter: true,
    msgCount: DEFAULTS.messages,
    freedom: DEFAULTS.freedom,
    evolve: null,
    evolveKind: 'adjust', // 'adjust': patch this persona | 'grow': grow it into a new persona with the same name
    growFrom: null, // 'active' | 'draft'; null = the active persona when there is one
    growFocus: '', // what has grown, in the author's words; empty = find it in the story
    growSize: null, // size of the grown sheet; null = one step above the current size
    grow: null, // the grown sheet, waiting to be opened in the editor
    branch: null, // { title, fromName, fromAvatar, lorebook }: the new persona grows out of another one
    history: [],
    lastRaw: '',
    charSel: null, // '' = no character, '@current' = this chat's character, else a character avatar
    useCadence: true, // true: reuse Cadence Pre-Flight world context and skip raw Constant Lore
    ideas: [],
    premise: '', // the chosen idea(s): the foundation every prompt builds on
    gender: '', // '' | 'female' | 'male' | 'nonbinary'
    names: [], // [{ name, meaning, hook }] suggestions; tapping one fills the name field
    nameInfo: null, // { name, meaning, gimmick } for the chosen name
    collapsed: {}, // step key -> true when the user folded that step
    breakRole: false, // true: ideas and weave may depart from the role the card fixes
    pronouns: '', // optional free text, e.g. "she/her" or "ข้า/เจ้า"

    busy: false,
    sendingTo: '',
    lastError: '', // shown inline under the API bar until dismissed or the next request
    lastCall: null,
    tokenCount: 0,
    initialised: false,
};

/** Thrown when the user declines a request in the confirm dialog. */
class Cancelled extends Error {}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function slashEscape(value) {
    return String(value ?? '')
        .replace(/\{\{|\}\}/g, '')
        .replace(/[|\r\n]/g, ' ')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .trim();
}

function hasActivePersona() {
    return Boolean(user_avatar) && Boolean(power_user.personas?.[user_avatar]);
}

function personaName() {
    if (state.target === 'active') return name1;
    return state.name.trim() || name1;
}

function charSel() {
    if (state.charSel === null) state.charSel = settings().useCharCard ? '@current' : '';
    return state.charSel;
}

/** The bot the persona is built for: this chat's character, one picked from the list, or none. */
function targetChar() {
    const sel = charSel();
    if (!sel) return undefined;
    if (sel === '@current') return characters?.[this_chid];
    return (characters ?? []).find(c => c?.avatar === sel);
}

function currentCharName() {
    return targetChar()?.name ?? '';
}

/**
 * The opening scene. For this chat's character, the first message actually on screen
 * (it reflects the greeting the player swiped to); otherwise the card's first message.
 */
function greetingFor(c) {
    const cur = characters?.[this_chid];
    if (c && cur && c.avatar === cur.avatar) {
        const first = (Array.isArray(chat) ? chat : []).find(m => m && !m.is_system);
        if (first && !first.is_user && String(first.mes ?? '').trim()) return first.mes;
    }
    return c?.first_mes ?? '';
}

/** What the card fixes about {{user}} (premise section, "{{user}} is…" lines, scenario). Cached per card. */
const roleCache = new Map();
function cardRole(c) {
    if (!c) return '';
    const key = `${c.avatar}|${String(c.description ?? '').length}|${String(c.scenario ?? '').length}`;
    if (!roleCache.has(key)) {
        roleCache.set(key, core.extractUserRole({
            description: core.stripBotCodeNoise(c.description),
            personality: core.stripBotCodeNoise(c.personality),
            scenario: core.stripBotCodeNoise(c.scenario),
        }));
    }
    return roleCache.get(key);
}

/** Reads spoiler-free world context from Cadence (v0.5.6+ or legacy 4-field grounding) if installed. */
function cadenceContextFor(c) {
    if (!c) return null;
    try {
        const fn = globalThis.Cadence?.getWorldContext;
        if (typeof fn !== 'function') return null;
        return core.sanitizeCadenceContext(fn(c.avatar));
    } catch {
        return null;
    }
}

/** Fallback Constant Lore reader (cached per bot) used when Cadence Pre-Flight is unavailable or toggled off. */
const constantLoreCache = new Map();
async function constantLoreFor(c) {
    if (!c) return '';
    const book = c?.data?.extensions?.world || '';
    const embedded = c?.data?.character_book?.entries;
    const key = `${c.avatar || ''}|${book}|${Array.isArray(embedded) ? embedded.length : Object.keys(embedded || {}).length}`;
    if (constantLoreCache.has(key)) return constantLoreCache.get(key);
    let lore = '';
    try {
        const chunks = [];
        if (book && (!Array.isArray(world_names) || world_names.includes(book))) {
            const data = await loadWorldInfo(book);
            const fromBook = core.extractConstantLore(data?.entries, CONSTANT_LORE_CHARS);
            if (fromBook) chunks.push(fromBook);
        }
        const remaining = CONSTANT_LORE_CHARS - chunks.join('\n\n').length;
        if (remaining > 120 && embedded) {
            const fromCard = core.extractConstantLore(embedded, remaining);
            if (fromCard && !chunks.includes(fromCard)) chunks.push(fromCard);
        }
        lore = chunks.join('\n\n').slice(0, CONSTANT_LORE_CHARS).trim();
    } catch {
        lore = '';
    }
    constantLoreCache.set(key, lore);
    return lore;
}

function buildCharCardSnapshot(c, { maxCardChars = CHAR_CARD_CHARS_FALLBACK, constantLore = '' } = {}) {
    if (!c) return undefined;
    const role = cardRole(c);
    const parts = [
        core.stripBotCodeNoise(c.personality),
        role ? '' : core.stripBotCodeNoise(c.scenario),
        core.stripBotCodeNoise(c.description),
    ].filter(Boolean);
    const text = parts.join('\n\n').slice(0, maxCardChars).trim();
    const greeting = core.stripBotCodeNoise(greetingFor(c)).slice(0, GREETING_CHARS).trim();
    if (!text && !greeting && !role && !constantLore) return undefined;
    return { name: c.name, text, greeting, role, roleLocked: !state.breakRole, constantLore };
}

function currentCharCard() {
    const c = targetChar();
    if (!c) return undefined;
    const cad = state.useCadence !== false ? cadenceContextFor(c) : null;
    const maxCardChars = cad?.hasPreflight ? CHAR_CARD_CHARS_CADENCE : CHAR_CARD_CHARS_FALLBACK;
    return buildCharCardSnapshot(c, { maxCardChars });
}

/**
 * Token-saving context resolver for AI calls:
 * - When Cadence Pre-Flight is available and enabled: send cadenceCtx + 1000-char card + role + greeting, skip raw Constant Lore.
 * - Otherwise: send 2200-char card + role + greeting + 2000-char Constant Lore.
 */
async function resolveCharContext({ includeGreeting = true } = {}) {
    const c = targetChar();
    if (!c) return { charCard: undefined, cadenceCtx: null };
    const rawCad = cadenceContextFor(c);
    const useCad = Boolean(rawCad?.hasPreflight && state.useCadence !== false);
    const cadenceCtx = useCad ? rawCad : null;
    const constantLore = useCad ? '' : await constantLoreFor(c);
    const maxCardChars = useCad ? CHAR_CARD_CHARS_CADENCE : CHAR_CARD_CHARS_FALLBACK;
    const card = buildCharCardSnapshot(c, { maxCardChars, constantLore });
    const charCard = card && !includeGreeting ? { ...card, greeting: '' } : card;
    return { charCard, cadenceCtx };
}

/** True when the chat has none of the player's own messages yet (a fresh start). */
function isFreshChat() {
    return !core.styleStats(chat);
}

/** The name the persona will carry: the typed one for a new persona, the active one otherwise. */
function currentPersonaName() {
    return state.target === 'new' ? state.name.trim() : String(name1 ?? '').trim();
}

/** The meaning and gimmick of the current name, if any were chosen or written. */
function activeNameInfo() {
    const ni = state.nameInfo;
    if (!ni || !ni.name || ni.name !== currentPersonaName()) return null;
    return String(ni.meaning ?? '').trim() || String(ni.gimmick ?? '').trim() ? ni : null;
}

/** Author constraints and approved name details shared by prompt builders. */
function identity() {
    const nameInfo = activeNameInfo();
    return {
        premise: state.premise, gender: state.gender, pronouns: state.pronouns,
        freedom: state.freedom, nameInfo: nameInfo?.pending ? null : nameInfo,
    };
}

function hasSections(sections = state.sections) {
    return SECTION_KEYS.some(k => String(sections[k] ?? '').trim());
}

/**
 * Output language. Auto follows the bot's card when a bot is picked: the persona is read
 * next to that card on every turn, so it should speak the card's language, whatever
 * language the author typed their notes in. Without a bot, it follows the author's text.
 */
function concreteLang() {
    const setting = settings().lang;
    if (setting === 'th' || setting === 'en') return setting;
    const card = currentCharCard();
    const cardSample = card ? `${card.role ?? ''}\n${card.text ?? ''}\n${card.greeting ?? ''}` : '';
    if (cardSample.trim()) return core.resolveLang('auto', cardSample);
    const sample = `${state.premise}\n${state.notes}\n${SECTION_KEYS.map(k => state.sections[k]).join('\n')}`;
    if (!sample.trim()) return resolveUiLang(settings().uiLang, getCurrentLocale());
    return core.resolveLang('auto', sample);
}

function finalText() {
    const lang = concreteLang();
    const text = core.assemblePersona(state.sections, lang);
    return core.isCrossScriptPersonaName(currentPersonaName(), lang) ? core.normalizeMacroSpacingInThai(text) : text;
}

function tidy(text) {
    let out = core.unmaskMacros(text);
    if (settings().thaiSpacing) out = core.fixThaiNameSpacing(out, [personaName(), currentCharName()]);
    return out;
}

function generatedProse(name, lang, callName) {
    const charName = currentCharName();
    const thaiSpacing = settings().thaiSpacing;
    return text => core.tidyGeneratedProse(text, { name, charName, lang, callName, thaiSpacing });
}

function rememberedCallName(name, sections) {
    return core.readThaiCallName(sections.core) || (state.autoCallName?.name === name ? state.autoCallName.value : '');
}

function pushHistory(draft) {
    state.history.push({
        sections: { ...state.sections }, lore: lorePlan.copyLoreDraft(state.lore),
        loreProposals: lorePlan.copyLoreDraft(state.loreProposals), autoCallName: state.autoCallName, draft,
    });
    if (state.history.length > 10) state.history.shift();
}

// ---------------------------------------------------------------------------
// Model calls
// ---------------------------------------------------------------------------

function sizeNow() {
    return core.sizeKey(settings().size);
}

function budgetNow() {
    return core.sizeSpec(sizeNow()).tokens;
}

/**
 * Every request goes through here: the user sees the task, the API, the size of the request
 * and (on demand) the exact text, and must press Send. Nothing is sent otherwise.
 */
async function callModel(p, responseLength, task, { beforeSend, onTruncated, beforeRecord, retryThinking = true } = {}) {
    const t = ui();
    let note = '';
    for (let attempt = 0; attempt < 2; attempt++) {
        const pick = await confirmRequest({ task, p, maxTokens: responseLength, note });
        if (!pick) throw new Cancelled(t.cancelled);
        beforeSend?.();
        const { src, maxTokens } = pick;

        const label = api.sourceLabel(src, t.apiMain);
        state.sendingTo = label;
        render();
        const t0 = Date.now();
        try {
            const raw = await api.send(src, p, maxTokens, settings().timeoutSec * 1000, {
                timeout: n => fmt(t.errTimeout, { n }),
                empty: t.errEmpty,
                thinking: n => fmt(t.errThinking, { n }),
                noProfiles: t.errNoProfiles,
            }, { noThinking: thinkingOff(src), onTruncated });
            beforeRecord?.();
            state.lastRaw = raw;
            if (/<<\s*CONFLICT\s*>>/i.test(raw)) throw new Error(t.errPremiseConflict);
            return raw;
        } catch (err) {
            // A thinking model used the whole budget on its reasoning. Remember that this source
            // thinks, so it gets more room from now on, and offer to send once more (the user
            // still confirms: nothing goes out without asking).
            if (!(err instanceof api.ThinkingOnly) || !retryThinking || attempt > 0 || maxTokens >= core.thinkingBudget(responseLength)) throw err;
            markThinking(src);
            note = fmt(t.thinkingRetry, { n: maxTokens });
        } finally {
            state.lastCall = { label, ms: Date.now() - t0 };
            state.sendingTo = '';
            render();
        }
    }
    throw new Error(t.errEmpty);
}

function isThinking(src) {
    return Boolean(settings().thinkingSources?.[src]);
}

function markThinking(src) {
    const s = settings();
    if (s.thinkingSources?.[src]) return;
    s.thinkingSources = { ...(s.thinkingSources ?? {}), [src]: true };
    saveSettingsDebounced();
}

/** True when Weaver asks this source to answer without thinking. */
function thinkingOff(src) {
    return !settings().deepseekThink && api.canSkipThinking(src);
}

/** Answer budget for a source: more room when it is known to think first. */
function budgetFor(src, base) {
    return isThinking(src) && !thinkingOff(src) ? core.thinkingBudget(base) : base;
}

async function askBlocks(p, keys, responseLength, task, readCallName = false) {
    const raw = await callModel(p, responseLength, task);
    const reply = readCallName ? core.splitThaiCallNameReply(raw) : { text: raw };
    const parsed = core.parseTagged(reply.text, keys, { includeEmpty: true });
    if (!Object.keys(parsed).length) throw new Error(ui().errFormat);
    if (reply.callName) parsed.callName = reply.callName;
    return parsed;
}

function layerPatch(base, parsed, keys, size, { notifyEmpty = false, normalize = tidy } = {}) {
    const { patch, kept } = core.planLayerUpdate(base, parsed, keys, size);
    if (kept.length) {
        const t = ui();
        toastr.warning(fmt(t.layerOverflow, { layers: kept.map(k => t['sec_' + k]).join(', ') }), t.title);
    } else if (notifyEmpty && !Object.keys(patch).length) {
        const t = ui();
        toastr.info(t.layerNoProposal, t.title);
    }
    return Object.fromEntries(Object.entries(patch).map(([key, text]) => [key, normalize(text)]));
}

function applyLayerPatch(patch) {
    if (!Object.keys(patch).length) return;
    pushHistory();
    state.sections = core.applyPatch(state.sections, patch);
}

async function run(task) {
    if (state.busy) return;
    state.busy = true;
    state.lastRaw = '';
    state.lastError = '';
    render();
    try {
        await task();
    } catch (err) {
        if (err instanceof Cancelled) {
            toastr.info(err.message, ui().title, { timeOut: 2500 });
        } else {
            console.error('[Persona Weaver]', err);
            state.lastError = String(err?.message ?? err);
            toastr.error(state.lastError, ui().title);
        }
    } finally {
        state.busy = false;
        state.sendingTo = '';
        render();
    }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function loadActive() {
    if (!hasActivePersona()) {
        toastr.warning(ui().noActive, ui().title);
        return;
    }
    const text = String(power_user.persona_description ?? '');
    const parsed = core.parsePersona(text);
    const onlyCore = SECTION_KEYS.every(k => k === 'core' || !parsed[k]);
    pushHistory();
    if (onlyCore) {
        state.notes = text;
        state.sections = core.emptySections();
    } else {
        state.sections = parsed;
    }
}

async function weave(keys) {
    await run(async () => {
        const t = ui();
        const { charCard, cadenceCtx } = await resolveCharContext();
        if (!state.notes.trim() && !state.premise.trim() && !hasSections() && !charCard) throw new Error(t.needNotes);
        const size = sizeNow();
        const withNames = wantsNamesWithWeave(keys);
        const allWorldNames = withNames && nameSource() !== 'new' ? await worldNamesFor(targetChar()) : '';
        const nameScript = withNames ? nameScriptFor(charCard, allWorldNames) : '';
        const worldNames = core.worldNamesInScript(allWorldNames, nameScript);
        const lang = concreteLang();
        const name = currentPersonaName();
        const callName = state.callName.trim() || rememberedCallName(name, state.sections);
        const crossScript = core.isCrossScriptPersonaName(name, lang);
        const p = prompts.buildWeavePrompt({
            keys,
            lang,
            size,
            name,
            callName,
            notes: state.notes,
            sections: state.sections,
            charCard,
            cadenceCtx,
            ...identity(),
            withNames,
            worldNames,
            nameSource: nameSource(),
            nameScript,
        });
        let task = keys.length === 1 ? fmt(t.task_regen, { layer: t['sec_' + keys[0]] }) : t.task_weaveAll;
        if (withNames) task += ` + ${fmt(t.task_names, { n: core.NAMES_PER_BATCH, kind: t['nameSource_' + nameSource()] })}`;
        const parsed = await askBlocks(p, withNames ? [...keys, 'names'] : keys,
            keys.length === 1 ? settings().otherTokens : settings().weaveTokens, task, crossScript);
        const chosen = callName || parsed.callName || core.readThaiCallName(parsed.core);
        const normalize = crossScript ? generatedProse(name, lang, chosen) : tidy;
        const patch = layerPatch(state.sections, parsed, keys, size, { notifyEmpty: true, normalize });
        applyLayerPatch(patch);
        if (crossScript && !callName && parsed.callName && Object.keys(patch).length) {
            state.autoCallName = { name, value: parsed.callName };
        }
        if (withNames && parsed.names) {
            const all = core.parseNameLines(tidy(parsed.names));
            const names = core.keepNamesInScript(all, nameScript);
            if (names.length) state.names = names;
            // The layers are kept either way; only the off-script names are dropped.
            else if (all.length) toastr.warning(t.errNameScript, t.title);
        }
    });
}

function ideaMix() {
    return core.IDEA_MIXES.includes(settings().ideaMix) ? settings().ideaMix : 'mix';
}

/** A batch of ideas. With `more`, adds to the list and asks the model not to repeat what is there. */
function nameSource() {
    return core.NAME_SOURCES.includes(settings().nameSource) ? settings().nameSource : 'mix';
}

/** Titles and first keys of the bot's own lorebook, so names can come from its world. */
async function worldNamesFor(c) {
    try {
        const book = c?.data?.extensions?.world;
        if (book && (!Array.isArray(world_names) || world_names.includes(book))) {
            const data = await loadWorldInfo(book);
            const list = core.worldNameList(data?.entries);
            if (list) return list;
        }
        // Not linked (lorebook never imported): use the book embedded in the card.
        return core.worldNameList(c?.data?.character_book?.entries);
    } catch {
        return '';
    }
}

/** The script the bot's world writes names in, from its name, lorebook titles or card. */
function nameScriptFor(charCard, worldNames) {
    return core.namingScript({ charName: charCard?.name, worldNames, cardText: charCard?.text });
}

function wantsNamesWithWeave(keys) {
    return state.target === 'new' && settings().namesWithWeave && keys.length === SECTION_KEYS.length;
}

/** Name suggestions only, in one request. With `more`, adds to the list without repeats. */
async function suggestNames(more = false) {
    await run(async () => {
        const t = ui();
        const c = targetChar();
        const { charCard, cadenceCtx } = await resolveCharContext();
        const allWorldNames = nameSource() === 'new' ? '' : await worldNamesFor(c);
        const nameScript = nameScriptFor(charCard, allWorldNames);
        const worldNames = core.worldNamesInScript(allWorldNames, nameScript);
        const p = prompts.buildNamesPrompt({
            lang: concreteLang(),
            notes: state.notes,
            sections: state.sections,
            charCard,
            cadenceCtx,
            ...identity(),
            worldNames,
            source: nameSource(),
            avoid: more ? state.names.map(n => n.name) : [],
            nameScript,
        });
        const raw = await callModel(p, settings().otherTokens, fmt(t.task_names, { n: core.NAMES_PER_BATCH, kind: t['nameSource_' + nameSource()] }));
        const block = core.parseTagged(raw, ['names']).names ?? raw;
        const all = core.parseNameLines(tidy(block));
        if (!all.length) throw new Error(t.errFormat);
        const batch = core.keepNamesInScript(all, nameScript);
        if (!batch.length) throw new Error(t.errNameScript);
        state.names = more ? core.mergeNames(state.names, batch) : batch;
    });
}

function pickName(i) {
    const n = state.names[i];
    if (!n) return;
    state.name = n.name;
    state.nameInfo = { name: n.name, meaning: n.meaning ?? '', gimmick: n.hook ?? n.note ?? '' };
}

/** Meaning and gimmick for a name the author typed (or the active persona's name). */
async function explainName() {
    await run(async () => {
        const t = ui();
        const name = currentPersonaName();
        if (!name) throw new Error(t.needName);
        const { charCard, cadenceCtx } = await resolveCharContext();
        const p = prompts.buildNameMeaningPrompt({
            lang: concreteLang(), name, notes: state.notes, sections: state.sections, charCard, cadenceCtx,
            ...identity(),
        });
        const raw = await callModel(p, settings().otherTokens, fmt(t.task_nameMeaning, { name }));
        const block = core.parseTagged(raw, ['meaning']).meaning ?? raw;
        const found = core.parseNameLines(tidy(block))[0];
        if (!found || (!found.meaning && !found.hook)) throw new Error(t.errFormat);
        state.nameInfo = { name, meaning: found.meaning, gimmick: found.hook, pending: true };
    });
}

/** Patch the 1-3 layers that should carry the name's meaning, without re-weaving. */
async function applyNameGimmick() {
    await run(async () => {
        const t = ui();
        const ni = activeNameInfo();
        if (!ni) throw new Error(t.nameNoMeaning);
        if (!hasSections()) throw new Error(t.nameNeedWeave);
        const size = sizeNow();
        const { charCard, cadenceCtx } = await resolveCharContext();
        const p = prompts.buildNameGimmickPrompt({
            lang: concreteLang(), size, name: currentPersonaName(), sections: state.sections,
            charCard, cadenceCtx, notes: state.notes, ...identity(), nameInfo: ni,
        });
        const keys = ['core', 'look', 'tension', 'voice', 'samples'];
        const parsed = await askBlocks(p, keys, settings().otherTokens, fmt(t.task_nameGimmick, { name: ni.name }));
        const patch = layerPatch(state.sections, parsed, keys, size, { notifyEmpty: true });
        const changed = core.changedKeys(state.sections, core.applyPatch(state.sections, patch));
        if (!changed.length) return;
        applyLayerPatch(patch);
        state.nameInfo = { ...ni, pending: false };
        toastr.success(fmt(t.nameApplied, { layers: changed.map(k => t['sec_' + k]).join(', ') || '-' }), t.title);
    });
}

async function suggestIdeas(more = false) {
    await run(async () => {
        const t = ui();
        const { charCard: card, cadenceCtx } = await resolveCharContext();
        if (!card) throw new Error(t.ideasNeedChar);
        const avoid = more ? state.ideas.map(i => i.title) : [];
        const p = prompts.buildIdeasPrompt({ lang: concreteLang(), notes: state.notes, charCard: card, cadenceCtx, mix: ideaMix(), avoid, ...identity() });
        const task = fmt(more ? t.task_ideasMore : t.task_ideas, { name: card.name, n: p.count, kind: t['ideaMix_' + ideaMix()] });
        const raw = await callModel(p, settings().weaveTokens, task);
        const batch = core.parseIdeas(raw).map(i => ({ kind: i.kind, title: tidy(i.title), text: tidy(i.text), used: false }));
        if (!batch.length) throw new Error(t.errFormat);
        state.ideas = more ? core.mergeIdeas(state.ideas, batch) : batch;
    });
}

/**
 * Make an idea the premise (or add it to the premise). The premise is sent to every prompt
 * as the foundation, ahead of notes and older layers. The list stays, so ideas can be combined.
 */
function useIdea(i) {
    const idea = state.ideas[i];
    if (!idea || idea.used) return;
    const block = `${idea.title}\n${idea.text}`;
    state.premise = state.premise.trim() ? `${state.premise.trim()}\n\n${block}` : block;
    idea.used = true;
}

async function condense() {
    await run(async () => {
        const t = ui();
        if (!hasSections()) throw new Error(t.nothingToSave);
        const size = sizeNow();
        const n = await countTokens(finalText());
        if (n <= budgetNow()) {
            toastr.info(t.condenseNothing, t.title);
            return;
        }
        const { charCard, cadenceCtx } = await resolveCharContext();
        const p = prompts.buildCondensePrompt({
            lang: concreteLang(), size, name: personaName(), sections: state.sections,
            charCard, cadenceCtx, notes: state.notes, ...identity(),
        });
        const task = fmt(t.task_condense, { size: t['sizeShort_' + size] });
        const parsed = await askBlocks(p, p.keys, settings().weaveTokens, task);
        applyLayerPatch(layerPatch(state.sections, parsed, p.keys, size, { notifyEmpty: true }));
    });
}

function loreKeywordLanguage(lang, choice) {
    const s = settings();
    const current = characters?.[this_chid];
    const sample = current && current === targetChar() ? chat : [];
    return lorePlan.resolveKeywordLanguage(choice ?? s.keywordLanguage, s.customKeywordLanguage, lang, sample);
}

async function generateLore() {
    if (!state.loreOn) return;
    await run(async () => {
        const t = ui();
        if (!state.notes.trim() && !state.premise.trim() && !hasSections()) throw new Error(t.needNotes);
        const lang = concreteLang();
        const keywordLanguage = loreKeywordLanguage(lang);
        if (!keywordLanguage) throw new Error(t.loreKeywordCustomRequired);
        const { charCard, cadenceCtx } = await resolveCharContext();
        const name = personaName();
        const callName = state.callName.trim() || rememberedCallName(name, state.sections);
        const crossScript = core.isCrossScriptPersonaName(name, lang);
        const p = prompts.buildLorePrompt({
            lang, keywordLanguage,
            size: sizeNow(),
            name,
            callName,
            notes: state.notes,
            sections: state.sections,
            charCard,
            cadenceCtx,
            ...identity(),
        });
        let truncated = false;
        const raw = await callModel(p, settings().otherTokens, t.task_lore, {
            retryThinking: false,
            onTruncated: () => { truncated = true; },
        });
        if (truncated) throw new Error(t.evidenceErrorTruncated);
        const namedReply = crossScript ? core.splitThaiCallNameReply(raw) : { text: raw };
        const reply = lorePlan.parseLoreExpansion(namedReply.text);
        if (reply.kind === 'none') {
            toastr.info(t.loreNoProposal, t.title);
            return;
        }
        if (reply.kind === 'too-many-keys') throw new Error(t.loreTooManyKeys);
        if (reply.kind === 'invalid') throw new Error(t.errFormat);

        const normalize = generatedProse(name, lang, callName || namedReply.callName);
        state.loreProposals = reply.entries.map(entry => ({
            ...entry, title: normalize(entry.title), content: normalize(entry.content),
        }));
        if (crossScript && !callName && namedReply.callName) state.autoCallName = { name, value: namedReply.callName };
    });
}

function loreDestination(sharedChoice, names = world_names) {
    const active = state.target === 'active';
    const branch = active ? null : state.branch;
    const name = personaName();
    const base = core.loreBookName(name, branch ? branch.title || ui().growDefaultTitle : '');
    const descriptors = power_user.persona_descriptions ?? {};
    const linkedBook = active ? descriptors[user_avatar]?.lorebook || power_user.persona_description_lorebook || '' : '';
    const seedBook = branch?.lorebook ?? '';
    const sharedBooks = [
        ...Object.entries(descriptors).filter(([avatar]) => !active || avatar !== user_avatar).map(([, d]) => d?.lorebook),
        ...(characters ?? []).map(c => c?.data?.extensions?.world),
        ...(world_info?.globalSelect ?? []),
        ...(world_info?.charLore ?? []).flatMap(lore => lore.extraBooks ?? []),
        getContext()?.chatMetadata?.world_info,
    ].filter(book => typeof book === 'string' && book);
    const chosen = lorePlan.chooseLoreDestination({
        base, linkedBook, seedBook, names: Array.isArray(names) ? names : [], sharedBooks, sharedChoice,
    });
    return { ...chosen, base, linkedBook, seedBook, target: state.target, avatar: user_avatar };
}

async function readHostJSON(path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings().timeoutSec * 1000);
    try {
        const response = await fetch(path, {
            method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body),
            cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw new Error('Host read failed');
        return await response.json();
    } finally { clearTimeout(timer); }
}

async function readLoreNames() {
    const data = await readHostJSON('/api/settings/get', {});
    if (!Array.isArray(data?.world_names)) throw new Error('Missing World Info names');
    return data.world_names;
}

function loreNameExists(names, name) {
    const id = name.normalize('NFC').toLowerCase();
    return names.some(candidate => candidate.normalize('NFC').toLowerCase() === id);
}

/** Use the host's read route without its optimistic cache or automatic migrations. */
async function readPersistedLore(book) {
    const data = await readHostJSON('/api/worldinfo/get', { name: book });
    const names = await readLoreNames();
    const normalizedBook = book.normalize('NFC');
    if (!names.some(name => name.normalize('NFC') === normalizedBook)) return { data: null, names };
    if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) {
        throw new Error('Invalid World Info data');
    }
    return { data, names };
}

async function readLoreSnapshot(destination) {
    const t = ui();
    let data, names;
    try {
        if (destination.source) ({ data, names } = await readPersistedLore(destination.source));
        else {
            data = { entries: {} };
            names = await readLoreNames();
        }
    } catch {
        throw new Error(fmt(t.loreSourceUnavailable, { book: destination.source || destination.book }));
    }
    if (!data) throw new Error(fmt(t.loreSourceUnavailable, { book: destination.source }));
    if (destination.book !== destination.source && loreNameExists(names, destination.book)) {
        throw new Error(fmt(t.loreDestinationTaken, { book: destination.book }));
    }
    return { ...destination, data: structuredClone(data), names };
}

function loreReviewAnchor(destination) {
    const { avatar, target, base, linkedBook, seedBook, mode } = destination;
    return JSON.stringify([avatar, target, base, linkedBook, seedBook, mode]);
}

function currentLoreReview() {
    const review = state.loreReview;
    if (!review || review.anchor !== loreReviewAnchor(loreDestination())) return null;
    return review;
}

async function openLoreReview(sharedChoice = '') {
    if (state.busy || !state.loreOn || !state.lore.length) return;
    const pending = state.pendingLoreWrite;
    if (pending?.inFlight) {
        state.lastError = fmt(ui().loreWriteUncertain, { book: pending.destination.book });
        render();
        return;
    }
    const base = loreDestination();
    const review = {
        anchor: loreReviewAnchor(base), destination: loreDestination(sharedChoice), copyBook: base.book,
        sharedChoice, resolutions: [], signature: '', status: 'loading',
    };
    state.loreReview = review;
    state.loreDataChanges = null;
    render();
    try {
        const names = await readLoreNames();
        if (currentLoreReview() !== review) return;
        review.destination = loreDestination(sharedChoice, names);
        review.copyBook = loreDestination(undefined, names).book;
        review.snapshot = await readLoreSnapshot(review.destination);
        if (currentLoreReview() !== review) return;
        // Discard the old staged payload only after a fresh server snapshot is available.
        if (pending && state.pendingLoreWrite === pending && !pending.inFlight) {
            if (pending.destination.book !== review.destination.book) {
                review.earlierBook = pending.destination.book;
            }
            state.pendingLoreWrite = null;
            state.lastError = '';
        }
        review.status = 'ready';
    } catch (error) {
        review.status = 'failed';
        review.error = error.message;
    }
    if (state.loreReview === review) render();
}

function loreReviewSignature(review) {
    return JSON.stringify([state.lore, review.resolutions]);
}

function reviewLorePlan(review) {
    if (review?.status !== 'ready') return null;
    const plan = lorePlan.planLoreMerge(review.snapshot, state.lore, review.resolutions);
    for (const row of plan.operations) {
        const resolution = review.resolutions[row.index];
        if (resolution?.action === 'update' && !resolution.fields.length
            && !resolution.removePrimary?.length && !resolution.removeSecondary?.length && row.action === 'skip') {
            Object.assign(row, { action: 'conflict', reason: 'choose-fields' });
        }
    }
    const confirmed = review.signature === loreReviewSignature(review);
    const counts = { create: 0, update: 0, skip: 0, conflict: 0 };
    for (const row of plan.operations) counts[row.action]++;
    const needsChoice = review.destination.requiresChoice && plan.operations.some(row => row.action !== 'skip');
    return { ...plan, counts, confirmed, needsChoice };
}

function confirmLoreReview() {
    const review = currentLoreReview();
    const plan = reviewLorePlan(review);
    if (state.busy || !state.loreOn || !plan || plan.counts.conflict || plan.needsChoice) return;
    review.signature = loreReviewSignature(review);
    render();
}

function clearLoreResolutions() {
    if (!state.loreReview) return;
    state.loreReview.resolutions = [];
    state.loreReview.signature = '';
}

function changeLoreResolution(field, el) {
    const review = currentLoreReview();
    if (state.busy || !state.loreOn || review?.status !== 'ready') return;
    const [, i, kind, value] = field.split(':');
    const index = Number(i);
    if (!state.lore[index]) return;
    const rows = review.snapshot.data.entries;
    const book = review.snapshot.source || review.snapshot.book;
    if (kind === 'action') {
        const action = el.value;
        if (action === 'auto') delete review.resolutions[index];
        else if (action === 'create' || action === 'skip') review.resolutions[index] = { action };
        else if (action.startsWith('uid:') && Object.hasOwn(rows, action.slice(4))) {
            review.resolutions[index] = { action: 'update', uid: action.slice(4), book, fields: [] };
        }
    } else {
        const resolution = review.resolutions[index];
        if (resolution?.action !== 'update') return;
        if (kind === 'field' && ['title', 'content', 'primary', 'secondary', 'logic'].includes(value)) {
            const fields = new Set(resolution.fields);
            if (el.checked) fields.add(value);
            else fields.delete(value);
            resolution.fields = [...fields];
        } else if (kind === 'disable' && ['keep', 'enable', 'disable'].includes(el.value)) {
            resolution.fields = resolution.fields.filter(name => name !== 'disabled');
            delete resolution.disabled;
            if (el.value !== 'keep') {
                resolution.fields.push('disabled');
                resolution.disabled = el.value === 'disable';
            }
        } else if (kind === 'removePrimary' || kind === 'removeSecondary') {
            const existing = rows[resolution.uid];
            const key = (kind === 'removePrimary' ? existing.key : existing.keysecondary)?.[Number(value)];
            if (typeof key !== 'string' || !key.trim() || lorePlan.isRegexKey(key.trim())) return;
            const removals = new Set(resolution[kind]);
            if (el.checked) removals.add(key);
            else removals.delete(key);
            resolution[kind] = [...removals];
        }
    }
    review.signature = '';
    render(field);
}

function confirmedLoreReview() {
    const review = currentLoreReview();
    const plan = reviewLorePlan(review);
    if (!plan || plan.counts.conflict || plan.needsChoice || !plan.confirmed) {
        throw new Error(ui().loreReviewMustConfirm);
    }
    return { review, plan };
}

function loreChecks(source) {
    const review = currentLoreReview();
    const snapshot = state.loreBookCheck;
    const reviewedRows = review?.snapshot?.source === source ? review?.snapshot?.data?.entries : null;
    const reviewedEntries = reviewedRows ? Object.values(reviewedRows).filter(Boolean).map(entry => ({
        title: String(entry.comment ?? ''),
        primary: lorePlan.normalizeKeys(entry.key),
        secondary: lorePlan.normalizeKeys(entry.keysecondary),
    })) : null;
    const name = personaName();
    const names = [name, name1, currentCharName()];
    if (core.isCrossScriptPersonaName(name, concreteLang())) names.push(state.callName, rememberedCallName(name, state.sections));
    return lorePlan.checkLoreKeys([...state.lore, ...state.loreProposals], {
        names,
        texts: [state.notes, state.premise, ...Object.values(state.sections)],
        bookEntries: reviewedEntries ?? (snapshot && snapshot.source === source ? snapshot.entries : []),
    });
}

async function checkLorebookKeys() {
    const destination = loreDestination();
    const { source } = destination;
    if (state.busy || !state.loreOn || !source) return;
    const snapshot = { source, status: 'loading', entries: [] };
    state.loreBookCheck = snapshot;
    render();
    try {
        const { data } = await readLoreSnapshot(destination);
        snapshot.entries = Object.values(data.entries).filter(Boolean).map(entry => ({
            title: String(entry.comment ?? ''),
            primary: lorePlan.normalizeKeys(entry.key),
            secondary: lorePlan.normalizeKeys(entry.keysecondary),
        }));
        snapshot.status = 'ready';
    } catch {
        snapshot.status = 'failed';
    }
    if (state.loreBookCheck === snapshot) render();
}

/** Keep the focused input in place while updating warnings and Add buttons. */
function refreshLoreChecks() {
    if (!state.loreOn) return;
    const review = currentLoreReview();
    const plan = reviewLorePlan(review);
    const t = ui();
    if (state.loreReview && !review) {
        const summary = document.querySelector('#pw_overlay [data-lore-plan-summary]');
        if (summary) summary.textContent = t.loreReviewStale;
    }
    if (plan) {
        for (const node of document.querySelectorAll('#pw_overlay [data-lore-status-label]')) {
            const row = plan.operations[Number(node.dataset.loreStatusLabel)];
            if (row) node.textContent = lorePlanLabel(row, t);
        }
        for (const node of document.querySelectorAll('#pw_overlay [data-lore-plan-status]')) {
            const row = plan.operations[Number(node.dataset.lorePlanStatus)];
            if (row) node.innerHTML = lorePlanStatusMarkup(row, { t, esc, fmt });
        }
        const summary = document.querySelector('#pw_overlay [data-lore-plan-summary]');
        if (summary) summary.innerHTML = loreReviewSummaryMarkup(plan, { t, esc, fmt, dis: state.busy ? 'disabled' : '' });
    }
    const nodes = document.querySelectorAll('#pw_overlay [data-lore-check]');
    if (!nodes.length) return;
    const checks = loreChecks(loreDestination().source);
    const limit = document.querySelector('#pw_overlay [data-lore-thai-limit]');
    if (limit) limit.hidden = !checks.limitedThaiCheck;
    for (const node of nodes) {
        const [group, index] = node.dataset.loreCheck.split(':');
        const proposal = group === 'loreProposal';
        const offset = proposal ? state.lore.length : 0;
        const check = checks.entries[offset + Number(index)];
        if (!check) continue;
        node.innerHTML = loreCheckMarkup(check, { t, esc, fmt });
        if (proposal) {
            const button = node.closest('.pw-lore-entry')?.querySelector('[data-act^="loreAdd:"]');
            if (button) {
                const entry = state.loreProposals[Number(index)];
                button.disabled = state.busy || Boolean(check.errors.length) || !entry.title.trim() || !entry.content.trim();
                button.textContent = loreAddLabel(check, t);
            }
        }
    }
}

function addLoreProposal(index) {
    const proposal = state.loreProposals[index];
    if (state.busy || !state.loreOn || !proposal || !proposal.title.trim() || !proposal.content.trim()
        || lorePlan.loreKeyErrors(proposal).length) return;
    pushHistory();
    const [entry] = state.loreProposals.splice(index, 1);
    state.lore.push(entry);
    if (state.loreReview) state.loreReview.signature = '';
    render();
}

async function mine() {
    await run(async () => {
        const t = ui();
        const stats = core.styleStats(chat, { maxMessages: state.msgCount });
        if (!stats || stats.count < 3) throw new Error(t.mineNoChat);
        const transcript = core.buildTranscript(chat, {
            maxMessages: state.msgCount,
            onlyUser: true,
            userName: name1,
        });
        const size = sizeNow();
        const { charCard, cadenceCtx } = await resolveCharContext({ includeGreeting: false });
        const p = prompts.buildMinePrompt({
            lang: concreteLang(),
            size,
            name: personaName(),
            transcript,
            stats,
            sections: state.sections,
            charCard, cadenceCtx, ...identity(),
        });
        const keys = ['voice', 'samples', 'rules'];
        const parsed = await askBlocks(p, keys, settings().otherTokens, fmt(t.task_mine, { n: stats.count }));
        const patch = layerPatch(state.sections, parsed, keys, size, { notifyEmpty: true });
        if (!Object.keys(patch).length) return;
        applyLayerPatch(patch);
        state.mode = 'weave';
        toastr.success(fmt(t.mineDone, { n: stats.count }), t.title);
    });
}

// A chat switch invalidates a proposal even when the user returns to the same chat.
let reviewContextVersion = 0;

function captureReviewContext(kind) {
    const active = hasActivePersona();
    const card = targetChar();
    const grow = kind === 'grow';
    const focus = grow ? state.growFocus.trim() : '';
    const size = grow ? growSize() : sizeNow();
    const draft = { ...state.sections };
    const seed = grow ? growSeed() : {
        sections: hasSections(draft) || state.target !== 'active' || !active
            ? draft : core.parsePersona(power_user.persona_description),
        name: personaName(),
    };
    const evidence = core.buildEvidenceWindow(chat, { msgCount: state.msgCount });
    const author = identity();
    const lang = concreteLang();
    const explicitCallName = grow && seed.name === currentPersonaName() ? state.callName : '';
    const callName = grow ? explicitCallName.trim() || rememberedCallName(seed.name, seed.sections) : '';
    const signature = JSON.stringify([
        reviewContextVersion, user_avatar, name1,
        active ? power_user.persona_description : null,
        state.target, state.branch, draft, seed, grow ? growFrom() : null,
        focus, state.msgCount, evidence.byId, evidence.sources,
        charSel(), card?.avatar, card?.name, card?.description, card?.personality, card?.scenario,
        card?.data?.extensions?.world, state.breakRole, state.useCadence, author, state.notes,
        sizeNow(), size, lang, callName, settings().thaiSpacing,
    ]);
    return { seed, evidence, focus, size, author, lang, explicitCallName, callName, signature };
}

function requireCurrentReview(kind, signature) {
    if (captureReviewContext(kind).signature === signature) return;
    state[kind] = null;
    throw new Error(ui().evidenceStale);
}

async function requestEvidenceReview(kind) {
    await run(async () => {
        const t = ui();
        const grow = kind === 'grow';
        const { seed, evidence, focus, size, author, lang, explicitCallName, callName, signature } = captureReviewContext(kind);
        if (!hasSections(seed.sections)) throw new Error(t.evolveNeedPersona);
        if (!evidence.text && !focus) throw new Error(grow ? t.growNeedStory : t.mineNoChat);

        const { charCard, cadenceCtx } = await resolveCharContext({ includeGreeting: false });
        requireCurrentReview(kind, signature);
        const buildPrompt = grow ? prompts.buildGrowPrompt : prompts.buildEvolvePrompt;
        const p = buildPrompt({
            ...author, lang, size, name: seed.name, callName, sections: seed.sections,
            transcript: evidence.text, focus, charCard, cadenceCtx, notes: state.notes,
        });
        const task = grow ? fmt(t.task_grow, { name: seed.name, size: t['sizeShort_' + size] }) : t.task_evolve;
        let truncated = false;
        const raw = await callModel(p, grow ? settings().weaveTokens : settings().otherTokens, task, {
            beforeSend: () => {
                requireCurrentReview(kind, signature);
                truncated = false;
            },
            onTruncated: () => { truncated = true; },
            beforeRecord: () => requireCurrentReview(kind, signature),
        });
        requireCurrentReview(kind, signature);
        const crossScript = grow && core.isCrossScriptPersonaName(seed.name, lang);
        const namedReply = crossScript ? core.splitThaiCallNameReply(raw) : { text: raw };
        const result = core.validateEvidenceReply(namedReply.text, { byId: evidence.byId, hasFocus: Boolean(focus), truncated });
        if (result.status === 'error') {
            state[kind] = null;
            const reason = {
                truncated: t.evidenceErrorTruncated,
                'invalid-tags': t.evidenceErrorTags,
                'duplicate-block': t.evidenceErrorDuplicate,
                'missing-summary': t.evidenceErrorSummary,
                'malformed-evidence': t.evidenceErrorRow,
                'unknown-ref': t.evidenceErrorRef,
            }[result.error] ?? t.errFormat;
            const detail = result.line ? fmt(t.evidenceErrorLine, { n: result.line }) : '';
            state.lastError = `${reason}${detail}`;
            return;
        }

        const chosen = callName || namedReply.callName || core.readThaiCallName(result.sections.core?.text);
        const normalize = crossScript ? generatedProse(seed.name, lang, chosen) : tidy;
        state[kind] = {
            seed, size, signature, evidence, focus, claims: result.claims,
            explicitCallName, autoCallName: crossScript && !explicitCallName.trim() ? chosen : '',
            proposals: core.planEvidenceReview(result, seed.sections, size, normalize),
            selected: {},
            title: grow ? core.cleanStageTitle(tidy(result.title)) : '',
            summary: tidy(result.summary),
        };
    });
}

function currentEvidenceReview(kind) {
    const review = state[kind];
    if (!review || state.busy) return null;
    try {
        requireCurrentReview(kind, review.signature);
        return review;
    } catch (err) {
        state.lastError = err.message;
        return null;
    }
}

function chooseEvidence(kind, action) {
    const review = currentEvidenceReview(kind);
    if (review) review.selected = core.selectEvidenceChanges(review.proposals, review.selected, action);
}

function applyEvolve() {
    const review = currentEvidenceReview('evolve');
    if (!review) return;
    const accepted = core.selectedEvidencePatch(review.proposals, review.selected);
    if (!Object.keys(accepted).length) return;

    pushHistory();
    state.sections = core.applyPatch(review.seed.sections, accepted);
    state.evolve = null;
    state.mode = 'weave';
}

function growFrom() {
    if (state.growFrom === 'draft' || (state.growFrom === null && !hasActivePersona())) return 'draft';
    return hasActivePersona() ? 'active' : 'draft';
}

function growSize() {
    return state.growSize ? core.sizeKey(state.growSize) : core.nextSize(sizeNow());
}

/** The persona that grows: the active one as saved, or the sheet in the editor. */
function growSeed() {
    if (growFrom() === 'active') {
        return {
            sections: core.parsePersona(power_user.persona_description),
            name: String(name1 ?? '').trim(),
            avatar: user_avatar,
            lorebook: power_user.persona_descriptions?.[user_avatar]?.lorebook ?? '',
        };
    }
    const fromActive = state.target === 'active' && hasActivePersona();
    return {
        sections: { ...state.sections },
        name: personaName(),
        avatar: fromActive ? user_avatar : state.branch?.fromAvatar ?? '',
        lorebook: fromActive ? power_user.persona_descriptions?.[user_avatar]?.lorebook ?? '' : state.branch?.lorebook ?? '',
    };
}

/** Open the seed plus the selected layers in a new draft. */
function openGrown() {
    const g = currentEvidenceReview('grow');
    if (!g) return;
    const accepted = core.selectedEvidencePatch(g.proposals, g.selected);
    if (!Object.keys(accepted).length) return;

    pushHistory({ target: state.target, name: state.name, callName: state.callName, branch: state.branch, size: sizeNow() });
    state.sections = core.applyPatch(g.seed.sections, accepted);
    state.target = 'new';
    state.name = g.seed.name;
    state.callName = g.explicitCallName;
    state.autoCallName = g.autoCallName ? { name: g.seed.name, value: g.autoCallName } : null;
    state.branch = { title: g.title, fromName: g.seed.name, fromAvatar: g.seed.avatar ?? '', lorebook: g.seed.lorebook ?? '' };
    state.lore = [];
    state.loreProposals = [];
    state.loreReview = null;
    if (!state.pendingLoreWrite?.inFlight) state.pendingLoreWrite = null;
    setDraftSize(g.size);
    state.grow = null;
    state.mode = 'weave';
    state.collapsed.weave = false;
    const t = ui();
    toastr.success(fmt(t.growOpened, { name: g.seed.name, size: t['sizeShort_' + g.size] }), t.title);
}

function setDraftSize(size) {
    if (sizeNow() === size) return;
    settings().size = size;
    saveSettingsDebounced();
    syncSettingsApi();
}

function undo() {
    const last = state.history.pop();
    if (!last) return;
    state.sections = last.sections;
    state.lore = last.lore;
    state.loreProposals = last.loreProposals;
    state.autoCallName = last.autoCallName;
    clearLoreResolutions();
    if (last.draft) {
        const { size, ...draft } = last.draft;
        Object.assign(state, draft);
        setDraftSize(size);
    }
}

/** Apply an approved plan to a copy. The host allocates UIDs for new rows. */
function stageLoreMerge(snapshot, plan) {
    if (plan.book !== snapshot.book || plan.source !== snapshot.source
        || plan.operations.some(row => row.action === 'conflict')
        || (snapshot.requiresChoice && plan.operations.some(row => row.action !== 'skip'))) {
        throw new Error(ui().loreMergeReviewNeeded);
    }
    const data = structuredClone(snapshot.data);
    for (const row of plan.operations) {
        if (row.action === 'skip') continue;
        if (row.action === 'create') {
            const entry = createWorldInfoEntry(snapshot.book, data);
            if (!entry) throw new Error('Could not create a lorebook entry.');
            Object.assign(entry, structuredClone(row.fields));
        } else if (row.action === 'update' && Object.hasOwn(data.entries, row.uid)) {
            Object.assign(data.entries[row.uid], structuredClone(row.patch));
        } else {
            throw new Error(ui().loreMergeReviewNeeded);
        }
    }
    return data;
}

function saveContextKey() {
    const { avatar, target, base, linkedBook, seedBook } = loreDestination();
    const review = state.loreReview;
    return JSON.stringify([
        avatar, target, base, linkedBook, seedBook, state.branch, state.selectAfter,
        state.sections, state.loreOn, state.lore, review?.sharedChoice, review?.resolutions, review?.signature,
        target === 'active' ? power_user.persona_description : null, concreteLang(), settings().thaiSpacing,
    ]);
}

function requireSaveContext(key) {
    if (saveContextKey() !== key) throw new Error(ui().loreDestinationChanged);
}

function requireLoreDestination(destination, names, sharedChoice) {
    if (!lorePlan.sameLoreData(loreDestination(sharedChoice, names), destination)) {
        throw new Error(ui().loreDestinationChanged);
    }
}

function reportLoreChanges(book, before, after) {
    state.loreDataChanges = { book, changes: lorePlan.loreSnapshotDiff(before, after) };
    throw new Error(fmt(ui().loreDataChanged, { book }));
}

async function withSaveDeadline(promise, message) {
    let timer;
    try {
        return await Promise.race([promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(message)), settings().timeoutSec * 1000);
        })]);
    } finally { clearTimeout(timer); }
}

async function finishLoreWrite(attempt, key) {
    const { book } = attempt.destination;
    attempt.verified = true;
    try {
        await withSaveDeadline(updateWorldInfoList(), ui().loreListStage);
        if (!Array.isArray(world_names) || !loreNameExists(world_names, book)) throw new Error(ui().loreListStage);
        requireSaveContext(key);
    } catch {
        throw new Error(fmt(ui().loreSavePartial, { book, stage: ui().loreLinkStage }));
    }
    return { book, written: attempt.written };
}

async function persistLoreAttempt(attempt, key) {
    const { book } = attempt.destination;
    const message = fmt(ui().loreWriteUncertain, { book });
    requireSaveContext(key);

    // A timed-out host promise can still complete. Keep one staged payload and
    // always read the persisted book before allowing another write.
    attempt.inFlight = true;
    const write = Promise.resolve().then(() => saveWorldInfo(book, attempt.data, true)).finally(() => {
        attempt.inFlight = false;
        worldInfoHost.worldInfoCache?.delete(book);
    });
    let observed;
    try {
        const result = await withSaveDeadline(write, message);
        if (result === false || result?.ok === false) throw new Error(message);
        ({ data: observed } = await readPersistedLore(book));
    } catch {
        throw new Error(message);
    }
    if (!lorePlan.sameLoreData(attempt.data, observed)) {
        if (observed) state.loreDataChanges = { book, changes: lorePlan.loreSnapshotDiff(attempt.data, observed) };
        throw new Error(message);
    }
    return finishLoreWrite(attempt, key);
}

async function resumeLoreWrite(attempt, key) {
    const { destination } = attempt;
    if (attempt.key !== key) throw new Error(fmt(ui().loreEarlierSave, { book: destination.book }));
    let observed;
    try {
        ({ data: observed } = await readPersistedLore(destination.book));
    } catch {
        throw new Error(fmt(ui().loreWriteUncertain, { book: destination.book }));
    }
    requireSaveContext(key);
    if (lorePlan.sameLoreData(attempt.data, observed)) return finishLoreWrite(attempt, key);
    const original = destination.book === destination.source ? attempt.snapshot.data : null;
    if (attempt.verified || !lorePlan.sameLoreData(original, observed)) {
        reportLoreChanges(destination.book, attempt.verified ? attempt.data : original, observed);
    }
    if (attempt.inFlight) throw new Error(fmt(ui().loreWriteUncertain, { book: destination.book }));
    const fresh = await readLoreSnapshot(destination);
    requireSaveContext(key);
    requireLoreDestination(destination, fresh.names, attempt.sharedChoice);
    if (!lorePlan.sameLoreData(attempt.snapshot.data, fresh.data)) {
        reportLoreChanges(destination.source || destination.book, attempt.snapshot.data, fresh.data);
    }
    return persistLoreAttempt(attempt, key);
}

async function saveLoreDraft(key) {
    if (state.pendingLoreWrite) return resumeLoreWrite(state.pendingLoreWrite, key);
    if (!state.lore.length || state.lastLoreSaveKey === key) return null;

    let plan, reviewed, sharedChoice, destination;
    if (state.loreReview) {
        const { review, plan: approved } = confirmedLoreReview();
        if (!approved.counts.create && !approved.counts.update) return null;
        reviewed = review.snapshot;
        sharedChoice = review.sharedChoice;
        destination = review.destination;
        plan = approved;
    } else {
        const issue = state.lore.flatMap(lorePlan.loreKeyErrors)[0];
        if (issue) throw new Error(fmt(ui()[issue.code], { key: issue.key ?? '' }));
        if (state.lore.some(e => e.logic === 'and_any' || e.secondary.length)) {
            throw new Error(ui().loreReviewMustConfirm);
        }
        if (!state.lore.some(e => e.title.trim() && e.content.trim())) return null;
        destination = loreDestination();
    }

    const snapshot = await readLoreSnapshot(destination);
    requireSaveContext(key);
    requireLoreDestination(destination, snapshot.names, sharedChoice);
    if (reviewed && !lorePlan.sameLoreData(reviewed.data, snapshot.data)) {
        reportLoreChanges(destination.source || destination.book, reviewed.data, snapshot.data);
    }
    plan ??= lorePlan.planLoreMerge(snapshot, state.lore.filter(e => e.title.trim() && e.content.trim()));
    const mutations = plan.operations.filter(row => row.action !== 'skip');
    if (!mutations.length) return null;
    if (destination.requiresChoice) {
        throw new Error(fmt(ui().loreSharedChoiceNeeded, { source: destination.source, book: destination.book }));
    }
    if (mutations.some(row => row.action === 'conflict')) throw new Error(ui().loreMergeReviewNeeded);

    const staged = stageLoreMerge(snapshot, plan);
    const attempt = {
        destination, snapshot, sharedChoice, key, data: JSON.parse(JSON.stringify(staged)),
        written: mutations.length, inFlight: false, verified: false,
    };
    state.pendingLoreWrite = attempt;
    return persistLoreAttempt(attempt, key);
}

async function verifyPersonaSave(avatar, text, book) {
    try {
        await withSaveDeadline(saveSettings(), ui().lorePersonaStage);
        const response = await readHostJSON('/api/settings/get', {});
        const saved = typeof response.settings === 'string' ? JSON.parse(response.settings) : response.settings;
        const persona = saved?.power_user?.persona_descriptions?.[avatar];
        if (persona?.description === text && (persona.lorebook ?? '') === book) return;
    } catch { /* Report that the host did not confirm the persona save. */ }
    throw new Error(ui().lorePersonaStage);
}

async function updateActivePersona(text, book) {
    const avatar = user_avatar;
    const descriptors = power_user.persona_descriptions;
    const d = descriptors[avatar] ?? (descriptors[avatar] = { description: '', position: 0, depth: 2, role: 0, lorebook: '', title: '' });
    d.description = text;
    power_user.persona_description = text;
    if (book) {
        d.lorebook = book;
        power_user.persona_description_lorebook = book;
    }
    if (book && state.pendingLoreWrite?.verified) state.pendingLoreWrite.key = saveContextKey();
    setPersonaDescription();
    await verifyPersonaSave(avatar, text, d.lorebook ?? '');
}

function personaCreationKey(name, branch) {
    const normalize = text => String(text ?? '').trim().normalize('NFC').toLowerCase();
    return JSON.stringify([normalize(name), normalize(branch?.title), branch?.fromAvatar ?? '']);
}

/**
 * Create a persona. With `branch`, it grows out of another one: the stage title goes into the
 * persona's title (two personas share the name, the title tells them apart) and the avatar is copied.
 */
async function createNewPersona(name, text, book, branch, key, creation) {
    const ctx = getContext();
    let cmd = `/persona-create name="${slashEscape(name)}" select=false`;
    if (branch?.title) cmd += ` title="${slashEscape(branch.title)}"`;
    if (branch?.fromAvatar && power_user.personas?.[branch.fromAvatar]) {
        cmd += ` avatar="${slashEscape(`User Avatars/${branch.fromAvatar}`)}" avatarPromptResize=false`;
    }
    state.pendingPersonaCreates.set(creation.key, { book: creation.verifiedBook });
    const result = await withSaveDeadline(
        ctx.executeSlashCommandsWithOptions(cmd, { handleParserErrors: true, handleExecutionErrors: true }),
        ui().lorePersonaCreateUncertain,
    );
    requireSaveContext(key);
    const avatarId = String(result?.pipe ?? '').trim();
    const d = power_user.persona_descriptions?.[avatarId];
    if (!avatarId || !d) throw new Error(ui().createFailed);

    d.description = text;
    if (book) d.lorebook = book;
    if (branch?.title) d.title = branch.title;
    await verifyPersonaSave(avatarId, text, d.lorebook ?? '');
    requireSaveContext(key);
    await getUserAvatars(true, avatarId);
    requireSaveContext(key);
    if (state.selectAfter) await setUserAvatar(avatarId);
    return avatarId;
}

async function save() {
    if (state.busy || state.saving) return;
    state.saving = true;
    try {
        await run(async () => {
            const t = ui();
            if (state.target === 'new' && !state.name.trim()) throw new Error(t.needName);
            if (state.target === 'active' && !hasActivePersona()) throw new Error(t.noActive);

            const name = personaName();
            const creationKey = state.target === 'new' ? personaCreationKey(name, state.branch) : null;
            const pending = state.pendingPersonaCreates.get(creationKey);
            if (pending) {
                const { book } = pending;
                throw new Error(book ? fmt(t.loreSavePartial, { book, stage: t.lorePersonaCreateUncertain }) : t.lorePersonaCreateUncertain);
            }
            const activeText = state.target === 'active' ? String(power_user.persona_description ?? '') : '';
            const preserveText = activeText.trim() && (!hasSections()
                || !core.changedKeys(core.parsePersona(activeText), state.sections).length);
            let text = preserveText ? activeText : finalText();
            if (!text.trim()) throw new Error(t.nothingToSave);
            if (!preserveText) {
                text = core.spacePersonaProse(text, {
                    name, charName: currentCharName(), lang: concreteLang(),
                    callName: state.callName.trim() || rememberedCallName(name, state.sections),
                    thaiSpacing: settings().thaiSpacing,
                });
            }

            const key = saveContextKey();
            const saved = state.loreOn ? await saveLoreDraft(key) : null;
            const book = saved?.book ?? '';
            const active = state.target === 'active';
            const avatar = user_avatar;
            try {
                requireSaveContext(key);
            } catch (error) {
                if (saved) throw new Error(fmt(t.loreSavePartial, { book, stage: t.loreLinkStage }));
                throw error;
            }

            try {
                if (active) {
                    await updateActivePersona(text, book);
                    try { await eventSource.emit(event_types.PERSONA_UPDATED, avatar); } catch { /* optional */ }
                    toastr.success(fmt(t.updatedOk, { name }), t.title);
                } else {
                    const branch = state.branch;
                    await createNewPersona(name, text, book || branch?.lorebook || '', branch, key, {
                        key: creationKey, verifiedBook: book,
                    });
                    state.pendingPersonaCreates.delete(creationKey);
                    toastr.success(fmt(branch ? t.growSaved : t.createdOk, { name, title: branch?.title || t.growDefaultTitle }), t.title);
                    state.branch = null;
                }
            } catch (error) {
                const attemptedCreation = state.pendingPersonaCreates.has(creationKey);
                const stage = active ? t.lorePersonaStage : attemptedCreation ? t.lorePersonaCreateUncertain : t.loreLinkStage;
                if (saved) throw new Error(fmt(t.loreSavePartial, { book, stage }));
                throw attemptedCreation ? new Error(stage) : error;
            }
            if (saved) {
                state.pendingLoreWrite = null;
                state.loreBookCheck = null;
                state.loreReview = null;
                state.loreDataChanges = null;
                if (active && user_avatar === avatar) state.lastLoreSaveKey = saveContextKey();
                toastr.success(fmt(t.loreSavedOk, { name: book, n: saved.written }), t.title);
            }
        });
    } finally { state.saving = false; }
}

async function copyText() {
    try {
        await navigator.clipboard.writeText(finalText());
        toastr.success(ui().copied, ui().title);
    } catch {
        toastr.error(ui().copyFailed, ui().title);
    }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function sectionEditor(key, dis) {
    const t = ui();
    const rows = ['samples', 'asymmetry', 'rules'].includes(key) ? 5 : 3;
    return `
<div class="pw-sec">
  <div class="pw-sec-head">
    <b>${esc(t['sec_' + key])}</b>
    <small>${esc(t['hint_' + key])}</small>
    <button class="menu_button pw-mini" data-act="regen:${key}" title="${esc(t.regen)}" ${dis}><i class="fa-solid fa-rotate"></i></button>
  </div>
  <textarea class="text_pole" rows="${rows}" data-field="sec:${key}">${esc(state.sections[key])}</textarea>
</div>`;
}

function charPicker(dis) {
    const t = ui();
    const sel = charSel();
    const cur = characters?.[this_chid];
    const opt = (v, label) => `<option value="${esc(v)}" ${sel === v ? 'selected' : ''}>${esc(label)}</option>`;
    const others = (characters ?? [])
        .filter(c => c?.avatar && c.avatar !== cur?.avatar)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    // A picked character that no longer exists falls back to "none" in the list.
    return `
<label class="pw-field">
  <span class="pw-field-label"><i class="fa-solid fa-robot"></i> ${esc(t.charPick)}</span>
  <select class="text_pole" data-field="charSel" ${dis}>
    ${opt('@current', cur ? fmt(t.charCurrent, { name: cur.name }) : t.charCurrentNone)}
    ${opt('', t.charNone)}
    ${others.map(c => opt(c.avatar, c.name)).join('')}
  </select>
</label>`;
}

function ideasBlock(dis) {
    const t = ui();
    const hasChar = Boolean(currentCharCard());
    const off = hasChar ? '' : 'disabled';
    const mix = ideaMix();
    const mixOpts = core.IDEA_MIXES
        .map(m => `<option value="${m}" ${m === mix ? 'selected' : ''}>${esc(t['ideaMix_' + m])}</option>`)
        .join('');
    const cards = state.ideas.map((idea, i) => `
<div class="pw-idea ${idea.kind === 'wild' ? 'pw-idea-wild' : ''} ${idea.used ? 'pw-idea-used' : ''}">
  <div class="pw-idea-head">
    <span class="pw-badge">${idea.kind === 'wild' ? `<i class="fa-solid fa-bolt"></i> ${esc(t.ideaWild)}` : esc(t.ideaFit)}</span>
    <b>${esc(idea.title)}</b>
  </div>
  <div>${esc(idea.text).replace(/\n/g, '<br>')}</div>
  <button class="menu_button pw-mini" data-act="useIdea:${i}" ${dis} ${idea.used ? 'disabled' : ''}><i class="fa-solid fa-${idea.used ? 'check' : 'arrow-down'}"></i> ${esc(idea.used ? t.ideasUsed : t.ideasUse)}</button>
</div>`).join('');
    return `
<div class="pw-or"><span>${esc(t.orIdeas)}</span></div>
<div class="pw-row">
  <button class="menu_button" data-act="ideas" ${dis} ${off} title="${esc(hasChar ? t.ideasRun : t.ideasNeedChar)}"><i class="fa-solid fa-lightbulb"></i> ${esc(t.ideasRun)}</button>
  <label class="pw-inline pw-small">${esc(t.ideaMixLabel)}
    <select class="text_pole" data-field="ideaMix" ${dis}>${mixOpts}</select>
  </label>
</div>
${hasChar ? '' : `<small class="pw-hint">${esc(t.ideasNeedChar)}</small>`}
${state.ideas.length ? `<div class="pw-ideas">${cards}</div>
<div class="pw-row">
  <button class="menu_button" data-act="ideasMore" ${dis} ${off}><i class="fa-solid fa-plus"></i> ${esc(t.ideasMore)}</button>
  <button class="menu_button" data-act="ideasClear" ${dis}><i class="fa-solid fa-broom"></i> ${esc(t.ideasClear)}</button>
</div>` : ''}`;
}

function genderRow(dis) {
    const t = ui();
    const icons = { '': 'fa-circle-question', female: 'fa-venus', male: 'fa-mars', nonbinary: 'fa-genderless' };
    const opts = ['', 'female', 'male', 'nonbinary'].map(g => `
<label class="pw-seg-opt ${state.gender === g ? 'on' : ''}">
  <input type="radio" name="pw_gender" value="${g}" data-field="gender" ${state.gender === g ? 'checked' : ''} ${dis}>
  <i class="fa-solid ${icons[g]}"></i> ${esc(t['gender_' + (g || 'unset')])}
</label>`).join('');
    return `
<div class="pw-field">
  <span class="pw-field-label">${esc(t.genderLabel)}</span>
  <div class="pw-seg pw-seg-wrap" role="radiogroup">${opts}</div>
  <input class="text_pole" data-field="pronouns" value="${esc(state.pronouns)}" placeholder="${esc(t.pronounsLabel)}: ${esc(t.pronounsPlaceholder)}" ${dis}>
</div>`;
}

function premiseBlock(dis) {
    const t = ui();
    if (!state.premise.trim() && !state.ideas.some(i => i.used)) return '';
    return `
<div class="pw-field pw-premise">
  <div class="pw-field-head">
    <span class="pw-field-label"><i class="fa-solid fa-star"></i> ${esc(t.premiseLabel)}</span>
    <button class="menu_button pw-mini" data-act="premiseClear" ${dis} title="${esc(t.premiseClear)}"><i class="fa-solid fa-xmark"></i></button>
  </div>
  <small class="pw-hint">${esc(t.premiseHint)}</small>
  <textarea class="text_pole" rows="3" data-field="premise">${esc(state.premise)}</textarea>
</div>`;
}

/** One numbered, foldable step of the Weave tab. */
function step(key, num, title, hint, done, body) {
    const open = !state.collapsed[key];
    return `
<details class="pw-step ${done ? 'pw-step-done' : ''}" data-step="${key}" ${open ? 'open' : ''}>
  <summary class="pw-step-head">
    <span class="pw-step-num">${done ? '<i class="fa-solid fa-check"></i>' : num}</span>
    <span class="pw-step-title"><b>${esc(title)}</b><small>${esc(hint)}</small></span>
    <i class="fa-solid fa-chevron-down pw-step-caret"></i>
  </summary>
  <div class="pw-step-body">${body}</div>
</details>`;
}

/** Tells the author the bot fixes {{user}}'s role, shows what was read, and lets them break it. */
function roleNotice(dis) {
    const t = ui();
    const role = cardRole(targetChar());
    if (!role) return '';
    return `
<div class="pw-role ${state.breakRole ? 'pw-role-off' : ''}">
  <div class="pw-role-head"><i class="fa-solid fa-${state.breakRole ? 'unlock' : 'lock'}"></i> <b>${esc(state.breakRole ? t.roleBroken : t.roleFixed)}</b></div>
  <small class="pw-hint">${esc(state.breakRole ? t.roleBrokenHint : t.roleFixedHint)}</small>
  <details><summary>${esc(t.roleShow)}</summary><pre>${esc(role)}</pre></details>
  <label class="pw-check pw-small"><input type="checkbox" data-field="breakRole" ${state.breakRole ? 'checked' : ''} ${dis}> ${esc(t.roleBreak)}</label>
</div>`;
}

/** Compact Cadence Pre-Flight bridge notice rendered under charPicker in Step 1. */
function cadenceNotice(dis) {
    const c = targetChar();
    if (!c || typeof globalThis.Cadence?.getWorldContext !== 'function') return '';
    const t = ui();
    const cad = cadenceContextFor(c);
    if (!cad?.hasPreflight) {
        const canScan = typeof globalThis.Cadence?.openPreflight === 'function';
        return `
<div class="pw-cadence pw-cadence-unscanned">
  <div class="pw-cadence-head"><i class="fa-solid fa-compass"></i> <b>${esc(t.cadenceNotScanned)}</b></div>
  <small class="pw-hint">${esc(t.cadenceNotScannedHint)}</small>
  ${canScan ? `<button class="menu_button pw-mini" data-act="openCadencePreflight" ${dis}><i class="fa-solid fa-magnifying-glass-chart"></i> ${esc(t.cadenceScanBtn)}</button>` : ''}
</div>`;
    }

    const active = state.useCadence !== false;
    const g = cad.grounding;
    const wf = cad.worldFabric;
    const previewLines = [
        `Card: ${cad.cardKind === 'world' ? t.cadenceKindWorld : t.cadenceKindChar}`,
        g.theme_tone && `Theme & Tone: ${g.theme_tone}`,
        g.period_era && `Period / Era: ${g.period_era}`,
        g.setting && `Setting: ${g.setting}`,
        g.logic_boundaries && `Logic & Boundaries: ${g.logic_boundaries}`,
        wf.social_strata && `Social Strata: ${wf.social_strata}`,
        wf.culture_naming && `Culture & Naming: ${wf.culture_naming}`,
        wf.protagonist_hooks && `Protagonist Hooks: ${wf.protagonist_hooks}`,
        cad.toggles?.writingStyle && cad.toggles.writingStyle !== 'card' && `Style: ${cad.toggles.writingStyle}`,
        cad.tags.length && `Tags: ${cad.tags.join(', ')}`,
        cad.oppositionSurface && `Visible Tension: ${cad.oppositionSurface}`,
    ].filter(Boolean).join('\n');

    return `
<div class="pw-cadence ${active ? '' : 'pw-cadence-off'}">
  <div class="pw-cadence-head"><i class="fa-solid fa-${active ? 'link' : 'link-slash'}"></i> <b>${esc(active ? t.cadenceLinked : t.cadenceOff)}</b></div>
  <details><summary>${esc(t.cadencePreview)}</summary><pre>${esc(previewLines)}</pre></details>
  <label class="pw-check pw-small"><input type="checkbox" data-field="useCadence" ${active ? 'checked' : ''} ${dis}> ${esc(t.cadenceUse)}</label>
</div>`;
}

function targetSwitch(dis) {
    const t = ui();
    const active = hasActivePersona();
    // The persona's name sits on its own line under the label and is cut with an ellipsis,
    // so a long name cannot squeeze the label or push the panel wider than the phone.
    const seg = (v, icon, label, sub = '', extra = '') => `
<label class="pw-seg-opt ${state.target === v ? 'on' : ''} ${extra}"${sub ? ` title="${esc(sub)}"` : ''}>
  <input type="radio" name="pw_target" value="${v}" data-field="target" ${state.target === v ? 'checked' : ''} ${v === 'active' && !active ? 'disabled' : ''} ${dis}>
  <i class="fa-solid ${icon}"></i>
  <span class="pw-seg-text"><span>${esc(label)}</span>${sub ? `<small class="pw-seg-sub">${esc(sub)}</small>` : ''}</span>
</label>`;
    return `
<div class="pw-seg pw-seg-target" role="radiogroup">
  ${seg('new', 'fa-user-plus', t.targetNew)}
  ${seg('active', 'fa-user-pen', t.targetActive, active ? name1 : '', active ? '' : 'pw-off')}
</div>
${state.target === 'active' ? `<button class="menu_button pw-mini" data-act="loadActive" ${dis}><i class="fa-solid fa-file-import"></i> ${esc(t.loadActive)}</button>` : ''}`;
}

/** The chosen name's meaning and gimmick: editable, and can be worked into the layers. */
function meaningCard(dis) {
    const t = ui();
    const name = currentPersonaName();
    if (!name) return '';
    const ni = state.nameInfo && state.nameInfo.name === name ? state.nameInfo : null;
    if (!ni) {
        return `
<div class="pw-meaning pw-meaning-empty">
  <span class="pw-hint"><i class="fa-solid fa-scroll"></i> ${esc(t.nameMeaningNone)}</span>
  <button class="menu_button pw-mini" data-act="explainName" ${dis}><i class="fa-solid fa-wand-sparkles"></i> ${esc(t.nameExplain)}</button>
</div>`;
    }
    return `
<div class="pw-meaning">
  <span class="pw-field-label"><i class="fa-solid fa-scroll"></i> ${esc(fmt(t.nameMeaningTitle, { name }))}</span>
  <label class="pw-meaning-row"><small>${esc(t.nameMeaningLabel)}</small>
    <input class="text_pole" data-field="nameMeaning" value="${esc(ni.meaning)}" ${dis}>
  </label>
  <label class="pw-meaning-row"><small>${esc(t.nameGimmickLabel)}</small>
    <textarea class="text_pole" rows="2" data-field="nameGimmick" ${dis}>${esc(ni.gimmick)}</textarea>
  </label>
  <div class="pw-row">
    ${ni.pending ? `<button type="button" class="menu_button pw-mini" data-act="approveName" ${dis}>${esc(t.nameApprove)}</button>` : ''}
    <button class="menu_button" data-act="applyGimmick" ${dis} ${hasSections() ? '' : 'disabled'}><i class="fa-solid fa-feather-pointed"></i> ${esc(t.nameApply)}</button>
    <button class="menu_button pw-mini" data-act="explainName" ${dis} title="${esc(t.nameExplainAgain)}"><i class="fa-solid fa-rotate"></i></button>
  </div>
  <small class="pw-hint">${esc(hasSections() ? t.nameApplyHint : t.nameApplyLater)}</small>
</div>`;
}

/** Swap only the meaning card while the name is typed, so focus and the next tap are not lost. */
function refreshMeaningCard() {
    const old = document.querySelector('#pw_overlay .pw-meaning');
    const html = meaningCard(state.busy ? 'disabled' : '');
    if (old) {
        if (html) old.outerHTML = html;
        else old.remove();
    } else if (html) {
        document.querySelector('#pw_overlay .pw-names, #pw_overlay .pw-namerow + .pw-row')?.insertAdjacentHTML('afterend', html);
    }
}

/** Shown while the new persona is a grown stage of another one: its title, and a way out. */
function branchNotice(dis) {
    const b = state.branch;
    if (!b) return '';
    const t = ui();
    const renamed = state.name.trim() && state.name.trim() !== b.fromName;
    return `
<div class="pw-role pw-branch">
  <div class="pw-role-head"><i class="fa-solid fa-code-branch"></i> <b>${esc(fmt(t.branchOf, { name: b.fromName }))}</b></div>
  <label class="pw-meaning-row"><small>${esc(t.branchTitleLabel)}</small>
    <input class="text_pole" data-field="branchTitle" value="${esc(b.title)}" placeholder="${esc(t.growDefaultTitle)}" ${dis}>
  </label>
  <small class="pw-hint">${esc(renamed ? t.branchRenamed : t.branchHint)}</small>
  <button class="menu_button pw-mini" data-act="branchClear" ${dis}><i class="fa-solid fa-link-slash"></i> ${esc(t.branchClear)}</button>
</div>`;
}

function nameBlock(dis) {
    const t = ui();
    if (state.target !== 'new') {
        return `<div class="pw-field"><span class="pw-field-label">${esc(t.nameLabel)}</span><div class="pw-namefixed">${esc(name1)}</div><small class="pw-hint">${esc(t.nameActiveHint)}</small>${meaningCard(dis)}</div>`;
    }
    const src = nameSource();
    const srcOpts = core.NAME_SOURCES
        .map(v => `<option value="${v}" ${v === src ? 'selected' : ''}>${esc(t['nameSource_' + v])}</option>`)
        .join('');
    const chips = state.names.map((n, i) => `
<button class="pw-name ${n.name === state.name.trim() ? 'on' : ''}" data-act="pickName:${i}" ${dis} title="${esc(t.namePick)}">
  <b>${esc(n.name)}</b>
  ${n.meaning ? `<span class="pw-name-meaning">“${esc(n.meaning)}”</span>` : ''}
  ${n.hook || n.note ? `<small>${esc(n.hook || n.note)}</small>` : ''}
</button>`).join('');
    return `
<div class="pw-field">
  <span class="pw-field-label">${esc(t.nameLabel)}</span>
  <div class="pw-row pw-namerow">
    <input class="text_pole" data-field="name" value="${esc(state.name)}" placeholder="${esc(t.namePlaceholder)}" ${dis}>
    <button class="menu_button" data-act="names" ${dis} title="${esc(t.nameSuggest)}"><i class="fa-solid fa-signature"></i> ${esc(state.names.length ? t.nameMore : t.nameSuggest)}</button>
  </div>
  <div class="pw-row pw-small">
    <label class="pw-inline">${esc(t.nameSourceLabel)} <select class="text_pole" data-field="nameSource" ${dis}>${srcOpts}</select></label>
    <label class="pw-check"><input type="checkbox" data-field="namesWithWeave" ${settings().namesWithWeave ? 'checked' : ''} ${dis}> ${esc(t.nameWithWeave)}</label>
  </div>
  ${branchNotice(dis)}
  ${state.names.length ? `<div class="pw-names">${chips}</div>` : ''}
  ${meaningCard(dis)}
  <label class="pw-check pw-small"><input type="checkbox" data-field="selectAfter" ${state.selectAfter ? 'checked' : ''}> ${esc(t.selectAfter)}</label>
</div>`;
}

function showThaiCallName() {
    return core.isCrossScriptPersonaName(currentPersonaName(), concreteLang());
}

function refreshThaiNameHints() {
    const root = document.getElementById('pw_overlay');
    if (!root) return;
    const hidden = !showThaiCallName();
    for (const element of root.querySelectorAll?.('[data-pw-thai-name]') ?? []) element.hidden = hidden;
}

function weaveBody(dis) {
    const t = ui();
    const lang = settings().lang;
    const langOption = (v, label) => `<option value="${v}" ${lang === v ? 'selected' : ''}>${esc(label)}</option>`;
    const hasConcept = Boolean(state.notes.trim() || state.premise.trim());
    const woven = hasSections();

    const basics = `
${targetSwitch(dis)}
${charPicker(dis)}
${cadenceNotice(dis)}
${roleNotice(dis)}
${genderRow(dis)}
<label class="pw-inline pw-small">${esc(t.langLabel)}
  <select class="text_pole" data-field="lang" ${dis}>${langOption('auto', t.langAutoBot)}${langOption('th', t.langTh)}${langOption('en', t.langEn)}</select>
</label>
<label class="pw-field pw-call-name" data-pw-thai-name ${showThaiCallName() ? '' : 'hidden'}>
  <span class="pw-field-label">${esc(t.callNameLabel)}</span>
  <input class="text_pole" data-field="callName" value="${esc(state.callName)}" placeholder="${esc(t.callNamePlaceholder)}" aria-describedby="pw_call_name_hint" ${dis}>
  <small class="pw-hint" id="pw_call_name_hint">${esc(t.callNameHint)}</small>
</label>
${isFreshChat() && state.target === 'new' ? `<div class="pw-hint pw-fresh"><i class="fa-solid fa-seedling"></i> ${esc(t.freshHint)}</div>` : ''}`;

    const concept = `
<label class="pw-field">
  <span class="pw-field-label">${esc(t.notesLabel)}</span>
  <textarea class="text_pole" rows="3" data-field="notes" placeholder="${esc(t.notesHint)}">${esc(state.notes)}</textarea>
</label>
${ideasBlock(dis)}
${premiseBlock(dis)}`;

    const weaveStep = `
<button class="menu_button pw-primary pw-big" data-act="weaveAll" ${dis}><i class="fa-solid fa-wand-magic-sparkles"></i> ${esc(woven ? t.weaveAgain : t.weaveAll)}</button>
${nameBlock(dis)}
<div class="pw-sections">${SECTION_KEYS.map(k => sectionEditor(k, dis)).join('')}</div>
<details class="pw-preview"><summary>${esc(t.previewSummary)}</summary><pre>${esc(finalText())}</pre></details>`;

    const destination = state.loreOn ? loreDestination() : {};
    const review = state.loreOn ? currentLoreReview() : null;
    const lore = renderLoreStep({
        entries: state.lore, proposals: state.loreProposals, loreOn: state.loreOn, t, esc, fmt, dis,
        keywordLanguage: lorePlan.keywordLanguageKey(settings().keywordLanguage),
        customKeywordLanguage: settings().customKeywordLanguage,
        autoLanguage: state.loreOn ? loreKeywordLanguage(concreteLang(), 'auto') : '',
        persona: state.loreOn ? personaName() : '', bookName: review?.destination.book ?? destination.book,
        seedBook: destination.seedBook, review, reviewStale: Boolean(state.loreReview && !review),
        plan: reviewLorePlan(review), dataChanges: state.loreDataChanges,
        sharedSource: destination.requiresChoice ? destination.source : '',
        checks: state.loreOn ? loreChecks(destination.source) : null,
        canCheckBook: Boolean(destination.source),
        bookStatus: state.loreBookCheck?.source === destination.source ? state.loreBookCheck?.status : '',
    });

    return `
<div class="pw-steps">
  ${step('basics', 1, t.step_basics, t.stepHint_basics, false, basics)}
  ${step('concept', 2, t.step_concept, t.stepHint_concept, hasConcept, concept)}
  ${step('weave', 3, t.step_weave, t.stepHint_weave, woven && (state.target !== 'new' || Boolean(state.name.trim())), weaveStep)}
  ${step('lore', 4, t.step_lore, t.stepHint_lore, state.loreOn && state.lore.length > 0, lore)}
</div>`;
}

function countField(dis) {
    const t = ui();
    return `
<label class="pw-inline">${esc(t.msgCount)}
  <input class="text_pole pw-num" type="number" min="5" max="200" step="5" data-field="msgCount" value="${esc(state.msgCount)}" ${dis}>
</label>`;
}

function mineBody(dis) {
    const t = ui();
    const stats = core.styleStats(chat, { maxMessages: state.msgCount });
    return `
<p class="pw-hint">${esc(t.mineIntro)}</p>
<div class="pw-row">${countField(dis)}
  <button class="menu_button pw-primary" data-act="mineRun" ${dis}><i class="fa-solid fa-magnifying-glass-chart"></i> ${esc(t.mineRun)}</button>
</div>
${stats ? `<pre class="pw-stats">${esc(core.formatStats(stats))}</pre>` : `<p class="pw-hint">${esc(t.mineNoChat)} ${esc(t.mineFresh)}</p>`}`;
}

/** Evolve has two kinds: adjust this persona in place, or grow it into a new one with the same name. */
function evolveKindSwitch(dis) {
    const t = ui();
    const seg = (v, icon, label, sub) => `
<label class="pw-seg-opt ${state.evolveKind === v ? 'on' : ''}">
  <input type="radio" name="pw_evkind" value="${v}" data-field="evolveKind" ${state.evolveKind === v ? 'checked' : ''} ${dis}>
  <i class="fa-solid ${icon}"></i>
  <span class="pw-seg-text"><span>${esc(label)}</span><small class="pw-seg-sub">${esc(sub)}</small></span>
</label>`;
    return `
<div class="pw-seg pw-seg-target" role="radiogroup">
  ${seg('adjust', 'fa-sliders', t.evolveKind_adjust, t.evolveKindSub_adjust)}
  ${seg('grow', 'fa-code-branch', t.evolveKind_grow, t.evolveKindSub_grow)}
</div>`;
}

function evidenceSource(review, ref, t) {
    const source = ref === 'focus' ? review.focus : review.evidence.sources[ref];
    const entry = review.evidence.byId[ref];
    const role = ref === 'focus' ? t.evidenceFocus : t['evidenceRole_' + entry.role];
    const preview = Array.from(source.replace(/\s+/gu, ' ').trim());
    const excerpt = preview.length > 150 ? preview.slice(0, 150).join('') + '…' : preview.join('');
    const clipped = entry?.truncated ? ` · ${t.evidenceClipped}` : '';
    return `
<div class="pw-evidence-source">
  <small>${esc(role + ' · ' + ref + clipped)}</small>
  <blockquote>${esc(excerpt)}</blockquote>
  <details><summary>${esc(t.evidenceContext)}</summary><pre>${esc(source)}</pre></details>
</div>`;
}

function evidenceCard(review, key, claims, selectAction, dis, t) {
    const proposal = review.proposals[key];
    const level = proposal?.level;
    const selected = Boolean(review.selected[key]);
    const label = level === 'pattern' ? t.evidenceConfirmPattern : t.evolveAccept;
    const lock = proposal?.overflow ? t.evidenceOverflow
        : proposal && !proposal.acceptable ? t.evidenceBlocked : '';
    const selection = proposal?.acceptable ? `
<button class="menu_button pw-evidence-toggle" data-act="${selectAction}:${key}" aria-label="${esc(label + ' · ' + t['sec_' + key])}" aria-pressed="${selected}" ${dis}>
  <i class="fa-solid ${selected ? 'fa-check' : 'fa-plus'}" aria-hidden="true"></i> ${esc(selected ? t.evidenceSelected : label)}
</button>` : '';
    return `
<div class="pw-diff pw-evidence-card">
  <b>${esc(t['sec_' + key])}</b>
  ${proposal ? `<div class="pw-diff-cols">
    <div><small>${esc(t.evolveBefore)}</small><pre>${esc(review.seed.sections[key] || t.evolveEmpty)}</pre></div>
    <div><small>${esc(t.evolveAfter)}</small><pre>${esc(proposal.text)}</pre></div>
  </div>` : ''}
  ${claims.map(claim => `<div class="pw-evidence-claim">
    <b>${esc(t['evidenceLevel_' + claim.level])}</b>
    <p>${esc(core.unmaskMacros(claim.claim))}</p>
    ${claim.refs.map(ref => evidenceSource(review, ref, t)).join('')}
  </div>`).join('')}
  ${lock ? `<p class="pw-hint">${esc(lock)}</p>` : ''}
  ${selection}
</div>`;
}

function evidenceReviewBody(review, kind, dis) {
    if (!review) return '';
    const t = ui();
    const grow = kind === 'grow';
    const selectAction = kind + 'Select';
    const count = Object.keys(core.selectedEvidencePatch(review.proposals, review.selected)).length;
    const selectable = Object.values(review.proposals).some(proposal => proposal.acceptable);
    const batch = Object.values(review.proposals).some(proposal => proposal.batchEligible);
    const cards = SECTION_KEYS.map(key => {
        const claims = review.claims.filter(claim => claim.section === key);
        return review.proposals[key] || claims.length ? evidenceCard(review, key, claims, selectAction, dis, t) : '';
    }).join('');

    return `
<div class="pw-grown pw-evidence-review">
  <div class="pw-why"><b>${esc(grow ? t.growWhat : t.evolveWhy)}</b><pre>${esc(review.summary)}</pre></div>
  ${grow && selectable ? `<label class="pw-field">
    <span class="pw-field-label">${esc(fmt(t.growTitleLabel, { name: review.seed.name }))}</span>
    <input class="text_pole" data-field="growTitle" value="${esc(review.title)}" placeholder="${esc(t.growDefaultTitle)}" ${dis}>
    <small class="pw-hint">${esc(t.growTitleHint)}</small>
  </label>` : ''}
  ${!selectable ? `<p class="pw-hint">${esc(t.evidenceNothing)}</p>` : ''}
  <div class="pw-row pw-evidence-actions">
    ${selectable ? `<span role="status">${esc(fmt(t.evidenceCount, { n: count }))}</span>` : ''}
    ${batch ? `<button class="menu_button" data-act="${selectAction}:all" ${dis}>${esc(t.evidenceSelectAll)}</button>` : ''}
    ${selectable ? `<button class="menu_button pw-primary" data-act="${grow ? 'growOpen' : 'evolveApply'}" ${count ? dis : 'disabled'}>${esc(grow ? t.growOpen : t.evolveApply)}</button>` : ''}
    <button class="menu_button" data-act="${kind}Discard" ${dis}>${esc(t.growDiscard)}</button>
  </div>
  ${grow && selectable ? `<small class="pw-hint">${esc(t.growOpenHint)}</small>` : ''}
  ${cards}
</div>`;
}

function growBody(dis) {
    const t = ui();
    const from = growFrom();
    const active = hasActivePersona();
    const seg = (v, label, sub, off) => `
<label class="pw-seg-opt ${from === v ? 'on' : ''} ${off ? 'pw-off' : ''}"${sub ? ` title="${esc(sub)}"` : ''}>
  <input type="radio" name="pw_growfrom" value="${v}" data-field="growFrom" ${from === v ? 'checked' : ''} ${off ? 'disabled' : ''} ${dis}>
  <span class="pw-seg-text"><span>${esc(label)}</span>${sub ? `<small class="pw-seg-sub">${esc(sub)}</small>` : ''}</span>
</label>`;
    const size = growSize();
    const sizeOpts = Object.keys(core.SIZES)
        .map(k => `<option value="${k}" ${k === size ? 'selected' : ''}>${esc(fmt(t['size_' + k], { n: core.SIZES[k].tokens }))}</option>`)
        .join('');

    const review = state.grow;
    return `
<p class="pw-hint">${esc(t.growIntro)}</p>
<div class="pw-field">
  <span class="pw-field-label">${esc(t.growFromLabel)}</span>
  <div class="pw-seg pw-seg-target" role="radiogroup">
    ${seg('active', t.growFromActive, active ? name1 : '', !active)}
    ${seg('draft', t.growFromDraft, hasSections() ? personaName() : t.evolveEmpty, !hasSections())}
  </div>
</div>
<label class="pw-field">
  <span class="pw-field-label">${esc(t.growFocusLabel)}</span>
  <textarea class="text_pole" rows="3" data-field="growFocus" placeholder="${esc(t.growFocusHint)}">${esc(state.growFocus)}</textarea>
</label>
<div class="pw-row">
  <label class="pw-inline">${esc(t.growSizeLabel)} <select class="text_pole" data-field="growSize" ${dis}>${sizeOpts}</select></label>
  ${countField(dis)}
</div>
<button class="menu_button pw-primary" data-act="growRun" ${dis}><i class="fa-solid fa-code-branch"></i> ${esc(review ? t.growAgain : t.growRun)}</button>
${evidenceReviewBody(review, 'grow', dis)}`;
}

function evolveBody(dis) {
    const t = ui();
    if (state.evolveKind === 'grow') return `${evolveKindSwitch(dis)}${growBody(dis)}`;
    const review = state.evolve;
    return `
${evolveKindSwitch(dis)}
<p class="pw-hint">${esc(t.evolveIntro)}</p>
<div class="pw-row">${countField(dis)}
  <button class="menu_button pw-primary" data-act="evolveRun" ${dis}><i class="fa-solid fa-seedling"></i> ${esc(t.evolveRun)}</button>
</div>
${evidenceReviewBody(review, 'evolve', dis)}`;
}

function sourceSelectHtml(attrs) {
    const t = ui();
    const cur = api.resolveSource(settings().source);
    const opts = api.sourceOptions(t.apiMain)
        .map(o => `<option value="${esc(o.id)}" ${o.id === cur ? 'selected' : ''}>${esc(o.label)}</option>`)
        .join('');
    return `<select class="text_pole" ${attrs}>${opts}</select>`;
}

function sizeSelectHtml(attrs) {
    const t = ui();
    const cur = sizeNow();
    const opts = Object.keys(core.SIZES)
        .map(k => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(fmt(t['size_' + k], { n: core.SIZES[k].tokens }))}</option>`)
        .join('');
    return `<select class="text_pole" ${attrs}>${opts}</select>`;
}

function freedomSelectHtml(dis) {
    const t = ui();
    const options = core.FREEDOM_LEVELS.map(level =>
        `<option value="${level}" ${level === state.freedom ? 'selected' : ''}>${esc(t['freedom_' + level])}</option>`
    ).join('');
    return `<label class="pw-inline pw-freedom">${esc(t.freedomLabel)}
      <select class="text_pole" data-field="freedom" aria-describedby="pw_freedom_hint" ${dis}>${options}</select>
    </label>
    <small class="pw-freedom-hint" id="pw_freedom_hint">${esc(t['freedomHint_' + state.freedom])}</small>`;
}

function apiBar(dis) {
    const t = ui();
    const last = state.lastCall
        ? `<small class="pw-last">${esc(fmt(t.lastCall, { api: state.lastCall.label, s: (state.lastCall.ms / 1000).toFixed(1) }))}</small>`
        : '';
    return `
<div class="pw-apibar">
  <label class="pw-inline">${esc(t.apiLabel)} ${sourceSelectHtml(`data-field="source" ${dis}`)}</label>
  <label class="pw-inline">${esc(t.sizeLabel)} ${sizeSelectHtml(`data-field="size" ${dis}`)}</label>
  ${freedomSelectHtml(dis)}
  ${last}
</div>`;
}

function layout() {
    const t = ui();
    const dis = state.busy ? 'disabled' : '';
    const body = state.mode === 'mine' ? mineBody(dis) : state.mode === 'evolve' ? evolveBody(dis) : weaveBody(dis);
    const tabs = ['weave', 'mine', 'evolve']
        .map(m => `<button class="pw-tab ${state.mode === m ? 'active' : ''}" data-act="tab:${m}">${esc(t['tab_' + m])}</button>`)
        .join('');

    return `
<div class="pw-panel" role="dialog" aria-modal="true" aria-label="${esc(t.title)}">
  <div class="pw-head">
    <div class="pw-title"><i class="fa-solid fa-wand-magic-sparkles"></i> ${esc(t.title)} <small class="pw-ver">v${VERSION}</small>${isStale() ? ` <button class="pw-stale" data-act="reloadNew" title="${esc(t.verReloadHint)}"><i class="fa-solid fa-circle-up"></i> v${esc(remoteVersion)}</button>` : ''}</div>
    <div class="pw-tabs">${tabs}</div>
    <button class="pw-x" data-act="close" title="${esc(t.close)}"><i class="fa-solid fa-xmark"></i></button>
  </div>
  <div class="pw-body">
    ${apiBar(dis)}
    ${state.busy && state.sendingTo ? `<div class="pw-busy"><i class="fa-solid fa-spinner fa-spin"></i> ${esc(fmt(t.busyTo, { api: state.sendingTo }))}</div>` : ''}
    ${state.lastError && !state.busy ? `<div class="pw-error" role="alert"><i class="fa-solid fa-triangle-exclamation"></i><span>${esc(state.lastError)}</span><button class="pw-x" data-act="errClose" title="${esc(t.close)}"><i class="fa-solid fa-xmark"></i></button></div>` : ''}
    ${body}
    ${state.lastRaw ? `<details class="pw-raw"><summary>${esc(t.rawOutput)}</summary><pre>${esc(state.lastRaw)}</pre></details>` : ''}
  </div>
  <div class="pw-foot">
    <span id="pw_tokens" class="pw-tokens"></span>
    <button class="menu_button" id="pw_condense" data-act="condense" title="${esc(t.condense)}" ${dis}><i class="fa-solid fa-compress"></i></button>
    <button class="menu_button" data-act="undo" title="${esc(t.undo)}" ${state.busy || !state.history.length ? 'disabled' : ''}><i class="fa-solid fa-rotate-left"></i></button>
    <button class="menu_button" data-act="copy" title="${esc(t.copy)}" ${dis}><i class="fa-regular fa-copy"></i></button>
    <button class="menu_button pw-primary" data-act="save" ${dis}><i class="fa-solid fa-floppy-disk"></i> ${esc(state.target === 'new' ? t.saveNew : t.saveActive)}</button>
    <small class="pw-hint pw-call-name-save" data-pw-thai-name ${showThaiCallName() ? '' : 'hidden'}>${esc(t.callNameSaveHint)}</small>
  </div>
</div>`;
}

function render(focusField) {
    const root = document.getElementById('pw_overlay');
    if (!root) return;
    currentEvidenceReview('evolve');
    currentEvidenceReview('grow');
    const prev = root.querySelector('.pw-body');
    const scroll = prev ? prev.scrollTop : 0;
    const cards = new Map(Array.from(root.querySelectorAll?.('[data-lore-card]') ?? [],
        node => [node.dataset.loreCard, node.open]));
    root.innerHTML = layout();
    const next = root.querySelector('.pw-body');
    if (next) next.scrollTop = scroll;
    for (const node of root.querySelectorAll?.('[data-lore-card]') ?? []) {
        if (cards.has(node.dataset.loreCard)) node.open = cards.get(node.dataset.loreCard);
    }
    if (focusField) Array.from(root.querySelectorAll?.('[data-field]') ?? [])
        .find(node => node.dataset.field === focusField)?.focus({ preventScroll: true });
    refreshTokens();
}

async function countTokens(text) {
    try {
        return await getTokenCountAsync(text);
    } catch {
        return core.estimateTokens(text);
    }
}

let tokenTimer = null;
function refreshTokens() {
    clearTimeout(tokenTimer);
    tokenTimer = setTimeout(async () => {
        const el = document.getElementById('pw_tokens');
        if (!el) return;
        const n = await countTokens(finalText());
        state.tokenCount = n;
        const t = ui();
        const max = budgetNow();
        const over = n > max * BUDGET_SLACK;
        el.textContent = fmt(t.tokens, { n, max }) + (over ? ` · ${t.tokensWarn}` : '');
        el.classList.toggle('pw-warn', over);
        document.getElementById('pw_condense')?.classList.toggle('pw-attn', n > max);
    }, 250);
}

// ---------------------------------------------------------------------------
// Confirm before every request
// ---------------------------------------------------------------------------

/**
 * Show what is about to be sent and where. Resolves to { src, maxTokens }, or null.
 * The API can be changed right here; the choice is saved as the new default.
 * maxTokens is the base budget; a source known to think first gets more (budgetFor).
 * note: an extra line at the top, e.g. why this is being asked a second time.
 */
function confirmRequest({ task, p, maxTokens, note = '' }) {
    return new Promise((resolve) => {
        const t = ui();
        let src = api.resolveSource(settings().source);
        const inTokens = core.estimateTokens(`${p.systemPrompt}\n${p.prompt}`);
        const costHtml = () => {
            const m = budgetFor(src, maxTokens);
            const extra = thinkingOff(src) ? ` ${esc(t.confirmNoThink)}`
                : m > maxTokens ? ` ${esc(t.confirmThinking)}` : '';
            return esc(fmt(t.confirmCost, { n: inTokens, m })) + extra;
        };
        document.getElementById('pw_confirm')?.remove();

        const wrap = document.createElement('div');
        wrap.id = 'pw_confirm';
        wrap.innerHTML = `
<div class="pw-confirm" role="alertdialog" aria-modal="true" aria-labelledby="pw_confirm_title">
  <div class="pw-confirm-title" id="pw_confirm_title"><i class="fa-solid fa-paper-plane"></i> ${esc(t.confirmTitle)}</div>
  ${note ? `<div class="pw-hint pw-confirm-note" role="status">${esc(note)}</div>` : ''}
  <div class="pw-confirm-row"><small>${esc(t.confirmTask)}</small><b>${esc(task)}</b></div>
  <label class="pw-confirm-row"><small>${esc(t.confirmApi)}</small>${sourceSelectHtml('data-c="src"')}</label>
  <div class="pw-hint" data-c="cost">${costHtml()}</div>
  <details class="pw-raw"><summary>${esc(t.confirmPrompt)}</summary><pre>${esc(`${p.systemPrompt}\n\n────────\n\n${p.prompt}`)}</pre></details>
  <div class="pw-confirm-btns">
    <button class="menu_button" data-c="no">${esc(t.confirmCancel)}</button>
    <button class="menu_button pw-primary" data-c="ok"><i class="fa-solid fa-paper-plane"></i> ${esc(t.confirmOk)}</button>
  </div>
</div>`;

        const finish = (value) => {
            document.removeEventListener('keydown', onKeyConfirm, true);
            wrap.remove();
            resolve(value);
        };
        const onKeyConfirm = (e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            finish(null);
        };
        wrap.addEventListener('change', (e) => {
            if (e.target.dataset?.c !== 'src') return;
            src = e.target.value;
            settings().source = src;
            saveSettingsDebounced();
            syncSettingsApi();
            const cost = wrap.querySelector('[data-c="cost"]');
            if (cost) cost.innerHTML = costHtml();
        });
        wrap.addEventListener('click', (e) => {
            const b = e.target.closest('[data-c]');
            if (b?.dataset.c === 'ok') finish({ src, maxTokens: budgetFor(src, maxTokens) });
            else if (b?.dataset.c === 'no' || e.target === wrap) finish(null);
        });
        document.addEventListener('keydown', onKeyConfirm, true);
        document.body.appendChild(wrap);
        wrap.querySelector('[data-c="ok"]')?.focus();
    });
}

// ---------------------------------------------------------------------------
// Version check + hard refresh (same approach as Lore Master)
//
// SillyTavern loads extension files by a fixed URL, and browsers (and home-screen web apps
// on iOS, which rarely reload for real) keep the old files cached after "Update". Compare
// with the manifest on the server; if it is newer, say so, and offer to refetch every file
// and reload. The open draft is parked in sessionStorage across that reload.
// ---------------------------------------------------------------------------

let remoteVersion = '';
let versionCheckedAt = 0;
let versionToastShown = false;

function isStale() {
    return Boolean(remoteVersion) && core.newerVersion(remoteVersion, VERSION);
}

async function fetchRemoteVersion() {
    try {
        const res = await fetch(new URL('manifest.json', BASE_URL), { cache: 'no-store' });
        if (!res.ok) return '';
        return String((await res.json())?.version ?? '');
    } catch {
        return '';
    }
}

function remoteHtml() {
    const t = ui();
    if (!remoteVersion) return '';
    return isStale()
        ? `· <span class="pw-stale-text">${esc(fmt(t.verStale, { v: remoteVersion }))}</span>`
        : `· ${esc(t.verLatest)}`;
}

function showRemote() {
    document.querySelectorAll('[data-pw-remote]').forEach((el) => { el.innerHTML = remoteHtml(); });
}

async function checkForNewVersion(force = false) {
    if (!force && Date.now() - versionCheckedAt < 10 * 60_000) return remoteVersion;
    versionCheckedAt = Date.now();
    const wasStale = isStale();
    remoteVersion = await fetchRemoteVersion();
    showRemote();
    if (isStale() !== wasStale) render();
    if (isStale() && !versionToastShown) {
        versionToastShown = true;
        const t = ui();
        toastr.info(esc(fmt(t.verToast, { remote: remoteVersion, v: VERSION })), t.title, {
            timeOut: 0, extendedTimeOut: 0, closeButton: true, escapeHtml: false, onclick: () => reloadWithFreshFiles(),
        });
    }
    return remoteVersion;
}

function stashDraft() {
    const hasWork = state.notes.trim() || state.premise.trim() || state.name.trim() || state.callName.trim() || hasSections() || state.lore.length || state.loreProposals.length || state.ideas.length || state.growFocus.trim();
    if (!hasWork) return;
    try {
        sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
            mode: state.mode, target: state.target, name: state.name, callName: state.callName, notes: state.notes, freedom: state.freedom,
            autoCallName: state.autoCallName,
            premise: state.premise, gender: state.gender, pronouns: state.pronouns, names: state.names, nameInfo: state.nameInfo,
            sections: state.sections, loreOn: state.loreOn, lore: lorePlan.copyLoreDraft(state.lore), charSel: state.charSel, ideas: state.ideas, open: Boolean(document.getElementById('pw_overlay')),
            loreProposals: lorePlan.copyLoreDraft(state.loreProposals),
            evolveKind: state.evolveKind, growFocus: state.growFocus, branch: state.branch,
        }));
    } catch { /* storage blocked: the draft is lost, the reload still works */ }
}

function restoreDraft() {
    let draft = null;
    try {
        draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null');
        sessionStorage.removeItem(DRAFT_KEY);
    } catch { return false; }
    if (!draft || typeof draft !== 'object') return false;
    state.mode = ['weave', 'mine', 'evolve'].includes(draft.mode) ? draft.mode : 'weave';
    state.target = draft.target === 'active' ? 'active' : 'new';
    state.freedom = core.freedomKey(draft.freedom, settings().freedom);
    state.name = String(draft.name ?? '');
    state.callName = typeof draft.callName === 'string' ? draft.callName : '';
    state.autoCallName = typeof draft.autoCallName?.name === 'string' && typeof draft.autoCallName?.value === 'string' ? draft.autoCallName : null;
    state.notes = String(draft.notes ?? '');
    state.premise = String(draft.premise ?? '');
    state.gender = ['female', 'male', 'nonbinary'].includes(draft.gender) ? draft.gender : '';
    state.pronouns = String(draft.pronouns ?? '');
    state.names = Array.isArray(draft.names) ? draft.names : [];
    state.nameInfo = draft.nameInfo && typeof draft.nameInfo === 'object' ? draft.nameInfo : null;
    state.sections = { ...core.emptySections(), ...(draft.sections ?? {}) };
    state.loreOn = Boolean(draft.loreOn);
    state.lore = lorePlan.restoreLoreDraft(draft.lore);
    state.loreProposals = lorePlan.restoreLoreDraft(draft.loreProposals);
    state.charSel = typeof draft.charSel === 'string' ? draft.charSel : null;
    state.ideas = Array.isArray(draft.ideas) ? draft.ideas : [];
    state.evolveKind = draft.evolveKind === 'grow' ? 'grow' : 'adjust';
    state.growFocus = String(draft.growFocus ?? '');
    state.branch = draft.branch && typeof draft.branch === 'object' ? draft.branch : null;
    return draft.open ? 'open' : true;
}

async function reloadWithFreshFiles() {
    try {
        stashDraft();
        try { await saveSettings(); } catch { /* the debounced save may still land */ }
        toastr.info(ui().verFetching, ui().title, { timeOut: 2000 });
        // cache: 'reload' fetches from the server and overwrites the browser's cached copy,
        // so the page reload below runs the new files.
        await Promise.all(FILES.map(f => fetch(new URL(f, BASE_URL), { cache: 'reload' }).catch(() => null)));
    } finally {
        location.reload();
    }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function onClick(event) {
    if (state.saving) return;
    const el = event.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const [act, arg] = el.dataset.act.split(':');

    switch (act) {
        case 'close': closeWeaver(); return;
        case 'tab': state.mode = arg; render(); return;
        case 'loadActive': loadActive(); render(); return;
        case 'weaveAll': weave(SECTION_KEYS); return;
        case 'regen': weave([arg]); return;
        case 'loreGen': generateLore(); return;
        case 'loreCheckBook': checkLorebookKeys(); return;
        case 'loreReview': openLoreReview(currentLoreReview()?.sharedChoice); return;
        case 'loreReviewConfirm': confirmLoreReview(); return;
        case 'loreAdd': addLoreProposal(Number(arg)); return;
        case 'ideas': suggestIdeas(false); return;
        case 'ideasMore': suggestIdeas(true); return;
        case 'ideasClear': state.ideas = []; render(); return;
        case 'names': suggestNames(state.names.length > 0); return;
        case 'pickName': pickName(Number(arg)); render(); return;
        case 'explainName': explainName(); return;
        case 'approveName': {
            const ni = activeNameInfo();
            if (!ni?.pending || state.busy) return;
            ni.pending = false;
            refreshMeaningCard();
            return;
        }
        case 'applyGimmick': applyNameGimmick(); return;
        case 'premiseClear':
            state.premise = '';
            state.ideas.forEach((idea) => { idea.used = false; });
            render();
            return;
        case 'useIdea': useIdea(Number(arg)); render(); return;
        case 'condense': condense(); return;
        case 'reloadNew': reloadWithFreshFiles(); return;
        case 'loreRemove': {
            if (state.busy || !state.lore[Number(arg)]) return;
            pushHistory();
            state.lore.splice(Number(arg), 1);
            if (state.loreReview) {
                state.loreReview.resolutions.splice(Number(arg), 1);
                state.loreReview.signature = '';
            }
            render();
            return;
        }
        case 'mineRun': mine(); return;
        case 'evolveRun': requestEvidenceReview('evolve'); return;
        case 'evolveApply': applyEvolve(); render(); return;
        case 'growRun': requestEvidenceReview('grow'); return;
        case 'growOpen': openGrown(); render(); return;
        case 'evolveSelect': case 'growSelect': {
            chooseEvidence(act === 'growSelect' ? 'grow' : 'evolve', arg);
            render();
            document.getElementById('pw_overlay')?.querySelector(`[data-act="${el.dataset.act}"]`)?.focus({ preventScroll: true });
            return;
        }
        case 'evolveDiscard': case 'growDiscard':
            state[act === 'growDiscard' ? 'grow' : 'evolve'] = null;
            render();
            return;
        case 'branchClear': state.branch = null; render(); return;
        case 'openCadencePreflight': globalThis.Cadence?.openPreflight?.(); return;
        case 'undo': undo(); render(); return;
        case 'errClose': state.lastError = ''; render(); return;
        case 'copy': copyText(); return;
        case 'save': save(); return;
        default:
    }
}

function onInput(event) {
    if (state.saving) return;
    const el = event.target;
    const field = el.dataset?.field;
    if (!field) return;

    if (field === 'name') {
        state.name = el.value;
        refreshMeaningCard();
    }
    else if (field === 'callName') state.callName = el.value;
    else if (field === 'notes') state.notes = el.value;
    else if (field === 'premise') state.premise = el.value;
    else if (field === 'nameMeaning' || field === 'nameGimmick') {
        const name = currentPersonaName();
        if (!state.nameInfo || state.nameInfo.name !== name) state.nameInfo = { name, meaning: '', gimmick: '' };
        state.nameInfo[field === 'nameMeaning' ? 'meaning' : 'gimmick'] = el.value;
        if (state.nameInfo.pending) {
            state.nameInfo.pending = false;
            el.closest('.pw-meaning')?.querySelector('[data-act="approveName"]')?.remove();
        }
    }
    else if (field === 'pronouns') state.pronouns = el.value;
    else if (field === 'growFocus') { state.growFocus = el.value; return; }
    else if (field === 'growTitle') { if (state.grow) state.grow.title = el.value; return; }
    else if (field === 'branchTitle') { if (state.branch) state.branch.title = el.value; refreshLoreChecks(); return; }
    else if (field === 'msgCount') state.msgCount = Math.max(5, Math.min(200, Number(el.value) || DEFAULTS.messages));
    else if (field.startsWith('sec:')) state.sections[field.slice(4)] = el.value;
    else if (field === 'customKeywordLanguage') {
        settings().customKeywordLanguage = el.value;
        saveSettingsDebounced();
        return;
    }
    else if (field.startsWith('lore:') || field.startsWith('loreProposal:')) {
        const [group, i, prop] = field.split(':');
        const entries = group === 'loreProposal' ? state.loreProposals : state.lore;
        const entry = entries[Number(i)];
        if (!entry || state.busy) return;
        if (prop === 'keys' || prop === 'secondary') {
            entries[Number(i)] = lorePlan.withLoreKeyText(entry, prop === 'keys' ? 'primary' : 'secondary', el.value);
        } else if (prop === 'title' || prop === 'content') entry[prop] = el.value;
    } else return;

    refreshThaiNameHints();
    refreshLoreChecks();
    refreshTokens();
}

function onChange(event) {
    if (state.saving) return;
    const el = event.target;
    const field = el.dataset?.field;
    if (!field) return;

    if (field === 'loreSharedChoice') {
        if (['', 'copy', 'update-shared'].includes(el.value)) openLoreReview(el.value);
        return;
    }
    if (field.startsWith('loreResolution:')) {
        changeLoreResolution(field, el);
        return;
    }
    if (field === 'target') {
        state.target = el.value;
        if (state.target === 'active' && !state.notes.trim() && !hasSections()) loadActive();
    } else if (/^(?:lore|loreProposal):\d+:logic$/.test(field)) {
        const [group, i] = field.split(':');
        const entry = (group === 'loreProposal' ? state.loreProposals : state.lore)[Number(i)];
        if (state.busy || !entry || !['primary', 'and_any'].includes(el.value)) return;
        entry.logic = el.value;
    } else if (field === 'name' || field === 'branchTitle') { render(); return; }
    else if (field === 'selectAfter') state.selectAfter = el.checked;
    else if (field === 'useCadence') state.useCadence = el.checked;
    else if (field === 'breakRole') { state.breakRole = el.checked; state.ideas = state.ideas.filter(i => i.used); }
    else if (field === 'gender') state.gender = ['female', 'male', 'nonbinary'].includes(el.value) ? el.value : '';
    else if (field === 'nameSource') { settings().nameSource = core.NAME_SOURCES.includes(el.value) ? el.value : 'mix'; saveSettingsDebounced(); return; }
    else if (field === 'namesWithWeave') { settings().namesWithWeave = el.checked; saveSettingsDebounced(); return; }
    else if (field === 'ideaMix') { settings().ideaMix = core.IDEA_MIXES.includes(el.value) ? el.value : 'mix'; saveSettingsDebounced(); return; }
    else if (field === 'charSel') {
        state.charSel = el.value;
        state.ideas = [];
        settings().useCharCard = el.value !== '';
        saveSettingsDebounced();
    }
    else if (field === 'lang') { settings().lang = el.value; saveSettingsDebounced(); }
    else if (field === 'source') { settings().source = el.value; saveSettingsDebounced(); syncSettingsApi(); return; }
    else if (field === 'size') { settings().size = core.sizeKey(el.value); saveSettingsDebounced(); syncSettingsApi(); }
    else if (field === 'freedom' && !state.busy) {
        const level = core.freedomKey(el.value);
        if (state.freedom === level) return;
        state.freedom = level;
        settings().freedom = level;
        saveSettingsDebounced();
        // Pending proposals were created under a different freedom level.
        state.ideas = state.ideas.filter(idea => idea.used);
        state.names = [];
        if (state.nameInfo?.pending) state.nameInfo = null;
    }
    else if (field === 'keywordLanguage') {
        settings().keywordLanguage = lorePlan.keywordLanguageKey(el.value);
        saveSettingsDebounced();
    }
    else if (field === 'loreOn') state.loreOn = el.checked;
    else if (field === 'evolveKind') state.evolveKind = el.value === 'grow' ? 'grow' : 'adjust';
    else if (field === 'growFrom') state.growFrom = el.value === 'draft' ? 'draft' : 'active';
    else if (field === 'growSize') state.growSize = core.sizeKey(el.value);
    else if (field === 'msgCount') { state.msgCount = Math.max(5, Math.min(200, Number(el.value) || DEFAULTS.messages)); render(); return; }
    else return;

    render();
}

function onKey(event) {
    if (event.key !== 'Escape' || !document.getElementById('pw_overlay')) return;
    if (document.getElementById('pw_confirm')) return;
    closeWeaver();
}

function openWeaver() {
    if (document.getElementById('pw_overlay')) return;
    if (!state.initialised) {
        state.msgCount = settings().messages;
        state.initialised = true;
    }
    const root = document.createElement('div');
    root.id = 'pw_overlay';
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('toggle', (e) => {
        const step = e.target?.dataset?.step;
        if (step) state.collapsed[step] = !e.target.open;
    }, true);
    document.body.appendChild(root);
    DIAG.noteOpen();
    document.addEventListener('keydown', onKey);
    try { render(); } catch (err) { DIAG.reportError('วาด Persona Weaver ไม่ได้', err); }
    checkForNewVersion();
}

function closeWeaver() {
    if (state.saving) return;
    if (document.getElementById('pw_overlay')) DIAG.noteClose();
    document.getElementById('pw_overlay')?.remove();
    document.removeEventListener('keydown', onKey);
}

// ---------------------------------------------------------------------------
// Settings panel, menu entry, slash command
// ---------------------------------------------------------------------------

function mountSettings() {
    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host) return;
    document.getElementById('pw_settings_root')?.remove();

    const s = settings();
    const t = ui();
    const opt = (cur, v, label) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${esc(label)}</option>`;
    const wrap = document.createElement('div');
    wrap.id = 'pw_settings_root';
    wrap.innerHTML = `
<div class="inline-drawer">
  <div class="inline-drawer-toggle inline-drawer-header">
    <b>${esc(t.title)} <small class="pw-ver">v${VERSION}</small></b>
    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
  </div>
  <div class="inline-drawer-content">
  <div class="pw-settings">
    <label>${esc(t.setUiLang)}
      <select id="pw_set_ui" class="text_pole">${opt(s.uiLang, 'auto', t.langAuto)}${opt(s.uiLang, 'th', t.langTh)}${opt(s.uiLang, 'en', t.langEn)}</select>
    </label>
    <label>${esc(t.setApi)}${sourceSelectHtml('id="pw_set_api"')}</label>
    <small>${esc(t.apiHint)}</small>
    <label>${esc(t.setSize)}${sizeSelectHtml('id="pw_set_size"')}</label>
    <label>${esc(t.setTimeout)}<input id="pw_set_to" class="text_pole" type="number" min="15" max="600" step="15" value="${esc(s.timeoutSec)}"></label>
    <label>${esc(t.setLang)}
      <select id="pw_set_lang" class="text_pole">${opt(s.lang, 'auto', t.langAutoBot)}${opt(s.lang, 'th', t.langTh)}${opt(s.lang, 'en', t.langEn)}</select>
    </label>
    <label class="checkbox_label"><input id="pw_set_thai" type="checkbox" ${s.thaiSpacing ? 'checked' : ''}><span>${esc(t.setThai)}</span></label>
    <small>${esc(t.setThaiHint)}</small>
    <label>${esc(t.setWeaveTokens)}<input id="pw_set_wt" class="text_pole" type="number" min="300" max="8000" step="100" value="${esc(s.weaveTokens)}"></label>
    <label>${esc(t.setOtherTokens)}<input id="pw_set_ot" class="text_pole" type="number" min="300" max="8000" step="100" value="${esc(s.otherTokens)}"></label>
    <label class="checkbox_label"><input id="pw_set_dsthink" type="checkbox" ${s.deepseekThink ? 'checked' : ''}><span>${esc(t.setDsThink)}</span></label>
    <small>${esc(t.setDsThinkHint)}</small>
    <label>${esc(t.setMsgs)}<input id="pw_set_msgs" class="text_pole" type="number" min="5" max="200" step="5" value="${esc(s.messages)}"></label>
    <div class="pw-verline">${esc(fmt(t.verRunning, { v: VERSION }))} <span data-pw-remote>${remoteHtml()}</span></div>
    <div class="pw-set-btns">
      <div class="menu_button" id="pw_set_open"><i class="fa-solid fa-wand-magic-sparkles"></i> ${esc(t.setOpen)}</div>
      <div class="menu_button" id="pw_set_vcheck"><i class="fa-solid fa-magnifying-glass"></i> ${esc(t.verCheck)}</div>
      <div class="menu_button" id="pw_set_reload" title="${esc(t.verReloadHint)}"><i class="fa-solid fa-rotate"></i> ${esc(t.verReload)}</div>
    </div>
  </div>
  </div>
</div>`;
    host.appendChild(wrap);
    DIAG.mount(wrap.querySelector('.pw-set-btns'));

    const num = (id, key, min, max) => wrap.querySelector(id).addEventListener('change', (e) => {
        const v = Number(e.target.value);
        settings()[key] = Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : DEFAULTS[key];
        e.target.value = settings()[key];
        saveSettingsDebounced();
    });
    num('#pw_set_wt', 'weaveTokens', 300, 8000);
    num('#pw_set_ot', 'otherTokens', 300, 8000);
    num('#pw_set_msgs', 'messages', 5, 200);
    num('#pw_set_to', 'timeoutSec', 15, 600);
    const apiSel = wrap.querySelector('#pw_set_api');
    // Profiles can be added while the page is open: rebuild the list whenever it is opened.
    apiSel.addEventListener('focus', () => refillSourceSelect(apiSel));
    apiSel.addEventListener('change', (e) => { settings().source = e.target.value; saveSettingsDebounced(); render(); });
    wrap.querySelector('#pw_set_size').addEventListener('change', (e) => { settings().size = core.sizeKey(e.target.value); saveSettingsDebounced(); render(); });
    wrap.querySelector('#pw_set_vcheck').addEventListener('click', async () => {
        const t2 = ui();
        const remote = await checkForNewVersion(true);
        if (!remote) toastr.warning(t2.verUnknown, t2.title);
        else if (isStale()) toastr.info(fmt(t2.verStale, { v: remote }), t2.title);
        else toastr.success(fmt(t2.verSame, { v: VERSION }), t2.title);
    });
    wrap.querySelector('#pw_set_reload').addEventListener('click', reloadWithFreshFiles);
    wrap.querySelector('#pw_set_thai').addEventListener('change', (e) => { settings().thaiSpacing = e.target.checked; saveSettingsDebounced(); });
    wrap.querySelector('#pw_set_dsthink').addEventListener('change', (e) => { settings().deepseekThink = e.target.checked; saveSettingsDebounced(); });
    wrap.querySelector('#pw_set_lang').addEventListener('change', (e) => { settings().lang = e.target.value; saveSettingsDebounced(); render(); });
    wrap.querySelector('#pw_set_ui').addEventListener('change', (e) => {
        settings().uiLang = e.target.value;
        saveSettingsDebounced();
        mountSettings();
        mountMenu();
        render();
    });
    wrap.querySelector('#pw_set_open').addEventListener('click', openWeaver);
}

function refillSourceSelect(sel) {
    const t = ui();
    const cur = api.resolveSource(settings().source);
    sel.innerHTML = api.sourceOptions(t.apiMain)
        .map(o => `<option value="${esc(o.id)}" ${o.id === cur ? 'selected' : ''}>${esc(o.label)}</option>`)
        .join('');
}

/** Keep the settings drawer in step after the API or size was changed elsewhere. */
function syncSettingsApi() {
    const sel = document.getElementById('pw_set_api');
    if (sel) refillSourceSelect(sel);
    const size = document.getElementById('pw_set_size');
    if (size) size.value = sizeNow();
}

function mountMenu() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;
    document.getElementById('pw_menu_item')?.remove();
    const item = document.createElement('div');
    item.id = 'pw_menu_item';
    item.className = 'extension_container';
    item.innerHTML = `<div class="list-group-item flex-container flexGap5" title="${esc(ui().menu)}">
  <div class="fa-solid fa-wand-magic-sparkles extensionsMenuExtensionButton"></div>
  <span>${esc(ui().menu)}</span>
</div>`;
    item.addEventListener('click', () => {
        document.getElementById('extensionsMenu')?.style && (document.getElementById('extensionsMenu').style.display = 'none');
        openWeaver();
    });
    menu.appendChild(item);
    // The wand button hides itself when the menu has no visible children.
    document.getElementById('extensionsMenuButton')?.style.removeProperty('display');
    return true;
}

function registerSlashCommand() {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'persona-weaver',
        aliases: ['pweave'],
        callback: () => { openWeaver(); return ''; },
        helpString: 'Opens Persona Weaver, the layered persona builder.',
    }));
    DIAG.registerCommand({ SlashCommandParser, SlashCommand }, 'pweave-debug');
}

jQuery(() => {
    state.freedom = core.freedomKey(settings().freedom);
    // สีที่อ่านออกเสมอ: แผงข้อมูลทึบ สีเน้นตัดกับพื้นจริง (ดู theme-palette.js)
    try { installThemePalette({ prefix: 'pw' }); } catch (err) { console.warn('[Persona Weaver] theme palette', err); }
    const restored = restoreDraft();
    mountSettings();
    registerSlashCommand();
    if (!mountMenu()) eventSource.on(event_types.APP_READY, mountMenu);
    if (restored) {
        toastr.info(ui().draftRestored, ui().title, { timeOut: 4000 });
        if (restored === 'open') {
            let opened = false;
            eventSource.on(event_types.APP_READY, () => { if (!opened) { opened = true; openWeaver(); } });
        }
    }
    setTimeout(() => checkForNewVersion(), 3000);
    eventSource.on(event_types.CHAT_CHANGED, () => {
        reviewContextVersion++;
        checkForNewVersion();
        if (state.evolve || state.grow) render();
        else refreshThaiNameHints();
    });
    if (event_types.PERSONA_UPDATED) eventSource.on(event_types.PERSONA_UPDATED, () => {
        reviewContextVersion++;
        if (state.evolve || state.grow) render();
        else refreshThaiNameHints();
    });
    eventSource.on('cadence:preflight_saved', () => {
        reviewContextVersion++;
        if (document.getElementById('pw_overlay')) render();
    });
    globalThis.PersonaWeaver = { open: openWeaver, version: VERSION, remote: () => remoteVersion, isStale };
    console.log(`[Persona Weaver] v${VERSION} ready`);
});
