import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import * as core from '../core.js';
import * as prompts from '../prompts.js';
import * as lorePlan from '../lore-plan.js';
import { loreAddLabel, loreCheckMarkup, lorePlanLabel, lorePlanStatusMarkup, loreReviewSummaryMarkup, renderLoreStep } from '../lore-ui.js';
import { detectTruncation, ThinkingOnly } from '../api.js';
import { STRINGS, fmt, resolveUiLang } from '../i18n.js';

const entryPoint = await readFile(new URL('../index.js', import.meta.url), 'utf8');
// Supply SillyTavern's imports and an in-memory confirmation dialog.
const script = entryPoint
    .replace(/^import\s[^;]+;\r?\n/gm, '')
    .replace('import.meta.url', 'extensionUrl')
    + '\n({ state, onClick, onChange, onInput, requestEvidenceReview, loreDestination, readLoreSnapshot, stageLoreMerge, weave, generateLore, stashDraft });';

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

function harness({
    chat = history, raw = summary, finishReason = '', choice = 'ok', send, draft,
    characters = [], this_chid = -1, worldBooks = {}, activeLorebook = 'Mira’s book', otherLorebook, globalBooks = [],
    worldWrite, settingsSave, personaCreate, worldBookName = name => name,
} = {}) {
    const overlay = { innerHTML: '', querySelector: () => null };
    const calls = [];
    const listeners = new Map();
    const requests = [];
    const writes = [];
    const bookReads = [];
    const persisted = structuredClone(worldBooks);
    const listedBooks = () => Object.keys(persisted).map(worldBookName);
    const worldInfoCache = new Map();
    const effects = [];
    const avatarsCreated = [];
    let savedPowerUser;
    const json = data => ({ ok: true, json: async () => structuredClone(data) });
    const store = new Map();
    if (draft) store.set('persona_weaver_draft', JSON.stringify(draft));
    let boot;
    const ctx = {
        extensionUrl: new URL('../index.js', import.meta.url).href,
        URL, AbortController, structuredClone, core, SECTION_KEYS: core.SECTION_KEYS, prompts, lorePlan, renderLoreStep, loreAddLabel, loreCheckMarkup, lorePlanLabel, lorePlanStatusMarkup, loreReviewSummaryMarkup, STRINGS, fmt, resolveUiLang, chat,
        characters, this_chid, name1: 'Mira', name2: 'Ren', user_avatar: 'avatar-a',
        power_user: {
            personas: { 'avatar-a': 'Mira', 'avatar-b': 'Mira' },
            persona_description: core.assemblePersona(seed, 'en'),
            persona_descriptions: {
                'avatar-a': { lorebook: activeLorebook },
                ...(otherLorebook ? { 'avatar-b': { lorebook: otherLorebook } } : {}),
            },
        },
        extension_settings: { persona_weaver: { lang: 'en', useCharCard: false } },
        getCurrentLocale: () => 'en',
        createDiagnostics: () => ({}),
        saveSettingsDebounced() {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        async saveSettings() {
            effects.push('settings');
            const result = await settingsSave?.();
            if (result !== false) savedPowerUser = structuredClone(ctx.power_user);
        },
        fetch(url, options) {
            requests.push({ url, options });
            if (url === '/api/settings/get') return Promise.resolve(json({ world_names: listedBooks(), settings: JSON.stringify({ power_user: savedPowerUser }) }));
            if (url === '/api/worldinfo/get') {
                const { name } = JSON.parse(options.body);
                bookReads.push(name);
                effects.push('read:' + name);
                return Promise.resolve(json(persisted[name] ?? { entries: {} }));
            }
            return Promise.resolve();
        },
        location: { reload() {} },
        sessionStorage: {
            getItem: key => store.get(key),
            setItem: (key, val) => store.set(key, val),
            removeItem: key => store.delete(key),
        },
        world_names: listedBooks(),
        worldInfoHost: { worldInfoCache },
        world_info: { globalSelect: globalBooks },
        getContext: () => ({
            executeSlashCommandsWithOptions(cmd) {
                avatarsCreated.push(cmd);
                effects.push('createPersona');
                if (personaCreate) return personaCreate(ctx);
                ctx.power_user.persona_descriptions['new-avatar'] = {};
                return { pipe: 'new-avatar' };
            },
        }),
        getUserAvatars() {},
        setUserAvatar() {},
        loadWorldInfo(book) {
            bookReads.push(book);
            return Promise.resolve(structuredClone(persisted[book]));
        },
        createWorldInfoEntry(_book, data) {
            let uid = 0;
            while (Object.hasOwn(data.entries, uid)) uid++;
            return data.entries[uid] = { uid };
        },
        async saveWorldInfo(book, data) {
            effects.push('write:' + book);
            writes.push({ book, data: structuredClone(data) });
            worldInfoCache.set(book, data);
            if (worldWrite) return worldWrite({ book, data, persisted, writes });
            persisted[book] = structuredClone(data);
        },
        updateWorldInfoList() {
            effects.push('refreshWorldList');
            ctx.world_names.splice(0, ctx.world_names.length, ...listedBooks());
        },
        setPersonaDescription() {},
        jQuery(init) { boot = init; },
        installThemePalette() {},
        event_types: { CHAT_CHANGED: 'chat', PERSONA_UPDATED: 'persona' },
        eventSource: { on: (event, fn) => listeners.set(event, fn) },
        toastr: { info() {}, success() {}, warning() {}, error() {} },
        console: { error() {}, log() {} },
        setTimeout() {}, clearTimeout() {},
        document: {
            getElementById: id => id === 'pw_overlay' ? overlay : null,
            querySelectorAll: () => [],
            querySelector: () => null,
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
            ThinkingOnly,
            resolveSource: source => source,
            sourceLabel: source => source,
            sourceOptions: () => [{ id: 'main', label: 'Main' }],
            canSkipThinking: () => false,
            async send(source, p, _budget, _timeout, _messages, options) {
                calls.push({ source, ...p });
                const reply = send ? await send(options) : raw;
                const truncation = detectTruncation(reply, p.prompt, finishReason);
                if (truncation.truncated) options.onTruncated(truncation);
                return reply;
            },
        },
    };
    const { state, onClick, onChange, onInput, requestEvidenceReview, loreDestination, readLoreSnapshot, stageLoreMerge, weave, generateLore, stashDraft } = runInNewContext(script, ctx);
    // Register the extension’s real event listeners without mounting unrelated host UI.
    ctx.mountSettings = ctx.registerSlashCommand = ctx.checkForNewVersion = () => {};
    ctx.mountMenu = () => true;
    boot();
    if (!draft) Object.assign(state, { mode: 'evolve', target: 'active', sections: { ...seed } });
    const click = act => onClick({ target: { closest: () => ({ dataset: { act } }) } });
    const review = kind => {
        state.evolveKind = kind === 'evolve' ? 'adjust' : 'grow';
        return requestEvidenceReview(kind);
    };
    const change = (field, value) => onChange({ target: { dataset: { field }, value, checked: Boolean(value) } });
    const emit = event => listeners.get(event)();
    const input = (field, value) => onInput({ target: { dataset: { field }, value } });
    return { ctx, state, click, review, calls, overlay, change, emit, input, requests, writes, bookReads, persisted, effects, avatarsCreated, store, loreDestination, readLoreSnapshot, stageLoreMerge, weave, generateLore, stashDraft };
}

test('#44: a legacy draft remembers an automatic Thai call name across later Weave and Lore requests', async () => {
    const replies = [
        '@@CALL_NAME | แอสทริด\n' + block('VOICE', '[[user]]พูดตรง'),
        '@@ENTRY | งานวิจัย | ศูนย์วิจัย\n[[user]]ทำงานกับ[[char]]ที่ศูนย์วิจัย',
        block('LOOK', '[[user]]สวมเสื้อกาวน์'),
    ];
    const app = harness({ draft: { name: 'Astrid Brandt', notes: 'นักวิจัย', loreOn: true }, send: () => replies.shift() });
    assert.equal(app.state.callName, '');
    app.change('lang', 'th');
    assert.match(app.overlay.innerHTML, /data-pw-thai-name\s*>\s*<span[^>]*>In-story call name \(Thai\)/);
    assert.match(app.overlay.innerHTML, /In external prompts and lorebooks, \{\{user\}\} still expands/);

    await app.weave(['voice']);
    assert.equal(app.state.sections.voice, 'แอสทริดพูดตรง');
    await app.generateLore();
    assert.match(app.calls[1].prompt, /Use exactly "แอสทริด"/);
    assert.equal(app.state.loreProposals[0].content, 'แอสทริดทำงานกับ{{char}}ที่ศูนย์วิจัย');

    app.input('callName', 'แอสตรีด');
    await app.weave(['look']);
    assert.equal(app.state.sections.look, 'แอสตรีดสวมเสื้อกาวน์');
    app.stashDraft();
    const restored = harness({ draft: JSON.parse(app.store.get('persona_weaver_draft')) });
    assert.equal(restored.state.callName, 'แอสตรีด');
    assert.equal(restored.state.autoCallName.value, 'แอสทริด');
    assert.equal(restored.state.name, 'Astrid Brandt');
    restored.change('lang', 'en');
    assert.match(restored.overlay.innerHTML, /data-pw-thai-name hidden/);
});

test('#44: Create Persona preserves Latin name boundaries and keeps user macros', async () => {
    const app = harness({
        draft: { target: 'new', name: 'Astrid Brandt', charSel: 'umbra.png', sections: {
            core: 'ชื่อเต็ม Astrid Brandt เป็นนักวิจัย พบ Umbra Unit แล้วพา แอสทริด กลับ\nชื่อเรียกในเรื่อง: “แอสทริด” (Astrid) – ใช้ชื่อนี้',
            voice: 'พบ{{user}}ที่ศูนย์วิจัย',
        } },
        characters: [{ name: 'Umbra Unit', avatar: 'umbra.png' }],
    });
    app.change('lang', 'th');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(app.state.lastError, '');
    assert.equal(app.avatarsCreated.length, 1);
    const saved = await app.ctx.fetch('/api/settings/get', {}).then(response => response.json());
    const { description } = JSON.parse(saved.settings).power_user.persona_descriptions['new-avatar'];
    assert.match(description, /ชื่อเต็ม Astrid Brandt เป็นนักวิจัย พบ Umbra Unit แล้วพาแอสทริดกลับ/);
    assert.match(description, /พบ \{\{user\}\} ที่ศูนย์วิจัย/);
});

test('#44: Lorebook accepts formatted or invalid call-name metadata before a valid entry', async () => {
    for (const [candidate, expected, description] of [
        ['“แอน-มารี” (Anne-Marie)', 'แอน-มารี', 'พบแอน-มารีที่ศูนย์วิจัย'],
        ['Anne-Marie', '', 'พบ {{user}} ที่ศูนย์วิจัย'],
    ]) {
        const app = harness({
            draft: { target: 'new', name: 'Anne-Marie', notes: 'นักวิจัย', loreOn: true, sections: { core: 'ทำงานในศูนย์วิจัย' } },
            raw: `@@CALL_NAME | ${candidate}\n@@ENTRY | งานวิจัย | ศูนย์วิจัย\n@@AND_ANY | ห้องทดลอง\nพบ[[user]]ที่ศูนย์วิจัย`,
        });
        app.change('lang', 'th');
        app.click('loreGen');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(app.state.lastError, '');
        assert.equal(app.state.autoCallName?.value ?? '', expected);
        assert.equal(app.state.loreProposals[0].content, description);
        app.click('loreAdd:0');
        await confirmStepFour(app);
        app.click('save');
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(app.state.lastError, '');
        assert.equal(app.writes.length, 1);
        assert.equal(app.persisted['PW - Anne-Marie'].entries[0].content, description);
        assert.deepEqual(app.persisted['PW - Anne-Marie'].entries[0].keysecondary, ['ห้องทดลอง']);
        const saved = await app.ctx.fetch('/api/settings/get', {}).then(response => response.json());
        assert.equal(JSON.parse(saved.settings).power_user.persona_descriptions['new-avatar'].lorebook, 'PW - Anne-Marie');
    }
});

test('#44: Grow carries the automatic Thai call name into the new draft without renaming it', async () => {
    const raw = '@@CALL_NAME | แอสทริด\n'
        + block('TENSION', '[[user]]ไว้ใจให้เขาเก็บกุญแจ')
        + evidence('tension | change | m4 | The player expressly trusts him with the key')
        + block('TITLE', 'กุญแจแห่งความไว้ใจ') + summary;
    const app = harness({ draft: { name: 'Astrid Brandt', mode: 'evolve', evolveKind: 'grow', sections: seed }, raw });
    app.state.growFrom = 'draft';
    app.change('lang', 'th');
    await app.review('grow');
    assert.equal(app.state.grow.proposals.tension.text, 'แอสทริดไว้ใจให้เขาเก็บกุญแจ');
    app.click('growSelect:tension');
    app.click('growOpen');
    assert.equal(app.state.sections.tension, 'แอสทริดไว้ใจให้เขาเก็บกุญแจ');
    assert.equal(app.state.autoCallName.value, 'แอสทริด');
    assert.equal(app.state.name, 'Astrid Brandt');
});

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
    assert.equal(app.state.lastRaw, '');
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

test('overflow locks Change and Pattern while Moment shows the evidence warning', async () => {
    for (const level of ['change', 'pattern', 'moment']) {
        const raw = block('TENSION', 'one\ntwo\nthree\nfour\nfive')
            + evidence(`tension | ${level} | m2,m3 | Key`) + summary;
        const app = harness({ raw });
        await app.review('evolve');
        const proposal = app.state.evolve.proposals.tension;
        assert.equal(proposal.acceptable, false);
        assert.equal(proposal.batchEligible, false);
        assert.equal(proposal.overflow, level !== 'moment');
        assert.match(app.overlay.innerHTML, level === 'moment' ? /needs stronger/ : /exceeds the layer/);
        app.click('evolveSelect:tension');
        app.click('evolveSelect:all');
        assert.ok(!app.state.evolve.selected.tension);
        app.click('evolveApply');
        assert.deepEqual({ ...app.state.sections }, seed);
        assert.equal(app.state.history.length, 0);
    }
});

test('chat, persona and settings changes immediately render stale review alerts', async () => {
    for (const [kind, change] of [
        ['evolve', app => app.emit('chat')],
        ['grow', app => app.emit('persona')],
        ['evolve', app => app.change('msgCount', '85')],
        ['grow', app => app.change('growSize', 'lean')],
        ['grow', app => { app.state.mode = 'mine'; app.emit('cadence:preflight_saved'); }],
    ]) {
        const app = harness();
        await app.review(kind);
        assert.ok(app.state[kind]);
        change(app);
        assert.equal(app.state[kind], null);
        assert.match(app.overlay.innerHTML, /role="alert".*out of date/);
    }
});

test('Evolve and Grow retain current raw proposals, no-change and conflict replies', async () => {
    const proposal = block('TENSION', 'Loan') + evidence('tension | change | m2 | Key') + summary;
    for (const kind of ['evolve', 'grow']) {
        for (const raw of [proposal, summary, '<<CONFLICT>>Mismatch']) {
            const app = harness({ raw });
            await app.review(kind);
            assert.equal(app.state.lastRaw, raw);
            assert.match(app.overlay.innerHTML, /class="pw-raw"/);
            if (raw.includes('CONFLICT')) {
                assert.match(app.state.lastError, /clashes/);
                assert.equal(app.state[kind], null);
            } else assert.ok(app.state[kind]);
        }
    }
});

test('a clean confirmed retry discards the previous attempt’s truncation flag', async () => {
    const app = harness({ send(options) {
        if (app.calls.length === 1) {
            options.onTruncated();
            throw new ThinkingOnly('retry', 1);
        }
        return summary;
    } });
    await app.review('evolve');
    assert.equal(app.calls.length, 2);
    assert.equal(app.state.lastError, '');
    assert.ok(app.state.evolve);
    assert.equal(app.state.lastRaw, summary);
});

test('a stale conflict from the Evolve button never reaches Raw output', async () => {
    const app = harness({ send() {
        app.ctx.user_avatar = 'avatar-b';
        return '<<CONFLICT>>Old persona';
    } });
    app.click('evolveRun');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.calls.length, 1);
    assert.equal(app.state.lastRaw, '');
    assert.match(app.overlay.innerHTML, /out of date/);
    assert.doesNotMatch(app.overlay.innerHTML, /Old persona/);
});

