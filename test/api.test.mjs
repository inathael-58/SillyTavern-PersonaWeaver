import test from 'node:test';
import assert from 'node:assert/strict';
import {
    isThinkingTruncationError,
    isGeminiProfile,
    requestOverride,
    detectTruncation,
    ThinkingOnly,
    send,
} from '../api.js';
import { buildWeavePrompt } from '../prompts.js';

const MSG = {
    timeout: n => `timeout ${n}`,
    empty: 'empty',
    thinking: n => `thinking ${n}`,
    noProfiles: 'noProfiles',
};

const MSG_TH = {
    timeout: n => `หมดเวลา ${n}`,
    empty: 'API ตอบกลับมาว่างเปล่า',
    thinking: n => `คิดจนหมด ${n}`,
    noProfiles: 'ไม่มีโปรไฟล์',
};

const WEAVE_PROMPT = buildWeavePrompt({ lang: 'en', notes: 'A guild apprentice.' }).prompt;

test('isThinkingTruncationError detects Gemini MAX_TOKENS and output_truncated backend errors', () => {
    assert.equal(
        isThinkingTruncationError(new Error('Failed to generate chat completion: Validation error: model.output_truncated: Google Gemini reached MAX_TOKENS before returning visible output')),
        true,
    );
    assert.equal(isThinkingTruncationError({ code: 'model.output_truncated' }), true);
    assert.equal(
        isThinkingTruncationError({ response: { data: { error: { message: 'Google Gemini reached MAX_TOKENS before returning visible output' } } } }),
        true,
    );
    assert.equal(isThinkingTruncationError(new Error('finishReason: MAX_TOKENS (no text generated)')), true);

    // Unrelated errors must not be misclassified as thinking truncation
    assert.equal(isThinkingTruncationError(new Error('502 Bad Gateway')), false);
    assert.equal(isThinkingTruncationError(new Error('Quota exceeded for quota metric')), false);
    assert.equal(isThinkingTruncationError(new Error('Request exceeds maximum context length')), false);
    assert.equal(isThinkingTruncationError(null), false);
});

