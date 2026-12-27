import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import * as core from '../core.js';
import * as prompts from '../prompts.js';
import { detectTruncation } from '../api.js';
import { STRINGS, fmt, resolveUiLang } from '../i18n.js';

const entryPoint = await readFile(new URL('../index.js', import.meta.url), 'utf8');
// Supply SillyTavern's imports and an in-memory confirmation dialog.
const script = entryPoint
    .replace(/^import\s[^;]+;\r?\n/gm, '')
    .replace('import.meta.url', 'extensionUrl')
    + '\n({ state, onClick, requestEvidenceReview });';

const summary = '<<SUMMARY>>The player describes the key.<</SUMMARY>>';
const block = (tag, text) => '<<' + tag + '>>\n' + text + '\n<</' + tag + '>>\n';
const evidence = (...rows) => block('EVIDENCE', rows.join('\n'));
const history = [
    { is_user: false, mes: 'Surely you trust me with everything, said the other speaker.' },
    { is_user: true, mes: 'Keep the key for tonight.' },
    { is_user: true, mes: 'Please keep the key again tonight.' },
    { is_user: true, mes: 'I trust you with the key now.' },
];
const seed = {
    core: 'I run the shop.', look: 'A plain shirt.', tension: 'I keep the key myself.',
    voice: 'Plain speech.', samples: '- “Close the shop.”', asymmetry: 'Only I know the key’s hiding place.',
    rules: 'Write one turn at a time.',
};

function harness({ chat = history, raw = summary, finishReason = '', choice = 'ok', send } = {}) {
    const overlay = { innerHTML: '', querySelector: () => null };
    const calls = [];
    const ctx = {
        extensionUrl: new URL('../index.js', import.meta.url).href,
        URL, core, SECTION_KEYS: core.SECTION_KEYS, prompts, STRINGS, fmt, resolveUiLang, chat,
        characters: [], this_chid: -1, name1: 'Mira', name2: 'Ren', user_avatar: 'avatar-a',
        power_user: {
            personas: { 'avatar-a': 'Mira', 'avatar-b': 'Mira' },
            persona_description: core.assemblePersona(seed, 'en'),
            persona_descriptions: { 'avatar-a': { lorebook: 'Mira’s book' } },
        },
        extension_settings: { persona_weaver: { lang: 'en', useCharCard: false } },
        getCurrentLocale: () => 'en',
        createDiagnostics: () => ({}),
        saveSettingsDebounced() {},
        jQuery() {},
        toastr: { info() {}, success() {}, warning() {}, error() {} },
        console: { error() {} },
        setTimeout() {}, clearTimeout() {},
        document: {
            getElementById: id => id === 'pw_overlay' ? overlay : null,
            querySelectorAll: () => [],
            createElement: () => ({
                remove() {},
                querySelector: () => null,
                addEventListener(type, fn) { this[type] = fn; },
            }),
            body: {
                appendChild(wrap) {
                    wrap.click({ target: { closest: () => ({ dataset: { c: choice } }) } });
                },
            },
            addEventListener() {},
            removeEventListener() {},
        },
        api: {
            resolveSource: source => source,
            sourceLabel: source => source,
            sourceOptions: () => [{ id: 'main', label: 'Main' }],
            canSkipThinking: () => false,
            async send(source, p, _budget, _timeout, _messages, options) {
                calls.push({ source, ...p });
                const reply = send ? await send() : raw;
                const truncation = detectTruncation(reply, p.prompt, finishReason);
                if (truncation.truncated) options.onTruncated(truncation);
                return reply;
            },
        },
    };
    const { state, onClick, requestEvidenceReview } = runInNewContext(script, ctx);
    Object.assign(state, { mode: 'evolve', target: 'active', sections: { ...seed } });
    const click = act => onClick({ target: { closest: () => ({ dataset: { act } }) } });
    const review = kind => {
        state.evolveKind = kind === 'evolve' ? 'adjust' : 'grow';
        return requestEvidenceReview(kind);
    };
    return { ctx, state, click, review, calls, overlay };
}

test('A07: Evolve displays a Moment and full source without enabling application', async () => {
    const context = '<b>Keep the key for tonight.</b>';
    const app = harness({
        chat: [history[0], { is_user: true, mes: context }],
        raw: evidence('tension | moment | m1,m2 | A key loan for one night') + summary,
    });
    await app.review('evolve');
    assert.match(app.calls[0].prompt, /\[m1\|other\].*?\n\[m2\|player\] Keep the key for tonight\./);
    assert.match(app.overlay.innerHTML, /Moment · context only/);
    assert.match(app.overlay.innerHTML, /&lt;b&gt;Keep the key for tonight\.&lt;\/b&gt;/);
    assert.doesNotMatch(app.overlay.innerHTML, /data-act="evolveApply"/);
    app.click('evolveApply');
    assert.deepEqual({ ...app.state.sections }, seed);
    assert.equal(app.state.history.length, 0);
});

