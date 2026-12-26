// Persona Weaver — sending one request to the API the user picked.
// 'main' is SillyTavern's current connection; any other id is a Connection Manager profile.
// There is no silent fallback to another API: index.js asks the user before every call,
// and the request goes exactly where the user agreed to send it.

import { splitThinking } from './core.js';

const ctx = () => SillyTavern.getContext();
const GEMINI_APIS = new Set(['google', 'makersuite', 'vertexai', 'vertex', 'googleai']);

/** Connection Manager profiles this SillyTavern can send to (empty when the extension is off). */
export function profiles() {
    try { return ctx().ConnectionManagerRequestService?.getSupportedProfiles?.() ?? []; } catch { return []; }
}

/** A saved source id, or 'main' when the profile it named no longer exists. */
export function resolveSource(id) {
    if (!id || id === 'main') return 'main';
    return profiles().some(p => p.id === id) ? id : 'main';
}

/** What the main connection is right now, e.g. "openai · gpt-4o", for the label. */
export function mainDetail() {
    try {
        const c = ctx();
        const api = c.mainApi ?? '';
        let model = '';
        if (api === 'openai') {
            model = c.getChatCompletionModel?.() ?? '';
            const src = c.chatCompletionSettings?.chat_completion_source;
            return [src || api, model].filter(Boolean).join(' · ');
        }
        const status = String(c.onlineStatus ?? '');
        if (status && status !== 'no_connection') model = status;
        return [api, model].filter(Boolean).join(' · ');
    } catch { return ''; }
}

/**
 * Whether Weaver can switch thinking off for this source. Only DeepSeek profiles: SillyTavern
 * (since its DeepSeek V4 support, April 2026) sends DeepSeek `thinking: disabled` when include_reasoning is false.
 * Other providers read include_reasoning differently (some only hide the reasoning), and the
 * main connection takes no per-request override, so they keep what their preset says.
 * DeepSeek's own reasoning_effort cannot help: on v4-pro "low" is raised to "high".
 */
export function canSkipThinking(src) {
    if (!src || src === 'main') return false;
    const p = profiles().find(x => x.id === src);
    return String(p?.api ?? '').toLowerCase() === 'deepseek';
}

/**
 * Whether this source is a Google/Gemini Connection Manager profile where Weaver can
 * request low reasoning effort per call without changing the chat's preset.
 */
export function isGeminiProfile(src) {
    if (!src || src === 'main') return false;
    const p = profiles().find(x => x.id === src);
    if (!p) return false;
    const api = String(p.api ?? '').toLowerCase();
    if (GEMINI_APIS.has(api)) return true;
    return /(?:^|\/)gemini(?:[-.\d]|$)/i.test(String(p.model ?? '').trim());
}

/** Per-request override payload sent to ConnectionManagerRequestService.sendRequest(). */
export function requestOverride(src, opts = {}) {
    if (opts.noThinking && canSkipThinking(src)) return { include_reasoning: false };
    if (opts.lowThinking !== false && isGeminiProfile(src)) return { reasoning_effort: 'low' };
    return {};
}

/** Human label for a source id. */
export function sourceLabel(id, mainText = 'SillyTavern main API') {
    if (id === 'main') {
        const d = mainDetail();
        return d ? `${mainText} (${d})` : mainText;
    }
    const p = profiles().find(x => x.id === id);
    if (!p) return mainText;
    const detail = [p.api, p.model].filter(Boolean).join(' · ');
    return detail ? `${p.name} (${detail})` : p.name;
}

/** All choices for a <select>: [{ id, label }]. */
export function sourceOptions(mainText) {
    return [
        { id: 'main', label: sourceLabel('main', mainText) },
        ...profiles().map(p => ({ id: p.id, label: sourceLabel(p.id, mainText) })),
    ];
}

/** Thrown when a thinking model spent the whole answer budget on its reasoning. */
export class ThinkingOnly extends Error {
    constructor(message, maxTokens) {
        super(message);
        this.name = 'ThinkingOnly';
        this.maxTokens = maxTokens;
    }
}

