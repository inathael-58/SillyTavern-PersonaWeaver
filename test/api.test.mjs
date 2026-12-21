import test from 'node:test';
import assert from 'node:assert/strict';
import { isThinkingTruncationError, ThinkingOnly, send } from '../api.js';

const MSG = {
    timeout: n => `timeout ${n}`,
    empty: 'empty',
    thinking: n => `thinking ${n}`,
    noProfiles: 'noProfiles',
};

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

test('api.send turns empty HTTP 200 replies with MAX_TOKENS finishReason into ThinkingOnly', async () => {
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