test('B01: Step 4 restores old keys and accepts legacy replies from notes alone', async () => {
    const draft = {
        loreOn: true, notes: 'The guild keeps a ledger.',
        lore: [{ title: '<Guild>', keysText: 'Ledger, ', content: '' }],
    };
    const app = harness({ draft, raw: '@@ENTRY | Guild | ledger, guild\nThey copy ledgers.' });
    app.click('tab:weave');
    assert.deepEqual(app.state.lore[0].primary, ['Ledger']);
    assert.equal(app.state.lore[0].logic, 'primary');
    assert.match(app.overlay.innerHTML, /value="&lt;Guild&gt;"/);
    assert.match(app.overlay.innerHTML, /value="Ledger, "/);
    app.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.calls.length, 1);
    assert.match(app.calls[0].prompt, /The guild keeps a ledger/);
    assert.equal(app.state.lastError, '');
    assert.deepEqual(app.state.lore[0].primary, ['Ledger']);
    assert.deepEqual(app.state.loreProposals[0].primary, ['ledger', 'guild']);
    assert.match(app.overlay.innerHTML, /data-act="loreAdd:0"/);
    app.click('loreAdd:0');
    assert.deepEqual(app.state.lore[1].primary, ['ledger', 'guild']);
    assert.equal(app.state.loreProposals.length, 0);
    assert.deepEqual({ ...app.state.sections }, core.emptySections());
    app.click('undo');
    assert.match(app.overlay.innerHTML, /value="Ledger, "/);
    assert.equal(app.state.lore.length, 1);
    assert.equal(app.state.loreProposals.length, 1);
    assert.deepEqual(app.writes, []);

    const none = harness({ draft: { ...draft, loreProposals: [{ title: 'Prior proposal', primary: ['guild'], content: 'Text' }] }, raw: '@@NONE' });
    none.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(none.calls.length, 1);
    assert.equal(none.state.lastError, '');
    assert.equal(none.state.lore[0].primaryText, 'Ledger, ');
    assert.equal(none.state.loreProposals[0].title, 'Prior proposal');
    assert.deepEqual(none.writes, []);

    const ready = harness({ activeLorebook: '', draft: { ...draft, target: 'active', sections: { ...seed },
        lore: [{ title: ' Guild ', keysText: ' Ledger, ledger, vault, ', content: ' They copy ledgers. ' }],
    } });
    ready.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ready.state.lastError, '');
    assert.equal(ready.writes[0].book, 'PW - Mira');
    const entry = ready.writes[0].data.entries[0];
    assert.deepEqual(entry.key, ['Ledger', 'vault']);
    assert.equal(entry.comment, 'Guild');
    assert.equal(entry.content, 'They copy ledgers.');
    assert.equal(entry.order, 100);
    assert.equal(entry.selective, false);
});