/** Extract searchable text from any thrown API or backend error object. */
function errorText(err) {
    if (!err) return '';
    if (typeof err === 'string') return err;
    const parts = [
        err.code,
        err.message,
        err.statusText,
        err.cause?.message ?? err.cause,
        err.error?.message ?? err.error,
        err.response?.data?.error?.message ?? err.response?.data,
        err.data?.error?.message ?? err.data,
    ];
    return parts
        .map(v => {
            if (typeof v === 'string') return v;
            if (v && typeof v === 'object') {
                try { return JSON.stringify(v); } catch { return ''; }
            }
            return '';
        })
        .filter(Boolean)
        .join(' ');
}

function isLimitFinishReason(reason) {
    return /^(MAX_TOKENS|length)$/i.test(String(reason ?? '').trim());
}

/**
 * True when a backend error indicates a thinking model (such as Google Gemini) hit
 * MAX_TOKENS before returning any visible output (e.g. `model.output_truncated:
 * Google Gemini reached MAX_TOKENS before returning visible output`).
 */
export function isThinkingTruncationError(err) {
    const text = errorText(err);
    if (!text) return false;
    if (/\boutput_truncated\b/i.test(text)) return true;
    return /\bMAX_TOKENS\b/i.test(text)
        && /(before returning visible output|no visible output|no text|empty|thought|thinking|reasoning|truncat)/i.test(text);
}

/** Extract expected `<<TAG>>` block names from a prompt's strict output format tail. */
function expectedPromptTags(prompt) {
    const src = String(prompt ?? '');
    const m = src.match(/Output exactly this format and nothing else:\s*([\s\S]*)$/i);
    if (!m) return [];
    const tags = [];
    const seen = new Set();
    const re = /<<\s*([A-Za-z_]+)\s*>>/g;
    let hit;
    while ((hit = re.exec(m[1]))) {
        const name = hit[1].toUpperCase();
        if (!seen.has(name)) {
            seen.add(name);
            tags.push(name);
        }
    }
    return tags;
}

/**
 * Detect whether a non-empty reply was cut off before finishing, either from an explicit
 * finish reason (`MAX_TOKENS` / `length`) or from missing/unclosed `<<BLOCK>>` tags requested
 * by the prompt.
 * @returns {{truncated:boolean, byLimit:boolean, missing:string[], unclosed:string}}
 */
export function detectTruncation(text, prompt = '', finishReason = '') {
    const byLimit = isLimitFinishReason(finishReason);
    const src = String(text ?? '');
    const re = /<<\s*(\/?)\s*([A-Za-z_]+)\s*>>/g;
    const opened = new Set();
    let hasAnyClose = false;
    let conflictUnclosed = false;
    let lastMark = null;
    let m;
    while ((m = re.exec(src))) {
        const close = m[1] === '/';
        const name = m[2].toUpperCase();
        if (close) hasAnyClose = true;
        else opened.add(name);
        if (name === 'CONFLICT') conflictUnclosed = !close;
        lastMark = { close, name };
    }
    const expected = expectedPromptTags(prompt);
    let missing = expected.length && opened.size
        ? expected.filter(k => !opened.has(k))
        : [];
    const trailingUnclosed = lastMark && !lastMark.close && (hasAnyClose || missing.length > 0 || byLimit)
        ? lastMark.name
        : '';
    const unclosed = conflictUnclosed ? 'CONFLICT' : trailingUnclosed;
    // A complete premise conflict replaces the requested answer blocks.
    if (opened.has('CONFLICT') && !byLimit && !unclosed) missing = [];
    const truncated = byLimit || missing.length > 0 || Boolean(unclosed);
    return { truncated, byLimit, missing, unclosed };
}