test('isGeminiProfile and requestOverride send reasoning_effort: low only for Gemini profiles', () => {
    const prev = globalThis.SillyTavern;
    try {
        globalThis.SillyTavern = {
            getContext: () => ({
                ConnectionManagerRequestService: {
                    getSupportedProfiles: () => [
                        { id: 'g1', name: 'Gemini 4', api: 'google', model: 'gemini-4-helium' },
                        { id: 'g2', name: 'MakerSuite', api: 'makersuite', model: 'gemini-3-pro' },
                        { id: 'g3', name: 'Vertex', api: 'vertexai', model: 'gemini-2.5-pro' },
                        { id: 'or_gem', name: 'OR Gemini', api: 'openrouter', model: 'google/gemini-4-helium' },
                        { id: 'ds', name: 'DeepSeek', api: 'deepseek', model: 'deepseek-chat' },
                        { id: 'oa', name: 'OpenAI', api: 'openai', model: 'gpt-4o' },
                    ],
                },
            }),
        };

        assert.equal(isGeminiProfile('g1'), true);
        assert.equal(isGeminiProfile('g2'), true);
        assert.equal(isGeminiProfile('g3'), true);
        assert.equal(isGeminiProfile('or_gem'), true);
        assert.equal(isGeminiProfile('ds'), false);
        assert.equal(isGeminiProfile('oa'), false);
        assert.equal(isGeminiProfile('main'), false);

        assert.deepEqual(requestOverride('g1'), { reasoning_effort: 'low' });
        assert.deepEqual(requestOverride('g1', { noThinking: true }), { reasoning_effort: 'low' });
        assert.deepEqual(requestOverride('g1', { lowThinking: false }), {});
        assert.deepEqual(requestOverride('or_gem'), { reasoning_effort: 'low' });
        assert.deepEqual(requestOverride('ds', { noThinking: true }), { include_reasoning: false });
        assert.deepEqual(requestOverride('ds', { noThinking: false }), {});
        assert.deepEqual(requestOverride('oa', { noThinking: true }), {});
    } finally {
        if (prev === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prev;
    }
});

test('detectTruncation catches MAX_TOKENS/length finish reasons and cut-off block outputs without false positives', () => {
    // Cut off mid-SAMPLES (exact scenario from Gemini weave)
    const partial = [
        '<<CORE>>c<</CORE>>',
        '<<LOOK>>l<</LOOK>>',
        '<<TENSION>>t<</TENSION>>',
        '<<VOICE>>v<</VOICE>>',
        '<<SAMPLES>>\n(angry) ปลายดาบเย็นเฉียบ',
    ].join('\n');
    const r1 = detectTruncation(partial, WEAVE_PROMPT, '');
    assert.equal(r1.truncated, true);
    assert.equal(r1.byLimit, false);
    assert.deepEqual(r1.missing, ['ASYMMETRY', 'RULES']);
    assert.equal(r1.unclosed, 'SAMPLES');

    // Complete weave: not truncated
    const complete = [
        '<<CORE>>c<</CORE>>',
        '<<LOOK>>l<</LOOK>>',
        '<<TENSION>><</TENSION>>',
        '<<VOICE>>v<</VOICE>>',
        '<<SAMPLES>>s<</SAMPLES>>',
        '<<ASYMMETRY>><</ASYMMETRY>>',
        '<<RULES>>r<</RULES>>',
    ].join('\n');
    assert.equal(detectTruncation(complete, WEAVE_PROMPT, 'STOP').truncated, false);

    // Quirky model that omits all closing tags but completes every block: not truncated
    const noClosers = '<<CORE>>c\n<<LOOK>>l\n<<TENSION>>t\n<<VOICE>>v\n<<SAMPLES>>s\n<<ASYMMETRY>>a\n<<RULES>>r';
    assert.equal(detectTruncation(noClosers, WEAVE_PROMPT, '').truncated, false);

    // Explicit MAX_TOKENS / length finishReason on non-tagged output (e.g. ideas)
    const rLimit = detectTruncation('@@IDEA | fit | One\nline', 'Output @@IDEA', 'MAX_TOKENS');
    assert.equal(rLimit.truncated, true);
    assert.equal(rLimit.byLimit, true);
    assert.equal(detectTruncation('@@IDEA | fit | One\nline', 'Output @@IDEA', 'length').truncated, true);

    // Evolve prompt (uses "Output format:", optional blocks) only flags if a block is cut mid-stream
    const evolvePrompt = 'Output format:\n<<TENSION>>\n(only if changed)\n<</TENSION>>\n<<SUMMARY>>\n(why)\n<</SUMMARY>>';
    assert.equal(detectTruncation('<<SUMMARY>>No change.<</SUMMARY>>', evolvePrompt, '').truncated, false);
    assert.equal(detectTruncation('<<TENSION>>a<</TENSION>>\n<<SUMMARY>>cut off', evolvePrompt, '').truncated, true);
});

test('detectTruncation distinguishes a complete premise conflict from a truncated one', () => {
    const conflict = '<<CONFLICT>>The premise contradicts the latest notes.';
    const complete = conflict + '<</CONFLICT>>';
    assert.deepEqual(detectTruncation(complete, WEAVE_PROMPT, 'STOP'), {
        truncated: false, byLimit: false, missing: [], unclosed: '',
    });

    const unfinished = detectTruncation(conflict, WEAVE_PROMPT);
    assert.equal(unfinished.truncated, true);
    assert.equal(unfinished.byLimit, false);
    assert.equal(unfinished.unclosed, 'CONFLICT');
    assert.equal(detectTruncation(conflict).unclosed, 'CONFLICT');

    const limited = detectTruncation(complete, WEAVE_PROMPT, 'MAX_TOKENS');
    assert.equal(limited.truncated, true);
    assert.equal(limited.byLimit, true);
    assert.equal(limited.unclosed, '');
});

test('api.send passes reasoning_effort: low for Gemini profiles and warns via toastr when output is truncated', async () => {
    const prevST = globalThis.SillyTavern;
    const prevToastr = globalThis.toastr;
    const calls = [];
    const warnings = [];
    try {
        globalThis.toastr = {
            warning: (text, title, opts) => warnings.push({ text, title, opts }),
        };
        globalThis.SillyTavern = {
            getContext: () => ({
                ConnectionManagerRequestService: {
                    getSupportedProfiles: () => [
                        { id: 'g1', name: 'Gemini', api: 'google', model: 'gemini-4-helium' },
                    ],
                    sendRequest: async (src, messages, maxTokens, custom, override) => {
                        calls.push({ src, maxTokens, override });
                        return {
                            content: '<<CORE>>c<</CORE>>\n<<LOOK>>l<</LOOK>>\n<<TENSION>>t<</TENSION>>\n<<VOICE>>v<</VOICE>>\n<<SAMPLES>>\n(angry) hi',
                            reasoning: '',
                            finishReason: 'MAX_TOKENS',
                        };
                    },
                },
            }),
        };

        const text = await send('g1', { systemPrompt: 's', prompt: WEAVE_PROMPT }, 6000, 5000, MSG_TH);
        assert.ok(text.includes('<<CORE>>c<</CORE>>'));
        assert.deepEqual(calls[0].override, { reasoning_effort: 'low' });
        assert.equal(warnings.length, 1);
        assert.equal(warnings[0].title, 'Persona Weaver');
        assert.ok(warnings[0].text.includes('6000'));
        assert.ok(warnings[0].text.includes('ASYMMETRY, RULES'));
    } finally {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
        if (prevToastr === undefined) delete globalThis.toastr;
        else globalThis.toastr = prevToastr;
    }
});

test('api.send turns Gemini MAX_TOKENS truncation errors into ThinkingOnly on profile and main', async () => {
    const prev = globalThis.SillyTavern;
    const geminiErr = new Error('Validation error: model.output_truncated: Google Gemini reached MAX_TOKENS before returning visible output');
    try {
        globalThis.SillyTavern = {
            getContext: () => ({
                generateRaw: async () => { throw geminiErr; },
                ConnectionManagerRequestService: {
                    getSupportedProfiles: () => [{ id: 'g1', name: 'Gemini', api: 'google', model: 'gemini-4-helium' }],
                    sendRequest: async () => { throw geminiErr; },
                },
            }),
        };

        await assert.rejects(
            () => send('g1', { systemPrompt: 's', prompt: 'p' }, 1500, 5000, MSG),
            err => err instanceof ThinkingOnly && err.maxTokens === 1500 && err.message === 'thinking 1500',
        );

        await assert.rejects(
            () => send('main', { systemPrompt: 's', prompt: 'p' }, 1000, 5000, MSG),
            err => err instanceof ThinkingOnly && err.maxTokens === 1000 && err.message === 'thinking 1000',
        );
    } finally {
        if (prev === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prev;
    }
});

test('api.send turns empty HTTP 200 replies with MAX_TOKENS or length finishReason into ThinkingOnly', async () => {
    const prev = globalThis.SillyTavern;
    try {
        globalThis.SillyTavern = {
            getContext: () => ({
                ConnectionManagerRequestService: {
                    getSupportedProfiles: () => [{ id: 'g1', name: 'Gemini', api: 'makersuite', model: 'gemini-4-helium' }],
                    sendRequest: async () => ({ content: '', reasoning: '', finishReason: 'MAX_TOKENS' }),
                },
            }),
        };

        await assert.rejects(
            () => send('g1', { systemPrompt: 's', prompt: 'p' }, 1500, 5000, MSG),
            err => err instanceof ThinkingOnly && err.maxTokens === 1500,
        );

        globalThis.SillyTavern = {
            getContext: () => ({
                ConnectionManagerRequestService: {
                    getSupportedProfiles: () => [{ id: 'g1', name: 'Gemini', api: 'google', model: 'gemini-4-helium' }],
                    sendRequest: async () => ({ content: '', reasoning: '', finish_reason: 'length' }),
                },
            }),
        };

        await assert.rejects(
            () => send('g1', { systemPrompt: 's', prompt: 'p' }, 1500, 5000, MSG),
            err => err instanceof ThinkingOnly && err.maxTokens === 1500,
        );
    } finally {
        if (prev === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prev;
    }
});

test('api.send still rethrows unrelated backend errors untouched', async () => {
    const prev = globalThis.SillyTavern;
    try {
        globalThis.SillyTavern = {
            getContext: () => ({
                ConnectionManagerRequestService: {
                    getSupportedProfiles: () => [{ id: 'g1', name: 'Gemini', api: 'google', model: 'gemini-4-helium' }],
                    sendRequest: async () => { throw new Error('502 Bad Gateway'); },
                },
            }),
        };

        await assert.rejects(
            () => send('g1', { systemPrompt: 's', prompt: 'p' }, 1500, 5000, MSG),
            err => !(err instanceof ThinkingOnly) && /502 Bad Gateway/.test(err.message),
        );
    } finally {
        if (prev === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prev;
    }
});