test('B02: Step 4 keeps secondary keys and unfinished edits across Undo and refresh', async () => {
    const conditional = {
        title: 'Guild', primary: ['ledger'], secondary: ['vault'], logic: 'and_any', content: 'A secret ledger.',
    };
    const draft = { name: 'Mira', loreOn: true, sections: { ...seed }, lore: [{ ...conditional, title: 'Remove me' }, conditional] };
    const app = harness({ draft });
    app.click('loreRemove:0');
    const saved = app.state.history.at(-1).lore[1];
    assert.notEqual(app.state.lore[0].primary, saved.primary);
    assert.notEqual(app.state.lore[0].secondary, saved.secondary);
    app.input('lore:0:keys', 'ink, ink, ');
    app.click('undo');
    assert.deepEqual(app.state.lore[1], conditional);

    app.input('lore:1:keys', 'Ledger, ');
    app.click('reloadNew');
    await new Promise(resolve => setImmediate(resolve));
    for (const file of ['lore-plan.js', 'lore-ui.js']) {
        const request = app.requests.find(({ url }) => url.pathname.endsWith('/' + file));
        assert.equal(request?.options.cache, 'reload');
    }
    const restored = harness({ draft: JSON.parse(app.store.get('persona_weaver_draft')) });
    const entry = restored.state.lore[1];
    assert.deepEqual({ ...entry, primary: [...entry.primary], secondary: [...entry.secondary] }, {
        ...conditional, primary: ['Ledger'], primaryText: 'Ledger, ',
    });
    assert.deepEqual(restored.writes, []);
    restored.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(restored.state.lastError, /Review and confirm/);
    assert.deepEqual(restored.writes, []);
});

test('B03: Expand displays both key groups before the user adds one proposal', async () => {
    const raw = [
        '```text', '@@ENTRY | <Guild> | Ledger, ledger, guild', '@@AND_ANY | vault',
        'The original ledger is kept in the vault.', '', '@@ENTRY | Shop | shop',
        'The shop keeps a copy.', '```',
    ].join('\r\n');
    const app = harness({ draft: { loreOn: true, notes: 'The guild keeps a ledger.' }, raw });
    app.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.calls.length, 1);
    assert.equal(app.state.lastError, '');
    assert.equal(app.state.lore.length, 0);
    assert.deepEqual({ ...app.state.loreProposals[0] }, {
        title: '<Guild>', primary: ['Ledger', 'guild'], secondary: ['vault'],
        logic: 'and_any', content: 'The original ledger is kept in the vault.',
    });
    assert.equal(app.state.loreProposals[1].logic, 'primary');
    assert.match(app.overlay.innerHTML, /&lt;Guild&gt;/);
    assert.match(app.overlay.innerHTML, /at least one secondary key/);
    assert.match(app.overlay.innerHTML, /data-field="loreProposal:0:secondary" value="vault"/);
    app.click('loreAdd:0');
    assert.equal(app.state.lore[0].logic, 'and_any');
    assert.equal(app.state.loreProposals[0].title, 'Shop');
    assert.deepEqual({ ...app.state.sections }, core.emptySections());
    assert.deepEqual(app.writes, []);
});

test('B03: invalid or truncated replies keep existing drafts and proposals and show escaped raw output', async () => {
    const valid = '@@ENTRY | <Guild> | ledger\nThey copy ledgers.';
    const draft = { loreOn: true, notes: 'Guild ledger.',
        lore: [{ title: 'Edited', primary: ['draft'], content: 'My edits' }],
        loreProposals: [{ title: 'Proposed earlier', primary: ['older'], content: 'Older proposal' }],
    };
    for (const [raw, finishReason] of [
        [valid + '\n@@NONE'],
        [valid + '\n@@AND_ANY | late'],
        [valid + '\n@@UNKNOWN | unexpected'],
        [valid + '\n@@ENTRY | | vault\nNo title.'],
        [valid + '\n@@ENTRY | Empty | vault'],
        [valid + '\n@@ENTRY | Extra | vault\n@@AND_ANY | '],
        [valid + '\n@@ENTRY | Extra | vault\n@@AND_ANY | gate\n@@AND_ANY | door\nDuplicate.'],
        ['@@ENTRY | <Guild> | /ledger/i\nRegex is not a literal.'],
        ['```text\n' + valid],
        [valid, 'MAX_TOKENS'],
        ['@@ENTRY | <Guild> | a,b,c,d,e,f,g,h,i\nNo silent clipping.'],
    ]) {
        const app = harness({ draft, raw, finishReason });
        app.click('loreGen');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(app.calls.length, 1);
        assert.equal(app.state.lastRaw, raw);
        assert.ok(app.state.lastError, raw);
        assert.equal(app.state.lore[0].content, 'My edits');
        assert.equal(app.state.loreProposals[0].title, 'Proposed earlier');
        assert.match(app.overlay.innerHTML, /&lt;Guild&gt;/);
        assert.doesNotMatch(app.overlay.innerHTML, /<Guild>/);
        assert.deepEqual(app.writes, []);
    }
});