function formatTruncationWarning(info, maxTokens, msg) {
    if (typeof msg?.truncated === 'function') return msg.truncated(maxTokens, info);
    if (typeof msg?.truncated === 'string' && msg.truncated.trim()) return msg.truncated;
    const isThai = /[\u0E00-\u0E7F]/.test(String(msg?.empty ?? msg?.thinking?.(maxTokens) ?? ''));
    const missingList = info.missing.join(', ');
    if (isThai) {
        const detail = missingList
            ? `เพดาน ${maxTokens} โทเคน · ขาด ${missingList}`
            : `เพดาน ${maxTokens} โทเคน`;
        return `คำตอบถูกตัดจบกลางทาง (${detail}) — ชั้นที่เขียนทันถูกใส่ให้แล้ว กด ↻ ที่ชั้นที่ขาด หรือเพิ่ม “โทเคนสูงสุด” ใน Extensions → Persona Weaver`;
    }
    const detail = missingList
        ? `${maxTokens}-token limit · missing ${missingList}`
        : `${maxTokens}-token limit`;
    return `Reply cut off before finishing (${detail}). Completed layers were kept; use ↻ on missing layers or raise "Max tokens" in Extensions → Persona Weaver.`;
}

/**
 * Send one request. Throws on timeout, empty answer or API error, and ThinkingOnly when the
 * model sent back reasoning (or hit MAX_TOKENS with no visible output) and wrote no answer.
 * @param {string} src 'main' or a profile id
 * @param {{systemPrompt:string, prompt:string}} p
 * @param {number} maxTokens
 * @param {number} timeoutMs
 * @param {{timeout:(n:number)=>string, empty:string, thinking:(n:number)=>string, noProfiles:string, truncated?:string|((n:number, info:object)=>string)}} msg error texts in the UI language
 * @param {{noThinking?:boolean, lowThinking?:boolean, onTruncated?:(info:object)=>void}} [opts]
 */
export async function send(src, p, maxTokens, timeoutMs, msg, opts = {}) {
    const c = ctx();
    const seconds = Math.round(timeoutMs / 1000);
    let out;
    let reasoning = '';
    let finishReason = '';
    if (src === 'main') {
        let timer;
        const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(msg.timeout(seconds))), timeoutMs); });
        try {
            out = await Promise.race([
                c.generateRaw({ prompt: p.prompt, systemPrompt: p.systemPrompt, responseLength: maxTokens, trimNames: false }),
                timeout,
            ]);
        } catch (e) {
            if (isThinkingTruncationError(e)) throw new ThinkingOnly(msg.thinking(maxTokens), maxTokens);
            throw e;
        } finally { clearTimeout(timer); }
    } else {
        const svc = c.ConnectionManagerRequestService;
        if (!svc) throw new Error(msg.noProfiles);
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeoutMs);
        const messages = [
            { role: 'system', content: p.systemPrompt },
            { role: 'user', content: p.prompt },
        ];
        try {
            // The last argument overrides the preset for this request only (ST ignores it where unsupported).
            const override = requestOverride(src, opts);
            const res = await svc.sendRequest(src, messages, maxTokens, { stream: false, signal: ac.signal, extractData: true, includePreset: true }, override);
            out = typeof res === 'string' ? res : String(res?.content ?? '');
            reasoning = typeof res === 'string' ? '' : String(res?.reasoning ?? '');
            if (res && typeof res === 'object') {
                finishReason = String(
                    res.finish_reason
                    ?? res.finishReason
                    ?? res.response?.candidates?.[0]?.finishReason
                    ?? res.response?.choices?.[0]?.finish_reason
                    ?? '',
                );
            }
        } catch (e) {
            if (ac.signal.aborted) throw new Error(msg.timeout(seconds));
            if (isThinkingTruncationError(e)) throw new ThinkingOnly(msg.thinking(maxTokens), maxTokens);
            throw e;
        } finally { clearTimeout(timer); }
    }
    const { text, thinking } = splitThinking(out, reasoning);
    if (!text.trim()) {
        if (thinking || isLimitFinishReason(finishReason)) throw new ThinkingOnly(msg.thinking(maxTokens), maxTokens);
        throw new Error(msg.empty);
    }
    const trunc = detectTruncation(text, p?.prompt, finishReason);
    if (trunc.truncated) {
        const warnText = formatTruncationWarning(trunc, maxTokens, msg);
        if (typeof opts.onTruncated === 'function') {
            opts.onTruncated({ ...trunc, maxTokens, message: warnText });
        } else if (typeof globalThis.toastr?.warning === 'function') {
            globalThis.toastr.warning(warnText, 'Persona Weaver', { timeOut: 8000, extendedTimeOut: 3000 });
        }
    }
    return text;
}