test('A08/A10: the Adjust controls select, unselect and batch only eligible layers, then apply once and undo', async () => {
    const raw = block('TENSION', 'I trust him with the key.')
        + block('CORE', 'I close the shop by dusk.')
        + block('VOICE', 'Direct and clipped.')
        + block('SAMPLES', '“Keep the key.”')
        + block('LOOK', 'A violet cloak.')
        + block('ASYMMETRY', 'He knows every secret.')
        + evidence(
            'tension | change | m4 | The player expressly trusts him with the key',
            'core | change | m4 | A separate Change for the fixture',
            'voice | change | m4 | A third Change for the fixture',
            'samples | pattern | m2,m3 | The player twice uses a direct request',
            'look | moment | m1 | Another speaker claims a change',
            'asymmetry | change | m4 | Claims a change',
            'asymmetry | moment | m1,m4 | The claims conflict',
        ) + summary;
    const app = harness({ raw });
    await app.review('evolve');
    assert.equal(Object.keys(app.state.evolve.selected).length, 0);
    assert.match(app.overlay.innerHTML, /data-act="evolveApply" disabled/);
    app.click('evolveSelect:samples');
    assert.equal(app.state.evolve.selected.samples, true);
    app.click('evolveSelect:samples');
    assert.equal(app.state.evolve.selected.samples, false);
    app.click('evolveSelect:all');
    assert.deepEqual({ ...app.state.evolve.selected }, { tension: true, core: true, voice: true, samples: false });
    app.click('evolveSelect:samples');
    app.click('evolveSelect:all');
    assert.equal(app.state.evolve.selected.samples, true);

    app.click('evolveSelect:core');
    app.click('evolveSelect:voice');
    app.click('evolveSelect:samples');
    app.click('evolveSelect:look');
    app.click('evolveSelect:asymmetry');
    assert.deepEqual({ ...app.state.sections }, seed);
    app.click('evolveApply');
    app.click('evolveApply');
    assert.deepEqual(app.state.sections, { ...seed, tension: 'I trust him with the key.' });
    assert.equal(app.state.history.length, 1);
    assert.equal(app.calls.length, 1);
    app.click('undo');
    assert.deepEqual({ ...app.state.sections }, seed);
});

test('A09: an invalid reference or truncated reply cannot become a proposal', async () => {
    for (const [ref, finishReason, error] of [['m99', '', /absent from the request/], ['m4', 'length', /cut off/]]) {
        const app = harness({
            raw: block('TENSION', '<img src=x>') + evidence('tension | change | ' + ref + ' | claim') + summary,
            finishReason,
        });
        await app.review('evolve');
        assert.equal(app.state.evolve, null);
        assert.match(app.state.lastError, error);
        assert.match(app.overlay.innerHTML, /&lt;img src=x&gt;/);
        assert.deepEqual({ ...app.state.sections }, seed);
        assert.equal(app.state.history.length, 0);
        assert.equal(app.calls.length, 1);
    }
});

test('A11: Grow from either focus or chat opens the selected changes as a separate draft', async () => {
    for (const focus of ['', 'I now trust Ren with the key.']) {
        const ref = focus ? 'focus' : 'm4';
        const app = harness({
            chat: focus ? [] : history,
            raw: block('TENSION', 'I can trust Ren with the key.')
                + evidence('tension | change | ' + ref + ' | Trust with the key')
                + block('TITLE', 'Keeper of the Key') + summary,
        });
        app.state.growFocus = focus;
        await app.review('grow');
        assert.equal(app.calls.length, 1);
        if (focus) assert.match(app.calls[0].prompt, /ref: focus/);
        else assert.match(app.calls[0].prompt, /\[m4\|player\]/);
        const saved = app.ctx.power_user.persona_description;
        app.click('growOpen');
        assert.equal(app.state.target, 'active');
        app.click('growSelect:all');
        app.click('growOpen');
        assert.deepEqual(app.state.sections, { ...seed, tension: 'I can trust Ren with the key.' });
        assert.equal(app.state.target, 'new');
        assert.equal(app.state.name, 'Mira');
        assert.equal(app.state.branch.title, 'Keeper of the Key');
        assert.equal(app.state.branch.lorebook, 'Mira’s book');
        assert.equal(app.ctx.power_user.persona_description, saved);
        assert.equal(app.state.history.length, 1);
        app.click('undo');
        assert.equal(app.state.target, 'active');
        assert.deepEqual({ ...app.state.sections }, seed);
    }
});

test('A11: switching persona in flight or editing a draft before Apply invalidates the review', async () => {
    const raw = block('TENSION', 'Ren can keep the key.') + evidence('tension | change | m4 | Key') + summary;
    let finish;
    const app = harness({ send: () => new Promise(resolve => { finish = resolve; }) });
    const pending = app.review('grow');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.calls.length, 1);
    app.ctx.user_avatar = 'avatar-b';
    finish(raw);
    await pending;
    assert.equal(app.state.grow, null);
    assert.match(app.state.lastError, /out of date/);
    assert.deepEqual({ ...app.state.sections }, seed);

    const edited = harness({ raw });
    await edited.review('evolve');
    edited.click('evolveSelect:all');
    edited.state.sections.core = 'The author edited this.';
    edited.click('evolveApply');
    assert.equal(edited.state.evolve, null);
    assert.match(edited.state.lastError, /out of date/);
    assert.deepEqual(edited.state.sections, { ...seed, core: 'The author edited this.' });
    assert.equal(edited.state.history.length, 0);
});

test('A09: cancelling the review request sends nothing and leaves the draft intact', async () => {
    const app = harness({ choice: 'no' });
    await app.review('evolve');
    assert.equal(app.calls.length, 0);
    assert.equal(app.state.evolve, null);
    assert.deepEqual({ ...app.state.sections }, seed);
});