test('Expand cancels before sending and never retries a thinking-only result', async () => {
    const draft = { loreOn: true, notes: 'The guild keeps a ledger.',
        lore: [{ title: 'Original', primary: ['ledger'], content: 'My edits' }],
    };
    const cancelled = harness({ draft, choice: 'cancel' });
    const thinking = harness({ draft, send() { throw new ThinkingOnly('No answer', 1); } });
    for (const app of [cancelled, thinking]) {
        app.click('loreGen');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(app.calls.length, app === cancelled ? 0 : 1);
        assert.equal(app.state.lore[0].content, 'My edits');
        assert.deepEqual(app.writes, []);
    }
});

test('K05: Expand derives or overrides the key language without sending the sample or changing content language', async () => {
    const options = {
        draft: { loreOn: true, notes: 'The guild keeps a ledger.', charSel: '@current' },
        characters: [{ avatar: 'ren.png', name: 'Ren', description: 'An English speaker who lives in Valentine Manor.' }],
        this_chid: 0,
        chat: [{ is_user: true, mes: 'ข้าฝากกุญแจไว้กับท่านที่บ้านหลังเก่า' }],
        raw: '@@ENTRY | Manor | Valentine, valentine\nThe guild meets here.',
    };
    const auto = harness(options);
    const autoThaiOption = /<option value="auto"\s*(?:selected)?>Auto \(Thai\)<\/option>/;
    auto.click('tab:weave');
    assert.match(auto.overlay.innerHTML, autoThaiOption);
    auto.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(auto.calls[0].prompt, /trigger keys in Thai\./);
    assert.match(auto.calls[0].systemPrompt, /English/);
    assert.doesNotMatch(auto.calls[0].prompt, /ข้าฝากกุญแจ/);
    assert.deepEqual(auto.state.loreProposals[0].primary, ['Valentine']);

    auto.change('keywordLanguage', 'en');
    assert.match(auto.overlay.innerHTML, autoThaiOption);

    const both = harness(options);
    both.change('keywordLanguage', 'th-en');
    assert.match(both.overlay.innerHTML, autoThaiOption);
    both.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(both.calls[0].prompt, /trigger keys in Thai \+ English\./);

    const otherBot = harness({
        ...options,
        draft: { ...options.draft, charSel: 'kae.png' },
        characters: [...options.characters, { avatar: 'kae.png', name: 'Kae', description: 'An author who keeps the ledger.' }],
    });
    otherBot.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(otherBot.calls[0].prompt, /trigger keys in English\./);

    const custom = harness(options);
    custom.change('keywordLanguage', 'custom');
    assert.match(custom.overlay.innerHTML, autoThaiOption);
    custom.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(custom.calls.length, 0);
    assert.match(custom.state.lastError, /Enter a language name or code/);
    custom.input('customKeywordLanguage', 'es-419');
    custom.click('loreGen');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(custom.calls[0].prompt, /trigger keys in es-419\./);
    assert.match(custom.overlay.innerHTML, autoThaiOption);
});

test('K04/K06: Step 4 updates warnings as keys are edited and blocks invalid proposals', () => {
    const draft = { name: 'มาลี', loreOn: true, notes: 'เขาพยายามอีกครั้ง',
        loreProposals: [
            { title: 'Medicine', primary: ['มาลี', 'ยา'], secondary: [], logic: 'and_any', content: 'A note.' },
        ],
    };
    const app = harness({ draft });
    app.click('tab:weave');
    assert.match(app.overlay.innerHTML, /Enter at least one secondary key/);
    assert.match(app.overlay.innerHTML, /“มาลี” is a speaker name/);
    assert.match(app.overlay.innerHTML, /“ยา” is part of “พยายาม”/);
    assert.match(app.overlay.innerHTML, /data-act="loreAdd:0" disabled/);
    app.click('loreAdd:0');
    assert.equal(app.state.lore.length, 0);

    const button = { disabled: true };
    const pane = {
        dataset: { loreCheck: 'loreProposal:0' },
        closest: () => ({ querySelector: () => button }),
    };
    app.ctx.document.querySelectorAll = selector => selector.includes('[data-lore-check]') ? [pane] : [];
    const rendered = app.overlay.innerHTML;
    app.input('loreProposal:0:secondary', 'ยา, ');
    assert.equal(app.overlay.innerHTML, rendered);
    assert.match(pane.innerHTML, /“ยา” is in both groups/);
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, 'Add to draft with warnings');

    app.change('loreProposal:0:logic', 'primary');
    assert.match(app.overlay.innerHTML, /Clear the secondary keys/);
    assert.match(app.overlay.innerHTML, /value="ยา, "/);
    app.click('loreAdd:0');
    assert.equal(app.state.lore.length, 0);
    app.input('loreProposal:0:secondary', '');
    app.click('loreAdd:0');
    assert.deepEqual(app.state.lore[0].primary, ['มาลี', 'ยา']);
    assert.deepEqual(app.state.lore[0].secondary, []);
    assert.deepEqual(app.calls, []);
    assert.deepEqual(app.bookReads, []);
    assert.deepEqual(app.writes, []);
});

test('K06: check the target lorebook on request and protect its existing regex entries', async () => {
    const regex = { comment: 'Existing regex', key: ['/ledger/i'], keysecondary: [] };
    const worldBooks = {
        'PW - Mira': { entries: { 42: regex, 43: { comment: 'The old ledger', key: ['ledger'] } } },
        'Unrelated book': { entries: { 0: { comment: 'No access needed', key: ['ledger'] } } },
    };
    const draft = { name: 'Mira', target: 'active', loreOn: true, sections: seed,
        lore: [{ title: 'Existing regex', primary: ['ledger'], content: 'An overwrite would lose its regex.' }],
    };
    const app = harness({ draft, worldBooks, activeLorebook: 'PW - Mira' });
    app.click('tab:weave');
    assert.deepEqual(app.bookReads, []);
    app.click('loreCheckBook');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(app.bookReads, ['PW - Mira']);
    assert.match(app.overlay.innerHTML, /“ledger” also appears in The old ledger/);
    assert.doesNotMatch(app.overlay.innerHTML, /No access needed/);
    assert.deepEqual(app.writes, []);

    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /existing lore entry may match/);
    assert.deepEqual(app.writes, []);
    assert.deepEqual(regex.key, ['/ledger/i']);

    app.input('lore:0:title', 'New entry');
    app.input('lore:0:keys', 'a,b,c,d,e,f,g,h,i');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /eight keys or fewer/);
    assert.equal(app.state.lore[0].primary.length, 9);
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.calls, []);
});

const linkedLorebook = 'บันทึกของมาลี';
const manualLore = {
    entries: {
        7: { uid: 7, comment: 'The offer', content: 'Original account.', key: ['wedding', 'hand-added'], order: 251,
            position: 4, depth: 2, sticky: 3, caseSensitive: true, probability: 45, constant: true, custom: { keep: ['yes'] } },
        9: { uid: 9, comment: 'The offer', content: 'A different account.', key: ['old house'], disable: true },
    },
    customBookSetting: true,
};
const loreEdit = { title: 'The offer', content: 'Updated account.', primary: ['wedding', 'debt'], secondary: [], logic: 'primary' };

test('S01/S02: Save uses the avatar binding and the planner requires an explicit book and UID to update', async () => {
    const otherBook = 'Another Mira book';
    const app = harness({
        activeLorebook: linkedLorebook, otherLorebook: otherBook,
        worldBooks: { [linkedLorebook]: manualLore, [otherBook]: { entries: {} } },
        draft: { target: 'active', loreOn: true, sections: seed, lore: [loreEdit] },
    });
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(app.bookReads, [linkedLorebook]);
    assert.deepEqual(app.writes, []);
    assert.match(app.state.lastError, /existing lore entry may match/);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-b'].lorebook, otherBook);

    const snapshot = await app.readLoreSnapshot(app.loreDestination());
    const candidates = lorePlan.planLoreMerge(snapshot, [loreEdit]).operations[0].candidates;
    assert.deepEqual(candidates.map(({ uid, disabled }) => [uid, disabled]), [['7', false], ['9', true]]);
    const invalid = lorePlan.planLoreMerge(snapshot, [loreEdit], [
        { action: 'update', book: otherBook, uid: 7, fields: ['content'] },
    ]);
    assert.equal(invalid.operations[0].action, 'conflict');
    assert.throws(() => app.stageLoreMerge(snapshot, invalid), /existing lore entry may match/);

    const approve = [{ action: 'update', book: linkedLorebook, uid: 7, fields: ['content'] }];
    const plan = lorePlan.planLoreMerge(snapshot, [loreEdit], approve);
    assert.deepEqual(plan.operations[0].diff, [{ field: 'content', before: 'Original account.', after: 'Updated account.' }]);
    const staged = app.stageLoreMerge(snapshot, plan);
    assert.deepEqual(staged, { ...manualLore, entries: { ...manualLore.entries, 7: { ...manualLore.entries[7], content: 'Updated account.' } } });
    assert.deepEqual(snapshot.data, manualLore);
    assert.equal(lorePlan.planLoreMerge({ ...snapshot, data: staged }, [loreEdit], approve).operations[0].action, 'skip');
    assert.deepEqual(app.writes, []);
});

test('S03: Grow uses an unused stage name and preserves the source binding when no lore changes', async () => {
    const base = 'PW - Mira (New stage)';
    const branch = { title: 'New stage', lorebook: linkedLorebook, fromAvatar: 'avatar-a' };
    const worldBooks = {
        [linkedLorebook]: manualLore,
        [base]: { entries: {} },
        [base + ' 2']: { entries: {} },
    };
    const draft = { target: 'new', name: 'Mira', branch, loreOn: true, sections: seed };
    const noChanges = harness({ draft, worldBooks });
    noChanges.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(noChanges.state.lastError, '');
    assert.deepEqual(noChanges.bookReads, []);
    assert.deepEqual(noChanges.writes, []);
    assert.equal(noChanges.ctx.power_user.persona_descriptions['new-avatar'].lorebook, linkedLorebook);

    const changes = harness({ draft: {
        ...draft, lore: [{ title: 'A new journey', primary: ['river ferry'], content: 'They crossed the river by ferry on the first night.' }],
    }, worldBooks });
    changes.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(changes.state.lastError, '');
    assert.deepEqual(changes.bookReads, [linkedLorebook, base + ' 3']);
    assert.equal(changes.writes[0].book, base + ' 3');
    assert.deepEqual(changes.writes[0].data.entries[7], manualLore.entries[7]);
    assert.deepEqual(changes.writes[0].data.entries[9], manualLore.entries[9]);
    assert.equal(changes.writes[0].data.entries[0].comment, 'A new journey');
    assert.equal(changes.ctx.power_user.persona_descriptions['new-avatar'].lorebook, base + ' 3');
    assert.equal(Object.hasOwn(manualLore.entries, 0), false);
});

test('S03/S05: Save stops on shared or missing lorebooks before writing or switching links', async () => {
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [loreEdit] };
    const shared = harness({ draft, activeLorebook: linkedLorebook, otherLorebook: linkedLorebook,
        worldBooks: { [linkedLorebook]: manualLore },
    });
    shared.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(shared.state.lastError, /is shared/);
    assert.match(shared.overlay.innerHTML, /บันทึกของมาลี 2/);
    assert.deepEqual(shared.writes, []);
    assert.equal(shared.ctx.power_user.persona_descriptions['avatar-a'].lorebook, linkedLorebook);
    assert.equal(shared.ctx.power_user.persona_descriptions['avatar-b'].lorebook, linkedLorebook);

    for (const target of [
        draft,
        { ...draft, target: 'new', name: 'Mira', branch: { title: 'Next', lorebook: linkedLorebook } },
    ]) {
        const app = harness({ draft: target, activeLorebook: linkedLorebook });
        app.click('save');
        await new Promise(resolve => setImmediate(resolve));
        assert.match(app.state.lastError, /Could not read/);
        assert.deepEqual(app.bookReads, [linkedLorebook]);
        assert.deepEqual(app.writes, []);
        assert.equal(app.state.lore.length, 1);
        assert.equal(app.ctx.power_user.persona_descriptions['new-avatar'], undefined);
    }
});

test('S04: stage primary and AND ANY entries with host UIDs and explicitly enable a disabled entry', async () => {
    const app = harness({ activeLorebook: linkedLorebook, worldBooks: { [linkedLorebook]: manualLore } });
    const snapshot = await app.readLoreSnapshot(app.loreDestination());
    const next = [
        { title: 'Ferry', content: 'The first ferry sets out in the morning.', primary: ['ferry crossing'], secondary: [], logic: 'primary' },
        { title: 'Weather', content: 'The pass floods during a storm.', primary: ['mountain pass'], secondary: ['storm'], logic: 'and_any', priority: 'high' },
        loreEdit,
    ];
    const plan = lorePlan.planLoreMerge(snapshot, next, [
        undefined, undefined, { action: 'update', book: linkedLorebook, uid: 9, fields: ['disabled'], disabled: false },
    ]);
    const staged = app.stageLoreMerge(snapshot, plan);
    const { 0: primary, 1: conditional, 9: enabled } = staged.entries;
    assert.deepEqual(primary.key, ['ferry crossing']);
    assert.deepEqual(primary.keysecondary, []);
    assert.equal(primary.selective, false);
    assert.equal(primary.order, 100);
    assert.deepEqual(conditional.key, ['mountain pass']);
    assert.deepEqual(conditional.keysecondary, ['storm']);
    assert.equal(conditional.selective, true);
    assert.equal(conditional.selectiveLogic, 0);
    assert.equal(conditional.order, 110);
    assert.equal(conditional.excludeRecursion, true);
    assert.equal(conditional.preventRecursion, true);
    assert.equal(conditional.probability, 100);
    assert.equal(conditional.constant, false);
    assert.deepEqual(enabled, { ...manualLore.entries[9], disable: false });
    assert.equal(snapshot.data.entries[9].disable, true);
    assert.deepEqual(app.writes, []);
});

test('Save shows key-validation errors before reading a new or shared lorebook', async () => {
    for (const shared of [false, true]) {
        for (const [primary, pattern] of [
            [[], /Enter at least one primary key/],
            [['/ledger/i'], /Use a literal phrase/],
            [['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], /eight keys or fewer/],
        ]) {
            const draft = { target: 'active', loreOn: true, sections: seed,
                lore: [{ ...loreEdit, primary }] };
            const app = harness(shared ? {
                draft, activeLorebook: linkedLorebook, otherLorebook: linkedLorebook,
                worldBooks: { [linkedLorebook]: manualLore },
            } : { draft, activeLorebook: '' });
            app.click('save');
            await new Promise(resolve => setImmediate(resolve));
            assert.match(app.state.lastError, pattern);
            assert.deepEqual(app.bookReads, []);
            assert.deepEqual(app.writes, []);
        }
    }
});

test('PW-12E/S01: Step 4 reviews explicit UID changes and Undo only resets the draft', async () => {
    const app = harness({
        activeLorebook: linkedLorebook, worldBooks: { [linkedLorebook]: manualLore },
        draft: { target: 'active', loreOn: true, sections: seed, lore: [loreEdit] },
    });
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.overlay.innerHTML, /Persona: Mira/);
    assert.match(app.overlay.innerHTML, /Destination lorebook: บันทึกของมาลี/);
    assert.match(app.overlay.innerHTML, /UID 9 · The offer · Disabled/);
    assert.match(app.overlay.innerHTML, /Needs review 1/);
    app.click('loreReviewConfirm');
    assert.equal(app.state.loreReview.signature, '');

    app.change('loreResolution:0:action', 'uid:7');
    assert.match(app.overlay.innerHTML, /Choose which fields to update/);
    app.change('loreResolution:0:field:content', true);
    app.change('loreResolution:0:removePrimary:1', true);
    assert.match(app.overlay.innerHTML, /Before: Original account/);
    assert.match(app.overlay.innerHTML, /After: Updated account/);
    assert.match(app.overlay.innerHTML, /Keys removed: hand-added/);
    assert.match(app.overlay.innerHTML, /Keys added: None/);
    assert.match(app.overlay.innerHTML, /Update 1/);
    app.click('loreReviewConfirm');
    assert.match(app.overlay.innerHTML, /Review confirmed in this draft/);
    assert.deepEqual(app.bookReads, [linkedLorebook]);
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.calls, []);

    app.click('loreRemove:0');
    app.click('undo');
    assert.equal(app.state.lore[0].title, 'The offer');
    assert.equal(app.state.loreReview.signature, '');
    assert.deepEqual(app.writes, []);

    app.change('loreResolution:0:action', 'uid:7');
    app.change('loreResolution:0:field:content', true);
    app.change('loreResolution:0:removePrimary:1', true);
    app.click('loreReviewConfirm');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.lastError, '');
    assert.equal(app.persisted[linkedLorebook].entries[7].content, 'Updated account.');
    assert.deepEqual(app.persisted[linkedLorebook].entries[7].key, ['wedding']);
    assert.equal(app.persisted[linkedLorebook].entries[7].order, 251);
    assert.deepEqual(app.persisted[linkedLorebook].entries[9], manualLore.entries[9]);
    assert.equal(app.writes.length, 1);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.lastError, '');
    assert.equal(app.writes.length, 1);
});

test('PW-12E/B05: explicitly skip an invalid row and preserve unedited plain Persona text', async () => {
    const app = harness({
        activeLorebook: '',
        draft: { target: 'active', loreOn: true, lore: [
            { ...loreEdit, title: 'Incomplete', primary: [] },
            { ...loreEdit, title: 'An accepted entry', primary: ['ledger'] },
        ] },
    });
    const original = '  I run the shop.\r\n\r\nTrade stays in the family.  ';
    app.ctx.power_user.persona_description = original;
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.overlay.innerHTML, /Add 1 · Update 0 · Skip 0 · Needs review 1/);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /Review and confirm/);
    assert.deepEqual(app.writes, []);
    app.change('loreResolution:0:action', 'skip');
    assert.match(app.overlay.innerHTML, /Add 1 · Update 0 · Skip 1 · Needs review 0/);
    app.click('loreReviewConfirm');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.lastError, '');
    assert.equal(app.writes[0].data.entries[0].comment, 'An accepted entry');
    assert.equal(Object.keys(app.writes[0].data.entries).length, 1);
    assert.equal(app.ctx.power_user.persona_description, original);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].description, original);
    assert.equal(app.state.lore[0].title, 'Incomplete');

    // Turning Lorebook off still lets the author explicitly edit and save the Persona.
    app.change('loreOn', false);
    app.input('sec:core', 'I moved the shop.');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.ctx.power_user.persona_description, core.assemblePersona({ core: 'I moved the shop.' }, 'en'));
    assert.equal(app.writes.length, 1);
});

test('PW-12E/B04: selecting a shared-book copy is explicit and changing it clears confirmation', async () => {
    const app = harness({
        activeLorebook: linkedLorebook, otherLorebook: linkedLorebook, worldBooks: { [linkedLorebook]: manualLore },
        draft: { target: 'active', loreOn: true, sections: seed, lore: [
            { title: 'The ferry', primary: ['river crossing'], content: 'Travelers take the morning ferry.' },
        ] },
    });
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.overlay.innerHTML, /Choose a lorebook/);
    assert.match(app.overlay.innerHTML, /Use a copy: บันทึกของมาลี 2/);
    app.click('loreReviewConfirm');
    assert.equal(app.state.loreReview.signature, '');

    app.change('loreSharedChoice', 'copy');
    await new Promise(resolve => setImmediate(resolve));
    app.click('loreReviewConfirm');
    assert.match(app.overlay.innerHTML, /Review confirmed in this draft/);
    assert.equal(app.state.loreReview.snapshot.book, linkedLorebook + ' 2');
    app.change('loreSharedChoice', 'update-shared');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.loreReview.snapshot.book, linkedLorebook);
    assert.equal(app.state.loreReview.signature, '');
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.calls, []);
});

test('PW-12E: edits and persona switches invalidate an earlier review', async () => {
    const app = harness({ activeLorebook: '', draft: { target: 'active', loreOn: true, sections: seed, lore: [loreEdit] } });
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    app.click('loreReviewConfirm');
    assert.ok(app.state.loreReview.signature);

    app.input('lore:0:content', 'An edited account.');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /Review and confirm/);
    assert.deepEqual(app.writes, []);
    app.click('loreReviewConfirm');
    app.ctx.user_avatar = 'avatar-b';
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /Review and confirm/);
    assert.deepEqual(app.writes, []);
});

test('PW-12E: Step 4 shows a diff when only the secondary-key operator changes', async () => {
    const app = harness({
        activeLorebook: linkedLorebook,
        worldBooks: { [linkedLorebook]: { entries: {
            7: { ...manualLore.entries[7], keysecondary: ['debt'], selective: true, selectiveLogic: 1 },
        } } },
        draft: { target: 'active', loreOn: true, sections: seed, lore: [
            { ...loreEdit, secondary: ['debt'], logic: 'and_any' },
        ] },
    });
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    app.change('loreResolution:0:action', 'uid:7');
    app.change('loreResolution:0:field:logic', true);

    assert.match(app.overlay.innerHTML, /class="pw-lore-diff"[\s\S]*?Before: NOT ALL[\s\S]*?After: AND ANY/);
    assert.match(app.overlay.innerHTML, /Update 1/);
    assert.deepEqual(app.writes, []);
});

test('PW-12E: Step 4 ignores blank existing keys in removal controls and events', async () => {
    const app = harness({
        activeLorebook: linkedLorebook,
        worldBooks: { [linkedLorebook]: { entries: {
            7: { ...manualLore.entries[7], key: ['', 'wedding', '   '], keysecondary: ['  ', 'debt', ''] },
        } } },
        draft: { target: 'active', loreOn: true, sections: seed, lore: [loreEdit] },
    });
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    app.change('loreResolution:0:action', 'uid:7');

    for (const group of ['removePrimary', 'removeSecondary']) {
        assert.match(app.overlay.innerHTML, new RegExp(`data-field="loreResolution:0:${group}:1"`));
        for (const index of [0, 2]) {
            assert.doesNotMatch(app.overlay.innerHTML, new RegExp(`data-field="loreResolution:0:${group}:${index}"`));
        }
    }
    for (const group of ['removePrimary', 'removeSecondary']) {
        for (const index of [0, 2]) app.change(`loreResolution:0:${group}:${index}`, true);
        assert.equal(Object.hasOwn(app.state.loreReview.resolutions[0], group), false);
    }

    assert.match(app.overlay.innerHTML, /Add 0 · Update 0 · Skip 0 · Needs review 1/);
    app.click('loreReviewConfirm');
    assert.equal(app.state.loreReview.signature, '');
    assert.deepEqual(app.writes, []);
});

async function confirmStepFour(app) {
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    app.click('loreReviewConfirm');
    assert.ok(app.state.loreReview.signature);
}

test('S05: a server edit after review shows a UID diff and stops before writing', async () => {
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry', primary: ['river crossing'], content: 'They travel by ferry.' },
    ] };
    const app = harness({ draft, activeLorebook: linkedLorebook, worldBooks: { [linkedLorebook]: manualLore } });
    await confirmStepFour(app);
    app.persisted[linkedLorebook].entries[7].content = 'Edited on the host.';
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(app.writes.length, 0);
    assert.equal(app.effects.includes('settings'), false);
    assert.match(app.state.lastError, /changed after review/);
    assert.match(app.overlay.innerHTML, /UID 7 · content/);
    assert.match(app.overlay.innerHTML, /Original account/);
    assert.match(app.overlay.innerHTML, /Edited on the host/);
    assert.equal(app.state.lore.length, 1);
});

test('S05: Save refuses to overwrite a new destination claimed after review', async () => {
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry', primary: ['river crossing'], content: 'They travel by ferry.' },
    ] };
    const app = harness({ draft, activeLorebook: '' });
    await confirmStepFour(app);
    app.persisted['PW - Mira'] = { entries: {} };
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /now exists/);
    assert.deepEqual(app.writes, []);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, '');
    await confirmStepFour(app);
    assert.equal(app.state.loreReview.snapshot.book, 'PW - Mira 2');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.lastError, '');
    assert.equal(app.writes[0].book, 'PW - Mira 2');
    assert.deepEqual(app.persisted['PW - Mira'], { entries: {} });
});

test('S04/S06: a timed-out write can be read back and linked without a second write', async () => {
    let finishHostWrite;
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry debt', primary: ['river crossing'], secondary: ['repayment'],
            logic: 'and_any', content: 'The ferryman lent them money.' },
    ] };
    const app = harness({ draft, activeLorebook: '', worldWrite({ book, data, persisted }) {
        persisted[book] = structuredClone(data);
        return new Promise(resolve => { finishHostWrite = resolve; });
    } });
    await confirmStepFour(app);
    app.ctx.setTimeout = setTimeout;
    app.ctx.clearTimeout = clearTimeout;
    app.ctx.extension_settings.persona_weaver.timeoutSec = 0.02;
    app.click('save');
    await new Promise(resolve => setTimeout(resolve, 60));

    assert.match(app.state.lastError, /Could not verify/);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, '');
    assert.equal(app.effects.includes('settings'), false);
    assert.equal(app.writes.length, 1);
    const pending = app.state.pendingLoreWrite;
    assert.equal(pending.inFlight, true);
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.pendingLoreWrite, pending);

    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    finishHostWrite();
    assert.equal(app.state.lastError, '');
    assert.equal(app.writes.length, 1);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, 'PW - Mira');
    const entry = app.persisted['PW - Mira'].entries[0];
    assert.deepEqual(entry.keysecondary, ['repayment']);
    assert.equal(entry.selective, true);
    assert.equal(entry.selectiveLogic, 0);
    assert.deepEqual(app.effects, ['write:PW - Mira', 'read:PW - Mira', 'refreshWorldList', 'settings']);
});

test('S06: a failed write can retry after a fresh read of the destination', async () => {
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry', primary: ['river crossing'], content: 'They travel by ferry.' },
    ] };
    const app = harness({ draft, activeLorebook: '', worldWrite({ book, data, persisted, writes }) {
        if (writes.length === 1) throw new Error('Socket closed');
        persisted[book] = structuredClone(data);
    } });

    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /Could not verify/);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, '');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(app.state.lastError, '');
    assert.equal(app.writes.length, 2);
    assert.deepEqual(Object.keys(app.persisted['PW - Mira'].entries), ['0']);
    assert.deepEqual(app.effects, [
        'write:PW - Mira', 'read:PW - Mira', 'write:PW - Mira', 'read:PW - Mira', 'refreshWorldList', 'settings',
    ]);
});

test('S04/S06: block linkage if World Info drops reviewed secondary keys', async () => {
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry debt', primary: ['river crossing'], secondary: ['repayment'],
            logic: 'and_any', content: 'The ferryman lent them money.' },
    ] };
    const app = harness({ draft, activeLorebook: '', worldWrite({ book, data, persisted }) {
        persisted[book] = structuredClone(data);
        persisted[book].entries[0].keysecondary = [];
    } });
    await confirmStepFour(app);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.match(app.state.lastError, /Could not verify/);
    assert.match(app.overlay.innerHTML, /UID 0 · keysecondary/);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, '');
    assert.equal(app.effects.includes('settings'), false);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.writes.length, 1);
    assert.equal(app.state.lore.length, 1);
});

test('S07: verify lore before creating a Persona and never repeat uncertain avatar creation', async () => {
    const draft = { target: 'new', name: 'Mira', loreOn: true, sections: seed, lore: [
        { title: 'Ferry', primary: ['river crossing'], content: 'They travel by ferry.' },
    ] };
    const app = harness({ draft, personaCreate(ctx) {
        ctx.power_user.persona_descriptions['new-avatar'] = {};
        throw new Error('Lost avatar response');
    } });
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /Lore was verified in “PW - Mira”/);
    assert.match(app.state.lastError, /Check Persona Management for the avatar/);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(app.effects, ['write:PW - Mira', 'read:PW - Mira', 'refreshWorldList', 'createPersona']);
    assert.equal(app.writes.length, 1);
    assert.equal(app.avatarsCreated.length, 1);
    assert.equal(app.ctx.power_user.persona_descriptions['new-avatar'].lorebook, undefined);
    assert.equal(app.state.lore[0].title, 'Ferry');
});

test('S08: block repeated Save and stop Persona linkage when the avatar changes during writing', async () => {
    let finish;
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry', primary: ['river crossing'], content: 'They travel by ferry.' },
    ] };
    const app = harness({ draft, activeLorebook: '', otherLorebook: 'Other book', worldBooks: { 'Other book': { entries: {} } },
        worldWrite({ book, data, persisted, writes }) {
            if (writes.length > 1) {
                persisted[book] = structuredClone(data);
                return;
            }
            return new Promise(resolve => { finish = () => { persisted[book] = structuredClone(data); resolve(); }; });
        },
    });
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.writes.length, 1);
    app.click('save');
    app.input('lore:0:content', 'Should not be edited while writing');
    app.ctx.user_avatar = 'avatar-b';
    finish();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(app.writes.length, 1);
    assert.equal(app.state.lore[0].content, 'They travel by ferry.');
    assert.match(app.state.lastError, /Lore was verified in “PW - Mira”/);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, '');
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-b'].lorebook, 'Other book');
    assert.equal(app.effects.includes('settings'), false);

    await confirmStepFour(app);
    assert.match(app.overlay.innerHTML, /earlier save targeted “PW - Mira”/);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.lastError, '');
    assert.deepEqual(app.writes.map(write => write.book), ['PW - Mira', 'Other book']);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, '');
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-b'].lorebook, 'Other book');
});

test('S07: Persona settings readback catches a silently unsuccessful save', async () => {
    let personaAttempts = 0;
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry', primary: ['river crossing'], content: 'They travel by ferry.' },
    ] };
    const app = harness({ draft, activeLorebook: '', settingsSave() {
        personaAttempts++;
        return personaAttempts > 1;
    } });

    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /Lore was verified in “PW - Mira”/);
    assert.match(app.state.lastError, /Check the persona description and lorebook link/);
    assert.equal(app.state.lore.length, 1);
    assert.equal(app.writes.length, 1);

    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.lastError, '');
    assert.equal(personaAttempts, 2);
    assert.equal(app.writes.length, 1);
    assert.equal(app.persisted['PW - Mira'].entries[0].comment, 'Ferry');
});

test('S03/S04: Save applies an approved shared-book copy and keeps the original unchanged', async () => {
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry', primary: ['river crossing'], secondary: ['repayment'],
            logic: 'and_any', content: 'They travel by ferry.' },
    ] };
    const app = harness({ draft, activeLorebook: linkedLorebook, otherLorebook: linkedLorebook,
        worldBooks: { [linkedLorebook]: manualLore },
    });
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    app.change('loreSharedChoice', 'copy');
    await new Promise(resolve => setImmediate(resolve));
    app.click('loreReviewConfirm');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(app.state.lastError, '');
    assert.equal(app.writes.length, 1);
    const copy = linkedLorebook + ' 2';
    assert.equal(app.writes[0].book, copy);
    assert.deepEqual(app.persisted[linkedLorebook], manualLore);
    assert.equal(app.persisted[copy].entries[0].selective, true);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, copy);
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-b'].lorebook, linkedLorebook);
});

test('S06: a fresh review repairs dropped keys on the persisted UID without duplicating the entry', async () => {
    const draft = { target: 'active', loreOn: true, sections: seed, lore: [
        { title: 'Ferry debt', primary: ['river crossing'], secondary: ['repayment'],
            logic: 'and_any', content: 'The ferryman lent them money.' },
    ] };
    const app = harness({
        draft, activeLorebook: linkedLorebook, worldBooks: { [linkedLorebook]: { entries: {} } },
        worldWrite({ book, data, persisted, writes }) {
            persisted[book] = structuredClone(data);
            if (writes.length === 1) persisted[book].entries[0].keysecondary = [];
        },
    });
    await confirmStepFour(app);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.state.lastError, /Could not verify/);
    app.input('lore:0:secondary', 'repayment, debt');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.writes.length, 1);

    const pending = app.state.pendingLoreWrite;
    const fetch = app.ctx.fetch;
    app.ctx.fetch = (url, options) => url === '/api/worldinfo/get'
        ? Promise.resolve({ ok: false })
        : fetch(url, options);
    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.loreReview.status, 'failed');
    assert.equal(app.state.pendingLoreWrite, pending);
    app.ctx.fetch = fetch;

    app.click('loreReview');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.overlay.innerHTML, /UID 0 · Ferry debt/);
    app.change('loreResolution:0:action', 'uid:0');
    app.change('loreResolution:0:field:secondary', true);
    app.click('loreReviewConfirm');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(app.state.lastError, '');
    assert.equal(app.writes.length, 2);
    assert.deepEqual(Object.keys(app.persisted[linkedLorebook].entries), ['0']);
    assert.deepEqual(app.persisted[linkedLorebook].entries[0].keysecondary, ['repayment', 'debt']);
});

test('S07: an uncertain creation blocks the same name but permits a distinct Persona', async () => {
    let attempts = 0;
    const app = harness({ draft: { target: 'new', name: 'Mira', sections: seed }, personaCreate(ctx) {
        if (++attempts === 1) throw new Error('Lost avatar response');
        ctx.power_user.persona_descriptions['new-avatar'] = {};
        return { pipe: 'new-avatar' };
    } });
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 1);
    assert.match(app.state.lastError, /Check Persona Management/);

    app.input('name', 'Ren');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.lastError, '');
    assert.equal(attempts, 2);

    app.input('name', '  MIRA  ');
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    assert.match(app.state.lastError, /Check Persona Management/);
});

test('S07: changing the active avatar before a new Persona save aborts before /persona-create', async () => {
    const app = harness({ draft: { target: 'new', name: 'Mira', loreOn: true, sections: seed } });
    app.click('save');
    app.ctx.user_avatar = 'avatar-b';
    await new Promise(resolve => setImmediate(resolve));

    assert.match(app.state.lastError, /persona or lorebook destination changed/i);
    assert.doesNotMatch(app.state.lastError, /Check Persona Management/);
    assert.deepEqual(app.avatarsCreated, []);
    assert.deepEqual(app.writes, []);
});

test('S04: Save recognizes an NFC book binding reported as NFD by the filesystem', async () => {
    const book = 'บันทึก Café'.normalize('NFC');
    const decomposed = book.normalize('NFD');
    assert.notEqual(book, decomposed);
    assert.equal(decomposed.normalize('NFC'), book);
    const app = harness({
        activeLorebook: book, worldBooks: { [book]: { entries: {} } },
        worldBookName: name => name.normalize('NFD'),
        draft: { target: 'active', loreOn: true, sections: seed, lore: [
            { title: 'The ferry', primary: ['river crossing'], content: 'They travel by ferry.' },
        ] },
    });
    assert.deepEqual(app.ctx.world_names, [decomposed]);
    app.click('save');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(app.state.lastError, '');
    assert.deepEqual(app.bookReads, [book, book]);
    assert.equal(app.writes[0].book, book);
    assert.equal(app.persisted[book].entries[0].comment, 'The ferry');
    assert.equal(app.ctx.power_user.persona_descriptions['avatar-a'].lorebook, book);
});

test('PW-12R: 0.10 and PW-11R drafts survive a fresh-file reload without writing Lorebook or Persona', async () => {
    // Match the session draft shape from cba7b86 (0.10) and 8be7469 (PW-11R).
    const oldDraft = {
        mode: 'weave', target: 'new', name: 'มาลี', notes: 'ขายสมุนไพรในตลาด',
        premise: 'อ่านบัญชีเก่าของร้าน', gender: 'female', pronouns: 'ข้า',
        names: [], nameInfo: null,
        sections: { ...core.emptySections(), core: 'I keep the ledger.', tension: 'ข้าต้องรักษาร้านไว้' },
        loreOn: true,
        lore: [
            { title: 'บัญชี', keysText: 'บัญชี, ledger, ', content: 'สมุดเล่มเดิมยังอยู่ที่ร้าน' },
            { title: 'Unfinished', keysText: '', content: '' },
        ],
        charSel: '', ideas: [], open: true,
        evolveKind: 'grow', growFocus: 'เปิดร้านของตนเอง',
        branch: { title: 'The new shop', fromName: 'มาลี', fromAvatar: 'avatar-a', lorebook: 'Seed book' },
    };
    for (const [version, draft, freedom] of [
        ['0.10', oldDraft, 'balanced'],
        ['PW-11R', { ...oldDraft, freedom: 'defined' }, 'defined'],
    ]) {
        const app = harness({ draft });
        app.click('tab:weave');
        assert.equal(app.state.freedom, freedom, version);
        assert.equal(app.state.notes, draft.notes, version);
        assert.equal(app.state.premise, draft.premise, version);
        assert.deepEqual({ ...app.state.sections }, draft.sections, version);
        assert.deepEqual({ ...app.state.branch }, draft.branch, version);
        assert.deepEqual(app.state.lore[0].primary, ['บัญชี', 'ledger'], version);
        assert.deepEqual(app.state.lore[0].secondary, [], version);
        assert.equal(app.state.lore[0].logic, 'primary', version);
        assert.equal(app.state.lore[0].primaryText, draft.lore[0].keysText, version);
        assert.equal(app.state.lore[1].title, 'Unfinished', version);
        assert.equal(app.state.lore[1].content, '', version);
        assert.deepEqual(app.bookReads, [], version);
        assert.deepEqual(app.writes, [], version);
        assert.deepEqual(app.avatarsCreated, [], version);
        assert.deepEqual(app.effects, [], version);

        app.click('reloadNew');
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(app.requests.map(({ url }) => url.pathname.split('/').at(-1)).sort(), [
            'api.js', 'core.js', 'diagnostics.js', 'i18n.js', 'index.js', 'lore-plan.js', 'lore-ui.js',
            'manifest.json', 'prompts.js', 'style.css', 'theme-palette.js',
        ], version);
        assert.ok(app.requests.every(({ options }) => options.cache === 'reload'), version);
        const raw = app.store.get('persona_weaver_draft');
        const reopened = harness({ draft: JSON.parse(raw) });
        assert.equal(reopened.state.freedom, freedom, version);
        assert.deepEqual({ ...reopened.state.branch }, draft.branch, version);
        assert.equal(reopened.state.lore[0].primaryText, draft.lore[0].keysText, version);
        assert.deepEqual(reopened.state.lore[0].primary, ['บัญชี', 'ledger'], version);
        assert.deepEqual(reopened.effects, [], version);
    }
});
