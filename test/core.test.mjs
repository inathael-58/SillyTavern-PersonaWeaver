import test from 'node:test';
import assert from 'node:assert/strict';
import {
    SECTION_KEYS, emptySections, resolveLang, maskMacros, unmaskMacros, fixThaiNameSpacing,
    parseTagged, parseLore, parseLoreReply, planLayerUpdate, splitKeys, assemblePersona, parsePersona, applyPatch, changedKeys,
    buildTranscript, styleStats, loreBookName, loreEntryFields, estimateTokens,
    FREEDOM_LEVELS, freedomKey, SIZES, sizeKey, sizeSpec, capLines, fitLayer, newerVersion, parseIdeas, mergeIdeas, ideaSplit, LABELS,
    parseNameLines, mergeNames, worldNameList, NAMES_PER_BATCH, extractUserRole, scriptOf, namingScript, keepNamesInScript, worldNamesInScript,
    isCrossScriptPersonaName, normalizeMacroSpacingInThai, readThaiCallName, splitThaiCallNameReply, tidyGeneratedProse,
} from '../core.js';
import { buildWeavePrompt, buildGrowPrompt, buildMinePrompt, buildEvolvePrompt, buildLorePrompt, buildCondensePrompt, blockSpecs, buildIdeasPrompt, genderRule, buildNamesPrompt, buildNameMeaningPrompt, buildNameGimmickPrompt, isWorldCard } from '../prompts.js';
import { checkLoreKeys, findRiskyThaiKeys, parseLoreExpansion } from '../lore-plan.js';
import { STRINGS, fmt, resolveUiLang } from '../i18n.js';

test('#44: detect Latin names in Thai and preserve the same-script macro path', () => {
    for (const name of ['Astrid Brandt', 'Élena', 'Jörg']) assert.ok(isCrossScriptPersonaName(name, 'th'));
    for (const name of ['', '123', 'แอสทริด', 'Astrid แอสทริด', '雪']) assert.ok(!isCrossScriptPersonaName(name, 'th'));
    assert.ok(!isCrossScriptPersonaName('Astrid Brandt', 'en'));

    const text = 'บนตัว[[user]]ไม่ได้อยู่กับ[[char]]';
    assert.equal(tidyGeneratedProse(text, { name: 'Astrid Brandt', lang: 'th', callName: 'แอสทริด', thaiSpacing: true }), 'บนตัวแอสทริดไม่ได้อยู่กับ{{char}}');
    assert.equal(tidyGeneratedProse(text, { name: 'Astrid Brandt', lang: 'th', thaiSpacing: true }), 'บนตัว {{user}} ไม่ได้อยู่กับ{{char}}');
    assert.equal(tidyGeneratedProse('พบ [[user]] ที่บ้าน', { name: 'แอสทริด', lang: 'th', thaiSpacing: true }), 'พบ{{user}}ที่บ้าน');
    assert.equal(tidyGeneratedProse('[[user]] met [[char]].', { name: 'Astrid Brandt', lang: 'en' }), '{{user}} met {{char}}.');
    assert.equal(normalizeMacroSpacingInThai('ก{{USER}}ข {{user}} ค\n{{user}}!'), 'ก {{USER}} ข {{user}} ค\n{{user}}!');
});

test('#44: Thai prose keeps boundaries around retained Latin names', () => {
    const options = { name: 'Astrid Brandt', charName: 'Umbra Unit', lang: 'th', callName: 'แอสทริด', thaiSpacing: true };
    const prose = 'ชื่อเต็ม Astrid Brandt เป็นนักวิจัย พบ Umbra Unit แล้วพา แอสทริด กลับ';
    assert.equal(tidyGeneratedProse(prose, options), 'ชื่อเต็ม Astrid Brandt เป็นนักวิจัย พบ Umbra Unit แล้วพาแอสทริดกลับ');
});

test('#44: read Thai call names with optional formatting and keep internal hyphens', () => {
    const variants = [
        ['"แอสทริด"', 'แอสทริด'],
        ["'แอสทริด' - ใช้ชื่อนี้", 'แอสทริด'],
        ['“แอสทริด” – ใช้ชื่อนี้', 'แอสทริด'],
        ['แอสทริด (Astrid) — ใช้ชื่อนี้', 'แอสทริด'],
        ['แอน-มารี - ใช้ชื่อนี้', 'แอน-มารี'],
        ['Astrid', ''],
    ];
    const lore = '@@ENTRY | งานวิจัย | ศูนย์วิจัย\nแอสทริดเป็นนักวิจัย';
    for (const [candidate, expected] of variants) {
        assert.equal(readThaiCallName(`ชื่อเรียกในเรื่อง: ${candidate}`), expected, candidate);
        const reply = splitThaiCallNameReply(`\`\`\`text\n@@CALL_NAME | ${candidate}\n${lore}\n\`\`\``);
        assert.equal(reply.callName, expected, candidate);
        assert.equal(parseLoreExpansion(reply.text).kind, 'entries', candidate);
        assert.equal(reply.text, `\`\`\`text\n${lore}\n\`\`\``);
    }
    assert.deepEqual(splitThaiCallNameReply('@@CALL_NAME |\n' + lore), { text: lore, callName: '' });
    assert.deepEqual(splitThaiCallNameReply('@@CALL_NAME | "แอสทริด"'), { text: '', callName: 'แอสทริด' });
});

test('#44: full Weave, scoped Weave, Grow and Lore agree on the Thai call name', () => {
    const input = { lang: 'th', name: 'Astrid Brandt', notes: '[[user]] เป็นนักวิจัย' };
    const known = { ...input, callName: 'แอสทริด' };
    const full = buildWeavePrompt(known);
    const scoped = buildWeavePrompt({ ...known, keys: ['voice'] });
    const grow = buildGrowPrompt(known);
    const lore = buildLorePrompt(known);
    for (const p of [full, scoped, grow, lore]) {
        assert.match(p.prompt, /Use exactly "แอสทริด"/);
        assert.match(p.systemPrompt, /Never copy \[\[user\]\]/);
        assert.doesNotMatch(p.systemPrompt, /Always write \[\[user\]\] and \[\[char\]\]|\{\{user\}\}/);
    }
    assert.match(full.prompt, /In CORE, add the line "ชื่อเรียกในเรื่อง:/);
    assert.match(grow.prompt, /If proposing a CORE replacement, add the line "ชื่อเรียกในเรื่อง:/);
    assert.doesNotMatch(scoped.prompt, /add the line "ชื่อเรียกในเรื่อง:/);

    assert.match(buildWeavePrompt(input).prompt, /Choose one Thai transliteration of the given name in "Astrid Brandt"/);
    assert.match(buildWeavePrompt({ ...input, keys: ['voice'] }).prompt, /@@CALL_NAME \| <Thai call name>/);
    assert.match(buildGrowPrompt(input).prompt, /@@CALL_NAME \| <Thai call name>/);
    assert.match(buildLorePrompt(input).prompt, /@@CALL_NAME \| <Thai call name>/);
    const core = 'นักวิจัย\nชื่อเรียกในเรื่อง: แอสทริด — ใช้ชื่อนี้ในบทบรรยายและบทสนทนาภาษาไทย';
    assert.equal(readThaiCallName(core), 'แอสทริด');
    assert.equal(readThaiCallName('ชื่อเรียกในเรื่อง: Astrid'), '');
    assert.match(buildLorePrompt({ ...input, sections: { core } }).prompt, /Use exactly "แอสทริด"/);
    assert.doesNotMatch(buildLorePrompt({ ...input, sections: { core } }).prompt, /@@CALL_NAME/);
    const raw = '```text\r\n@@CALL_NAME | แอสทริด\r\n@@ENTRY | งานวิจัย | ศูนย์วิจัย\r\nแอสทริดเป็นนักวิจัย\r\n```';
    const reply = splitThaiCallNameReply(raw);
    assert.equal(reply.callName, 'แอสทริด');
    assert.equal(parseLoreExpansion(reply.text).kind, 'entries');
    assert.deepEqual(splitThaiCallNameReply('@@NONE'), { text: '@@NONE', callName: '' });
    for (const same of [{ lang: 'en', name: 'Astrid Brandt' }, { lang: 'th', name: 'แอสทริด' }]) {
        const p = buildWeavePrompt({ ...same, callName: 'ชื่ออื่น' });
        assert.match(p.systemPrompt, /Always write \[\[user\]\] and \[\[char\]\]/);
        assert.doesNotMatch(p.prompt, /THAI CALL NAME/);
    }
});

test('#45: warn about ungated short or broad Thai primary keys without blocking save', () => {
    const risky = ['กรง', 'ชื่อ', 'หู', 'ผู้ติดเชื้อ', 'ยา'];
    const primary = [...risky, 'กรงขัง', 'ศูนย์วิจัย', 'ear'];
    assert.deepEqual(findRiskyThaiKeys({ primary, logic: 'primary' }), risky);
    assert.deepEqual(findRiskyThaiKeys({ primary, logic: 'and_any', secondary: ['ซ่อน'] }), []);
    assert.deepEqual(findRiskyThaiKeys({ primary, logic: 'and_any', secondary: [' '] }), risky);
    assert.deepEqual(findRiskyThaiKeys({ key: primary, keysecondary: ['พราง'], selective: true }), []);
    assert.deepEqual(findRiskyThaiKeys({ key: primary, keysecondary: ['พราง'], selective: false }), risky);
    const checked = checkLoreKeys([{ primary, logic: 'primary', secondary: [] }], { segmenter: null });
    assert.deepEqual(checked.entries[0].errors, []);
    assert.deepEqual(checked.entries[0].warnings.filter(w => w.code === 'loreBroadPrimary').map(w => w.key), risky);
});

test('#45: Lore prompts narrow Thai triggers and use the cast on World and Squad cards', () => {
    const squad = { name: 'Umbra Unit', text: 'Ulric and Shen lead the rescue.' };
    const solo = { name: 'Ulric', text: 'A soldier serving in a squad.' };
    assert.equal(isWorldCard(squad), true);
    assert.equal(isWorldCard(solo), false);
    assert.equal(isWorldCard(solo, { cardKind: 'world' }), true);
    for (const options of [{ charCard: squad }, { charCard: solo, cadenceCtx: { cardKind: 'world' } }, { charCard: solo, worldCard: true }]) {
        const p = buildLorePrompt({ lang: 'th', ...options });
        assert.match(p.systemPrompt, /Do not use \[\[char\]\] as a singular actor/);
        assert.doesNotMatch(p.systemPrompt, /Always write \[\[user\]\] and \[\[char\]\]/);
        assert.match(p.prompt, /สมาชิกในหน่วย/);
        assert.match(p.prompt, /Avoid bare one-syllable or high-collision primary keys/);
        assert.match(p.prompt, /specific compounds.*กรงขัง.*ศูนย์วิจัย/);
        assert.match(p.prompt, /Selective AND \(selective: true with non-empty keysecondary\) using @@AND_ANY/);
    }
    const standard = buildLorePrompt({ lang: 'th', charCard: solo });
    assert.match(standard.systemPrompt, /Always write \[\[user\]\] and \[\[char\]\]/);
    assert.doesNotMatch(standard.systemPrompt, /singular actor/);
    assert.doesNotMatch(buildLorePrompt({ lang: 'en', charCard: solo }).prompt, /THAI TRIGGER KEYS/);
});

test('i18n: every language has exactly the same keys, none empty, same placeholders', () => {
    const base = Object.keys(STRINGS.en).sort();
    for (const [lang, table] of Object.entries(STRINGS)) {
        assert.deepEqual(Object.keys(table).sort(), base, `${lang} keys differ from en`);
        for (const [key, value] of Object.entries(table)) {
            assert.ok(String(value).trim(), `${lang}.${key} is empty`);
            const ph = s => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).filter(n => n !== 'user' && n !== 'char').sort().join(',');
            assert.equal(ph(value), ph(STRINGS.en[key]), `${lang}.${key} placeholders differ`);
        }
    }
});

test('i18n: every section has label and hint, fmt fills placeholders, ui language resolves', () => {
    for (const table of Object.values(STRINGS)) {
        for (const k of SECTION_KEYS) assert.ok(table[`sec_${k}`] && table[`hint_${k}`], `missing section strings for ${k}`);
    }
    assert.equal(fmt('a {n} b {x}', { n: 3 }), 'a 3 b {x}');
    assert.equal(resolveUiLang('auto', 'th-TH'), 'th');
    assert.equal(resolveUiLang('auto', 'en-US'), 'en');
    assert.equal(resolveUiLang('th', 'en-US'), 'th');
});

test('resolveLang detects Thai vs English and passes explicit values through', () => {
    assert.equal(resolveLang('th', 'hello'), 'th');
    assert.equal(resolveLang('en', 'สวัสดี'), 'en');
    assert.equal(resolveLang('auto', 'เขาเป็นหมอที่เหนื่อยล้า'), 'th');
    assert.equal(resolveLang('auto', 'A tired doctor'), 'en');
    assert.equal(resolveLang('auto', ''), 'en');
});

test('mask/unmask round-trips user and char macros and survives other braces', () => {
    const src = 'ไป{{user}}กับ {{ Char }} และ {{random:a,b}}';
    const masked = maskMacros(src);
    assert.ok(!/\{\{/.test(masked), 'no live macros left');
    assert.ok(masked.includes('[[user]]') && masked.includes('[[char]]'));
    assert.equal(unmaskMacros(masked), 'ไป{{user}}กับ {{char}} และ {{random:a,b}}');
});

test('fixThaiNameSpacing removes spaces between Thai and names, both sides', () => {
    assert.equal(fixThaiNameSpacing('ไป {{user}} ที่นี่'), 'ไป{{user}}ที่นี่');
    assert.equal(fixThaiNameSpacing('เขามองมาที่ ไอริส แล้วยิ้ม', ['ไอริส']), 'เขามองมาที่ไอริสแล้วยิ้ม');
    assert.equal(fixThaiNameSpacing('ก {{user}} ข {{char}} ค'), 'ก{{user}}ข{{char}}ค');
});

test('fixThaiNameSpacing leaves English spacing and non-Thai neighbours alone', () => {
    assert.equal(fixThaiNameSpacing('{{user}} smiles at {{char}}'), '{{user}} smiles at {{char}}');
    assert.equal(fixThaiNameSpacing('{{user}} {{char}}'), '{{user}} {{char}}');
    assert.equal(fixThaiNameSpacing('Iris says ไป'), 'Iris says ไป');
    assert.equal(fixThaiNameSpacing('ไป\n{{user}}'), 'ไป\n{{user}}');
});

test('fixThaiNameSpacing escapes regex characters in names', () => {
    assert.equal(fixThaiNameSpacing('ไป (A.B) ที่', ['(A.B)']), 'ไป(A.B)ที่');
    assert.equal(fixThaiNameSpacing('abc', []), 'abc');
});

test('parseTagged reads blocks, ignores chatter, fences, unknown keys and missing closers', () => {
    const raw = 'Sure! Here you go:\n```\n<<CORE>>\nA tired doctor.\n<</CORE>>\n<<TENSION>>\nwants rest / needs purpose\n<<BOGUS>>\nx\n<<VOICE>>\nShort sentences.\n```';
    const out = parseTagged(raw);
    assert.equal(out.core, 'A tired doctor.');
    assert.equal(out.tension, 'wants rest / needs purpose');
    assert.equal(out.voice, 'Short sentences.');
    assert.equal(out.bogus, undefined);
    assert.equal(out.samples, undefined);
});

test('parseTagged is case-insensitive, handles extra keys and empty blocks', () => {
    const out = parseTagged('<<core>>x<</core>><<summary>>changed core<</summary>><<voice>><</voice>>', [...SECTION_KEYS, 'summary']);
    assert.equal(out.core, 'x');
    assert.equal(out.summary, 'changed core');
    assert.equal(out.voice, undefined);
});

test('parseLore parses entries, splits keys, drops entries without keys or content', () => {
    const raw = [
        '@@ENTRY | The fire | fire, "the old house", Fire',
        'Burned down when {{user}} was nine.',
        '',
        '@@ENTRY | No keys | ',
        'ignored',
        '@@ENTRY | Empty | a, b',
        '@@ENTRY | Letter | letter, ซอง、จดหมาย',
        'Never sent.',
    ].join('\n');
    const entries = parseLore(raw);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries[0], { title: 'The fire', keys: ['fire', 'the old house'], content: 'Burned down when {{user}} was nine.' });
    assert.deepEqual(entries[1].keys, ['letter', 'ซอง', 'จดหมาย']);
});

test('splitKeys caps at 8 and dedupes case-insensitively', () => {
    assert.equal(splitKeys('a,b,c,d,e,f,g,h,i,j').length, 8);
    assert.deepEqual(splitKeys('Fire, fire , FIRE'), ['Fire']);
});

test('assemble then parse round-trips in both languages', () => {
    const sections = {
        core: 'หมอหนุ่มที่เหนื่อยล้า',
        tension: 'อยากพัก / ต้องการเป้าหมาย',
        voice: 'ประโยคสั้น ห้วน',
        samples: '(angry) พอแล้ว\n* (casual) ว่าไง',
        asymmetry: 'รู้ว่า{{char}}โกหก\nไม่รู้ว่า{{char}}รู้ความลับ',
        rules: 'เขียนไม่เกินสองย่อหน้า',
    };
    for (const lang of ['th', 'en']) {
        const text = assemblePersona(sections, lang);
        const back = parsePersona(text);
        assert.equal(back.core, sections.core);
        assert.equal(back.tension, sections.tension);
        assert.equal(back.asymmetry, sections.asymmetry);
        assert.equal(back.samples, '- (angry) พอแล้ว\n- (casual) ว่าไง');
        assert.equal(back.rules, sections.rules);
    }
});

test('assemble skips empty sections; parse of unlabeled text goes to core', () => {
    assert.equal(assemblePersona({ core: 'x', voice: '' }, 'en'), 'Core: x');
    const p = parsePersona('Just a rough paragraph.\nWith two lines.');
    assert.equal(p.core, 'Just a rough paragraph.\nWith two lines.');
    assert.equal(p.tension, '');
});

test('parsePersona keeps text before the first label as part of core', () => {
    const p = parsePersona('Intro line\nVoice: calm');
    assert.equal(p.core, 'Intro line');
    assert.equal(p.voice, 'calm');
});

test('applyPatch only overrides non-empty values; changedKeys reports differences', () => {
    const base = { ...emptySections(), core: 'a', voice: 'b' };
    const merged = applyPatch(base, { core: ' ', voice: 'c', rules: 'd' });
    assert.equal(merged.core, 'a');
    assert.equal(merged.voice, 'c');
    assert.equal(merged.rules, 'd');
    assert.deepEqual(changedKeys(base, merged), ['voice', 'rules']);
});

const chat = [
    { is_user: false, name: 'Iris', mes: 'Hello <b>there</b>' },
    { is_user: true, mes: 'ไม่สนใจ... ทำไมต้องถามด้วย?' },
    { is_system: true, mes: 'system note' },
    { is_user: true, mes: '*ถอนหายใจ* "ไปก็ได้!"' },
    { is_user: false, name: 'Iris', mes: '   ' },
];

test('buildTranscript skips system/blank messages, strips html, labels speakers', () => {
    const t = buildTranscript(chat, { userName: 'Kai' });
    assert.equal(t.split('\n').length, 3);
    assert.ok(t.startsWith('Iris: Hello there'));
    assert.ok(t.includes('Kai: ไม่สนใจ'));
    assert.ok(!t.includes('system note'));
});

test('buildTranscript onlyUser, maxMessages and maxChars keep the most recent', () => {
    const only = buildTranscript(chat, { onlyUser: true, userName: 'Kai' });
    assert.equal(only.split('\n').length, 2);
    const last = buildTranscript(chat, { maxMessages: 1 });
    assert.ok(last.includes('ไปก็ได้'));
    const long = [{ is_user: true, mes: 'a'.repeat(500) }, { is_user: true, mes: 'b'.repeat(500) }];
    const cut = buildTranscript(long, { maxChars: 600, perMessageChars: 500, userName: 'U' });
    assert.ok(cut.includes('bbbb') && !cut.includes('aaaa'));
});

test('styleStats computes percentages and handles no user messages', () => {
    const s = styleStats(chat);
    assert.equal(s.count, 2);
    assert.equal(s.questionPct, 50);
    assert.equal(s.ellipsisPct, 50);
    assert.equal(s.exclaimPct, 50);
    assert.equal(s.actionMarkupPct, 50);
    assert.equal(s.quotedSpeechPct, 50);
    assert.equal(s.shortPct, 100);
    assert.equal(styleStats([{ is_user: false, mes: 'x' }]), null);
    assert.equal(styleStats([]), null);
});

test('lorebook helpers produce a safe name and ST entry fields', () => {
    assert.equal(loreBookName('A/B:C?'), 'PW - ABC');
    assert.equal(loreBookName(''), 'PW - Persona');
    const f = loreEntryFields({ title: 'T', keys: ['k'], content: 'c' }, 2);
    assert.deepEqual(f, { key: ['k'], comment: 'T', content: 'c', order: 102 });
});

test('estimateTokens is monotonic and nonzero for text', () => {
    assert.equal(estimateTokens(''), 0);
    assert.ok(estimateTokens('สวัสดีครับ') > 0);
    assert.ok(estimateTokens('a'.repeat(400)) >= 100);
});

test('prompt builders mask macros, never leak live {{user}} and request the right blocks', () => {
    const w = buildWeavePrompt({
        lang: 'th', name: 'Kai', notes: 'เป็นหมอ ชอบ {{char}}', sections: { core: 'x {{user}}' },
        charCard: { name: 'Iris', text: '{{char}} is cold to {{user}}' }, styleNotes: 'median 40',
    });
    for (const s of [w.systemPrompt, w.prompt]) assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(s), 'live macro leaked');
    assert.ok(w.prompt.includes('<<TENSION>>') && w.prompt.includes('<<RULES>>'));
    assert.ok(w.systemPrompt.includes('Thai'));

    const one = buildWeavePrompt({ keys: ['voice'], lang: 'en', name: 'Kai', notes: '', sections: {} });
    assert.ok(one.prompt.includes('Write ONLY these blocks'));
    assert.ok(one.prompt.includes('<<VOICE>>') && !one.prompt.includes('<<TENSION>>'));

    const m = buildMinePrompt({ lang: 'en', name: 'Kai', transcript: 'Kai: hi {{char}}', stats: { count: 1, medianChars: 2, avgChars: 2, shortPct: 100, questionPct: 0, exclaimPct: 0, ellipsisPct: 0, quotedSpeechPct: 0, actionMarkupPct: 0 } });
    assert.ok(!/\{\{/.test(m.prompt) && m.prompt.includes('<<SAMPLES>>') && m.prompt.includes('median 2'));

    const e = buildEvolvePrompt({ lang: 'en', name: 'Kai', sections: { core: 'c' }, transcript: 'x' });
    assert.ok(e.prompt.includes('<<SUMMARY>>'));

    const l = buildLorePrompt({ lang: 'en', name: 'Kai', notes: 'n', sections: { core: 'c' } });
    assert.ok(l.prompt.includes('@@ENTRY'));
});

test('sizes: lean is the default, budgets grow, unknown falls back to lean', () => {
    assert.equal(sizeKey('nope'), 'lean');
    assert.equal(sizeKey(undefined), 'lean');
    assert.equal(sizeKey('rich'), 'rich');
    assert.ok(SIZES.lean.tokens < SIZES.standard.tokens && SIZES.standard.tokens < SIZES.rich.tokens);
    for (const k of ['tension', 'samples', 'asymmetry', 'rules']) {
        assert.ok(SIZES.lean.lines[k] <= SIZES.standard.lines[k] && SIZES.standard.lines[k] <= SIZES.rich.lines[k], k);
    }
    assert.equal(sizeSpec('x'), SIZES.lean);
});

test('capLines / fitLayer enforce the line caps on model output', () => {
    assert.equal(capLines('a\n\n b\nc\nd', 2), 'a\n b');
    assert.equal(capLines('a\nb', 0), 'a\nb');
    const six = ['(angry) a', '(affectionate) b', '(lying) c', '(casual) d', '(embarrassed) e', 'extra'].join('\n');
    assert.equal(fitLayer('samples', six, 'lean').split('\n').length, SIZES.lean.lines.samples);
    assert.equal(fitLayer('samples', six, 'rich').split('\n').length, SIZES.rich.lines.samples);
    assert.equal(fitLayer('core', '  one\n\ntwo  ', 'lean'), 'one\n\ntwo', 'prose layers are not cut by lines');
});

test('newerVersion compares numerically, not as text', () => {
    assert.equal(newerVersion('0.10.0', '0.9.9'), true);
    assert.equal(newerVersion('0.2.0', '0.2.0'), false);
    assert.equal(newerVersion('0.2', '0.2.1'), false);
    assert.equal(newerVersion('1.0.0', '0.99.99'), true);
    assert.equal(newerVersion('', '0.1.0'), false);
});

test('prompts carry the size budget and the right line counts', () => {
    for (const size of Object.keys(SIZES)) {
        const spec = blockSpecs(size);
        assert.ok(spec.samples.includes(`exactly ${SIZES[size].lines.samples} lines`), size);
        assert.ok(spec.rules.includes(`exactly ${SIZES[size].lines.rules}`), size);
        const w = buildWeavePrompt({ lang: 'en', size, name: 'Kai', notes: 'n', sections: {} });
        assert.ok(w.prompt.includes(`under about ${SIZES[size].tokens} tokens`), size);
    }
    const lean = blockSpecs('lean').samples;
    assert.ok(lean.includes('(angry)') && !lean.includes('(embarrassed)'), 'lean asks for fewer moods');
    const m = buildMinePrompt({ lang: 'en', size: 'lean', name: 'K', transcript: 't', stats: { count: 3, medianChars: 1, avgChars: 1, shortPct: 0, questionPct: 0, exclaimPct: 0, ellipsisPct: 0, quotedSpeechPct: 0, actionMarkupPct: 0 } });
    assert.ok(m.prompt.includes(`exactly ${SIZES.lean.lines.samples} lines`));
});

test('condense prompt asks only for the filled blocks and masks macros', () => {
    const c = buildCondensePrompt({ lang: 'th', size: 'lean', name: 'Kai', sections: { core: 'หมอ {{user}}', samples: '(angry) พอ', voice: '' } });
    assert.deepEqual(c.keys, ['core', 'samples']);
    assert.ok(c.prompt.includes('<<CORE>>') && c.prompt.includes('<<SAMPLES>>') && !c.prompt.includes('<<VOICE>>'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(c.prompt));
    assert.ok(c.prompt.includes(`${SIZES.lean.tokens} tokens`));
});

test('condense carries the Cadence writing style into the VOICE instructions', () => {
    const { prompt } = buildCondensePrompt({
        lang: 'en', size: 'lean', name: 'Kai', sections: { voice: 'Speaks formally.' },
        cadenceCtx: { toggles: { writingStyle: 'court' } },
    });
    assert.match(prompt, /^VOICE: .*court: polite courtly intrigue/m);
});

test('A01: creative freedom is independent of size and has localized hints', () => {
    assert.deepEqual(FREEDOM_LEVELS, ['open', 'balanced', 'defined']);
    for (const level of FREEDOM_LEVELS) {
        assert.equal(freedomKey(level), level);
        for (const lang of ['en', 'th']) {
            assert.ok(STRINGS[lang].freedomLabel);
            assert.ok(STRINGS[lang]['freedom_' + level]);
            assert.ok(STRINGS[lang]['freedomHint_' + level]);
        }
    }
    for (const bad of [null, '', 'rich', 'unknown', 'toString', ['open']]) {
        assert.equal(freedomKey(bad, 'defined'), 'balanced');
    }
});

test('A02: only drafts missing a freedom level inherit the saved choice', () => {
    assert.equal(freedomKey(), 'balanced');
    assert.equal(freedomKey(undefined, 'open'), 'open');
    assert.equal(freedomKey(undefined, 'invalid'), 'balanced');
    assert.equal(freedomKey('defined', 'open'), 'defined');
    assert.equal(freedomKey('balanced', 'defined'), 'balanced');
});

test('manifest and index.js agree on the version', async () => {
    const { readFile } = await import('node:fs/promises');
    const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
    const index = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    const m = index.match(/const VERSION = '([^']+)'/);
    assert.ok(m, 'VERSION constant missing');
    assert.equal(m[1], manifest.version);
    const files = index.match(/const FILES = \[([^\]]+)\]/)[1];
    for (const f of ['index.js', 'api.js', 'core.js', 'prompts.js', 'i18n.js', 'style.css', 'manifest.json']) {
        assert.ok(files.includes(`'${f}'`), `${f} missing from FILES`);
    }
});

test('parseIdeas reads @@IDEA blocks, tolerates a missing bar and drops empty ones', () => {
    const raw = 'Here:\n@@IDEA | The debtor\nOwes {{char}} money.\nHides it.\n@@IDEA Rival squire\nWants the same post.\n@@IDEA | Empty\n';
    const ideas = parseIdeas(raw);
    assert.equal(ideas.length, 2);
    assert.deepEqual(ideas[0], { kind: 'fit', title: 'The debtor', text: 'Owes {{char}} money.\nHides it.' });
    assert.equal(ideas[1].title, 'Rival squire');
    assert.equal(parseIdeas('no ideas here').length, 0);
});

test('fresh start: the opening scene is sent, empty notes ask the model to invent a fitting persona', () => {
    const card = { name: 'Iris', text: '{{char}} is a knight.', greeting: '{{char}} drags {{user}} out of the river.' };
    const w = buildWeavePrompt({ lang: 'en', size: 'lean', name: 'Kai', notes: '', sections: {}, charCard: card });
    assert.ok(w.prompt.includes('OPENING SCENE') && w.prompt.includes('[[char]] drags [[user]] out of the river.'));
    assert.ok(w.prompt.includes('Invent [[user]] to fit [[char]]'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(w.prompt));
    const withNotes = buildWeavePrompt({ lang: 'en', name: 'Kai', notes: 'a thief', sections: {}, charCard: card });
    assert.ok(withNotes.prompt.includes('a thief') && !withNotes.prompt.includes('Invent [[user]]'));
    const noCard = buildWeavePrompt({ lang: 'en', name: 'Kai', notes: '', sections: {} });
    assert.ok(noCard.prompt.includes('(none)') && !noCard.prompt.includes('OPENING SCENE'));
    const greetingOnly = buildWeavePrompt({ lang: 'en', name: 'Kai', notes: '', sections: {}, charCard: { name: 'X', text: '', greeting: 'hi' } });
    assert.ok(greetingOnly.prompt.includes('OPENING SCENE') && !greetingOnly.prompt.includes('OTHER CHARACTER'));

    const ideas = buildIdeasPrompt({ lang: 'th', notes: 'เป็นหมอ', charCard: card });
    assert.ok(ideas.prompt.includes('@@IDEA') && ideas.prompt.includes('exactly 6') && ideas.prompt.includes('เป็นหมอ'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(ideas.prompt));
});

test('parseIdeas reads fit/wild kinds and keeps titles that contain a bar', () => {
    const raw = '@@IDEA | wild | The drowned girl\nShe died last spring.\n@@IDEA | FIT | Squire\nWants the post.\n@@IDEA | Cat | Dog\nNot a kind tag.';
    const ideas = parseIdeas(raw);
    assert.deepEqual(ideas.map(i => i.kind), ['wild', 'fit', 'fit']);
    assert.equal(ideas[0].title, 'The drowned girl');
    assert.equal(ideas[2].title, 'Cat | Dog');
});

test('ideaSplit and mergeIdeas: mixes add up, new batches skip repeated titles', () => {
    assert.deepEqual(ideaSplit('mix'), { fit: 3, wild: 3 });
    assert.deepEqual(ideaSplit('fit'), { fit: 6, wild: 0 });
    assert.deepEqual(ideaSplit('wild'), { fit: 0, wild: 6 });
    const a = [{ title: 'One', kind: 'fit', text: 'x' }];
    const merged = mergeIdeas(a, [{ title: ' one ', kind: 'wild', text: 'y' }, { title: 'Two', kind: 'wild', text: 'z' }]);
    assert.deepEqual(merged.map(i => i.title), ['One', 'Two']);
    const many = Array.from({ length: 30 }, (_, i) => ({ title: `T${i}`, kind: 'fit', text: 't' }));
    assert.equal(mergeIdeas([], many).length, 24);
});

test('ideas prompt: wild-only asks only for wild ideas, avoid list is passed and masked', () => {
    const card = { name: 'Iris', text: 'knight', greeting: 'hi' };
    const wild = buildIdeasPrompt({ lang: 'en', charCard: card, mix: 'wild', avoid: ['Ghost of {{char}}'] });
    assert.ok(wild.prompt.includes('6 WILD ideas') && !wild.prompt.includes('FIT idea'));
    assert.ok(wild.prompt.includes('ALREADY SUGGESTED') && wild.prompt.includes('Ghost of [[char]]'));
    assert.equal(wild.count, 6);
    const fit = buildIdeasPrompt({ lang: 'en', charCard: card, mix: 'fit' });
    assert.ok(fit.prompt.includes('6 FIT ideas') && !fit.prompt.includes('WILD idea'));
});

test('appearance layer: own label, spec sized per persona size, round-trips through the text', () => {
    assert.equal(SECTION_KEYS[1], 'look');
    assert.equal(LABELS.th.look, 'รูปลักษณ์');
    for (const size of Object.keys(SIZES)) {
        assert.ok(blockSpecs(size).look.includes(`at most ${SIZES[size].lookWords} words`), size);
    }
    const w = buildWeavePrompt({ lang: 'en', name: 'K', notes: 'n', sections: {} });
    assert.ok(w.prompt.includes('<<LOOK>>'));
    for (const lang of ['th', 'en']) {
        const back = parsePersona(assemblePersona({ core: 'c', look: 'tall, scar on the lip' }, lang));
        assert.equal(back.look, 'tall, scar on the lip');
        assert.equal(back.core, 'c');
    }
    const e = buildEvolvePrompt({ lang: 'en', name: 'K', sections: { core: 'c' }, transcript: 'x' });
    assert.ok(e.prompt.includes('LOOK'));
});

test('premise leads the weave prompt and outranks the old draft and the opening scene', () => {
    const card = { name: 'Iris', text: 'knight', greeting: '{{char}} finds {{user}} in the desert.' };
    const w = buildWeavePrompt({ lang: 'en', name: 'K', notes: '', sections: { core: 'A wandering merchant.' }, charCard: card, premise: 'Djinn\nBound to {{char}}\'s lamp' });
    const iPremise = w.prompt.indexOf('PREMISE');
    assert.ok(iPremise > 0 && iPremise < w.prompt.indexOf('CURRENT DRAFT') && iPremise < w.prompt.indexOf('OPENING SCENE'));
    assert.ok(w.prompt.includes('Bound to [[char]]\'s lamp'));
    assert.ok(w.prompt.includes('replace outdated details that conflict with the premise; preserve other facts'));
    assert.ok(w.prompt.includes('the PREMISE decides who [[user]] really is'));
    assert.ok(!w.prompt.includes('the persona must fit it and must not contradict it'));
    assert.ok(w.prompt.includes('(none beyond the premise)'));
    const plain = buildWeavePrompt({ lang: 'en', name: 'K', notes: 'n', sections: { core: 'c' }, charCard: card });
    assert.ok(!plain.prompt.includes('PREMISE') && plain.prompt.includes('treat it as the author\'s intent'));
});

test('lore prompt builds on the premise and keeps the bot as background', () => {
    const l = buildLorePrompt({ lang: 'en', name: 'K', notes: '', sections: { core: 'c' }, charCard: { name: 'Iris', text: 'knight' }, premise: 'Djinn of the lamp', gender: 'female' });
    assert.ok(l.prompt.includes('PREMISE') && l.prompt.includes('Djinn of the lamp'));
    assert.ok(l.prompt.includes('grow directly out of the PREMISE'));
    assert.ok(l.prompt.includes('Background only'));
    assert.ok(l.prompt.includes('FEMALE'));
    const plain = buildLorePrompt({ lang: 'en', name: 'K', notes: 'n', sections: {} });
    assert.ok(!plain.prompt.includes('PREMISE') && plain.prompt.includes('make sense for any persona is wrong'));
});

test('gender rule: pronouns per language, custom pronouns, nothing when unset', () => {
    assert.equal(genderRule('', '', 'th'), '');
    const f = genderRule('female', '', 'th');
    assert.ok(f.includes('she/her') && f.includes('เธอ') && f.includes('ค่ะ') && f.includes('never ครับ'));
    const m = genderRule('male', '', 'en');
    assert.ok(m.includes('he/him') && !m.includes('Thai'));
    assert.ok(genderRule('nonbinary', '', 'th').includes('they/them'));
    assert.ok(genderRule('', 'ข้า/เจ้า', 'th').includes('ข้า/เจ้า'));
    assert.ok(!/\{\{/.test(genderRule('', '{{user}}', 'en')));
});

test('gender reaches every prompt that writes about the persona', () => {
    const g = { gender: 'male' };
    const card = { name: 'Iris', text: 'knight' };
    const stats = { count: 3, medianChars: 1, avgChars: 1, shortPct: 0, questionPct: 0, exclaimPct: 0, ellipsisPct: 0, quotedSpeechPct: 0, actionMarkupPct: 0 };
    const all = [
        buildWeavePrompt({ lang: 'en', name: 'K', notes: 'n', sections: {}, ...g }),
        buildIdeasPrompt({ lang: 'en', charCard: card, ...g }),
        buildLorePrompt({ lang: 'en', name: 'K', notes: 'n', sections: {}, ...g }),
        buildCondensePrompt({ lang: 'en', name: 'K', sections: { core: 'c' }, ...g }),
        buildMinePrompt({ lang: 'en', name: 'K', transcript: 't', stats, ...g }),
        buildEvolvePrompt({ lang: 'en', name: 'K', sections: { core: 'c' }, transcript: 't', ...g }),
    ];
    for (const p of all) assert.ok(p.prompt.includes('MALE') && p.prompt.includes('he/him'));
    assert.ok(all[0].prompt.includes('CORE opens with [[user]]\'s gender'));
    assert.ok(all[1].prompt.includes('Every idea keeps this gender'));
    assert.ok(!buildEvolvePrompt({ lang: 'en', name: 'K', sections: { core: 'c' }, transcript: 't' }).prompt.includes('\n\n\n'), 'no blank block when unset');
});

test('parseNameLines reads "name | meaning | gimmick", two-field and dash forms, bullets, and drops repeats and junk', () => {
    const out = parseNameLines('<<NAMES>>\n1. **Layla Vane** | night | born the night her house fell\n- Zayn al-Ashkar — alias\nNoor - slave name\nlayla vane | dup | x\n\n' + 'x'.repeat(70) + '\nสุริยา ศรีวังเดิม | ราชสกุลเก่า');
    assert.deepEqual(out.map(n => n.name), ['Layla Vane', 'Zayn al-Ashkar', 'Noor', 'สุริยา ศรีวังเดิม']);
    assert.deepEqual(out[0], { name: 'Layla Vane', meaning: 'night', hook: 'born the night her house fell' });
    assert.deepEqual(out[1], { name: 'Zayn al-Ashkar', meaning: '', hook: 'alias' });
    assert.equal(out[3].hook, 'ราชสกุลเก่า');
    assert.deepEqual(parseNameLines('Just A Name')[0], { name: 'Just A Name', meaning: '', hook: '' });
    assert.equal(parseNameLines('Noor | light | glows | when lying')[0].hook, 'glows | when lying');
    assert.deepEqual(mergeNames(out.slice(0, 1), [{ name: 'LAYLA VANE', note: '' }, { name: 'Karim', note: 'n' }]).map(n => n.name), ['Layla Vane', 'Karim']);
});

test('worldNameList takes titles and first keys, skips disabled and long ones, respects the cap', () => {
    const entries = {
        1: { comment: 'House Vane', key: ['Vane', 'vane house'] },
        2: { comment: 'house vane', key: ['Ashkar'] },
        3: { comment: 'Hidden', key: ['h'], disable: true },
        4: { comment: 'A'.repeat(50), key: [] },
    };
    assert.equal(worldNameList(entries), 'House Vane, Vane, Ashkar');
    assert.equal(worldNameList(entries, 12), 'House Vane');
    assert.equal(worldNameList(undefined), '');
});

test('names prompt: source rules, world list, avoid list, gender; weave adds NAMES only when asked', () => {
    const base = { lang: 'th', notes: '', sections: {}, charCard: { name: 'Iris', text: 'knight' }, premise: 'Djinn', gender: 'female' };
    const world = buildNamesPrompt({ ...base, worldNames: 'House Vane, Ashkar', source: 'world', avoid: ['Layla {{char}}'] });
    assert.ok(world.prompt.includes('WORLD NAMES') && world.prompt.includes('House Vane'));
    assert.ok(world.prompt.includes('Build them from the WORLD NAMES list'));
    assert.ok(world.prompt.includes(`exactly ${NAMES_PER_BATCH} name ideas`) && world.prompt.includes('<<NAMES>>'));
    assert.ok(world.prompt.includes('Layla [[char]]') && world.prompt.includes('FEMALE') && world.prompt.includes('PREMISE'));
    const fresh = buildNamesPrompt({ ...base, worldNames: '', source: 'world' });
    assert.ok(fresh.prompt.includes('Invent fresh names') && !fresh.prompt.includes('WORLD NAMES'), 'no lorebook falls back to fresh names');
    const w1 = buildWeavePrompt({ lang: 'en', name: '', notes: 'n', sections: {} });
    assert.ok(!w1.prompt.includes('<<NAMES>>'));
    const w2 = buildWeavePrompt({ lang: 'en', name: '', notes: 'n', sections: {}, withNames: true, worldNames: 'Ashkar', nameSource: 'mix' });
    assert.ok(w2.prompt.includes('<<NAMES>>') && w2.prompt.includes('About half should draw on') && w2.prompt.includes('does not count toward the size budget'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(w2.prompt + world.prompt));
});

test('names ask for a meaning and a gimmick; the chosen name reaches weave, lore and condense', () => {
    const n = buildNamesPrompt({ lang: 'en', notes: 'n', sections: {}, source: 'new' });
    assert.ok(n.prompt.includes('"Full name | meaning | gimmick"') && n.prompt.includes('Every name must MEAN something'));
    const ni = { name: 'Noor', meaning: 'light', gimmick: 'glows faintly when {{user}} lies' };
    const w = buildWeavePrompt({ lang: 'en', name: 'Noor', notes: 'n', sections: {}, nameInfo: ni });
    assert.ok(w.prompt.includes('THE NAME') && w.prompt.includes('It means: light') && w.prompt.includes('glows faintly when [[user]] lies'));
    assert.ok(w.prompt.includes('CORE names its meaning'));
    const one = buildWeavePrompt({ keys: ['rules'], lang: 'en', name: 'Noor', notes: 'n', sections: {}, nameInfo: ni });
    assert.ok(!one.prompt.includes('CORE names its meaning'), 'single non-core layer is not forced to carry it');
    assert.ok(!buildWeavePrompt({ lang: 'en', name: 'Noor', notes: 'n', sections: {}, nameInfo: { name: 'Noor', meaning: '', gimmick: '' } }).prompt.includes('THE NAME'));
    assert.ok(buildLorePrompt({ lang: 'en', name: 'Noor', notes: 'n', sections: {}, nameInfo: ni }).prompt.includes('where the name comes from'));
    assert.ok(buildCondensePrompt({ lang: 'en', name: 'Noor', sections: { core: 'c' }, nameInfo: ni }).prompt.includes("Keep the name's meaning"));
});

test('name meaning and gimmick prompts', () => {
    const m = buildNameMeaningPrompt({ lang: 'th', name: 'นภา {{char}}', sections: {}, gender: 'female' });
    assert.ok(m.prompt.includes('<<MEANING>>') && m.prompt.includes('Name | meaning | gimmick') && m.prompt.includes('FEMALE'));
    assert.ok(!/\{\{/.test(m.prompt));
    const g = buildNameGimmickPrompt({ lang: 'en', size: 'lean', name: 'Noor', sections: { core: 'A djinn.', samples: '(angry) no' }, nameInfo: { name: 'Noor', meaning: 'light', gimmick: 'glows' } });
    assert.ok(g.prompt.includes('at most three') && g.prompt.includes('CORE always') && g.prompt.includes('A djinn.'));
    assert.ok(g.prompt.includes('at most 30 words'), 'carries the size limits');
});

const fixedRoleCard = {
    description: [
        '# NARRATOR CARD',
        '{{char}} is the narrator. {{user}} is the protagonist.',
        '## STYLE',
        '- Never write {{user}}\'s dialogue, thoughts or decisions.',
        '- Third-person narration. {{user}} may be any gender.',
        '## PREMISE',
        '{{user}} is a mortal with a body hypersensitive to yin and yang.',
        'No elder would take the "madman" except the drunk Elder Jiu, who accepted {{user}} as a nominal disciple.',
        'Unknown to {{user}}, {{user}} was once a deity of the Heavens.',
        '- Never narrate {{user}}\'s thoughts.',
        '## MECHANICS',
        'When {{user}} has enough qi, they may attempt a breakthrough.',
        '{{user}} is one more incident away from expulsion.',
    ].join('\n'),
    scenario: 'Early autumn. {{user}} is an outer disciple of the sect.',
};

test('extractUserRole: premise section, "{{user}} is" lines and scenario; skips writing rules and mechanics', () => {
    const role = extractUserRole(fixedRoleCard);
    assert.ok(role.startsWith('Early autumn.'), 'scenario first');
    assert.ok(role.includes('{{user}} is the protagonist.'));
    assert.ok(role.includes('hypersensitive to yin and yang') && role.includes('Elder Jiu'), 'whole premise section, also lines without "{{user}} is"');
    assert.ok(role.includes('Unknown to {{user}}, {{user}} was once a deity'));
    assert.ok(role.includes('one more incident away from expulsion'));
    assert.ok(!role.includes('Never write') && !role.includes('Never narrate'), 'writing rules skipped');
    assert.ok(!role.includes('When {{user}} has enough qi'), 'mechanics skipped');
    assert.ok(!role.includes('may be any gender'));
    assert.equal(extractUserRole({ description: 'A cheerful baker who loves bread.' }), '');
    assert.ok(extractUserRole(fixedRoleCard, 60).length <= 60);
});

test('fixed role: sent as hard canon; ideas vary the person inside it; premise works inside it; can be unlocked', () => {
    const role = extractUserRole(fixedRoleCard);
    const card = { name: 'Narrator', text: 'xianxia world', greeting: 'Cold woke {{user}}.', role, roleLocked: true };
    const ideas = buildIdeasPrompt({ lang: 'en', charCard: card, mix: 'mix' });
    assert.ok(ideas.prompt.includes('FIXED BY THE CARD') && ideas.prompt.includes('nominal disciple'));
    assert.ok(ideas.prompt.includes('never from changing what the card fixes'));
    assert.ok(!ideas.prompt.includes('not human, not alone'), 'role-breaking angles are not offered');
    assert.ok(ideas.prompt.includes('never reveal what the card keeps from [[user]]'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(ideas.prompt));

    const w = buildWeavePrompt({ lang: 'en', name: 'K', notes: '', sections: {}, charCard: card, premise: 'Secret poet' });
    assert.ok(w.prompt.includes('It works INSIDE the role the card fixes'));
    assert.ok(buildWeavePrompt({ lang: 'en', name: 'K', notes: '', sections: {}, charCard: card }).prompt.includes('invent the person inside it'), 'no notes and no premise: invent inside the role');
    assert.ok(w.prompt.indexOf('FIXED BY THE CARD') > 0);

    const free = buildIdeasPrompt({ lang: 'en', charCard: { ...card, roleLocked: false } });
    assert.ok(free.prompt.includes('DEFAULT ROLE') && free.prompt.includes('not human, not alone'));
    const plain = buildIdeasPrompt({ lang: 'en', charCard: { name: 'X', text: 'a knight', greeting: 'hi' } });
    assert.ok(!plain.prompt.includes('FIXED BY THE CARD'));
});

test('worldNameList reads an embedded character_book and leaves out GM-only titles and bracketed notes', () => {
    const embedded = [
        { comment: 'SECRET · full past-life truth (GM only)', keys: ['xuanheng'], enabled: true },
        { comment: 'NPC · Elder Jiu 酒长老 (司命)', keys: ['Jiu'], enabled: true },
        { comment: 'Place · Cold Pool', keys: ['pool'], enabled: true },
        { comment: 'Forms of address (always on)', keys: ['call'], enabled: true },
        { comment: 'Off', keys: ['x'], enabled: false },
    ];
    assert.equal(worldNameList(embedded), 'Elder Jiu 酒长老, Jiu, Cold Pool, pool');
});

test('names follow the world, not the output language; padded quotes around a meaning are stripped', () => {
    const p = buildNamesPrompt({ lang: 'th', notes: 'เพื่อนสมัยเด็ก', charCard: { name: 'Ashton', text: 'A rich heir in Boston.' } });
    assert.match(p.prompt, /NEVER from the output language/);
    assert.match(p.prompt, /Latin letters/);
    assert.match(p.systemPrompt, /does not make the world Thai/);
    const [n] = parseNameLines('Clara Whitmore | "the beloved" | nobody calls her that');
    assert.equal(n.meaning, 'the beloved');
});

test('naming script comes from the bot, and off-script names are dropped', () => {
    assert.equal(scriptOf('Ashton Blake'), 'latin');
    assert.equal(scriptOf('ณัฐฐิญา ศรีวัฒนา'), 'thai');
    assert.equal(scriptOf('李白'), 'cjk');
    assert.equal(scriptOf('123'), '');
    assert.equal(namingScript({ charName: 'Ashton', worldNames: 'บ้านริมน้ำ', cardText: 'ภาษาไทย' }), 'latin');
    assert.equal(namingScript({ charName: '{{char}}', worldNames: '', cardText: 'เด็กหนุ่มชาวสยาม' }), 'thai');
    const names = [{ name: 'Clara Whitmore' }, { name: 'ณัฐฐิญา ศรีวัฒนา' }];
    assert.deepEqual(keepNamesInScript(names, 'latin').map(n => n.name), ['Clara Whitmore']);
    assert.equal(keepNamesInScript(names, '').length, 2);
    const p = buildNamesPrompt({ lang: 'en', notes: 'เพื่อนสมัยเด็ก', charCard: { name: 'Ashton', text: 'A rich heir.' }, nameScript: 'latin' });
    assert.match(p.prompt, /NAME SCRIPT AND CULTURE: .*Latin letters \(like "Ashton"\)/);
    assert.match(p.prompt, /romanized Thai name in a Western setting/);
    const w = buildWeavePrompt({ lang: 'en', notes: 'x', charCard: { name: 'Ashton', text: 'A rich heir.' }, withNames: true, nameScript: 'latin' });
    assert.match(w.prompt, /NAME SCRIPT/);
    assert.doesNotMatch(buildNamesPrompt({ lang: 'en', notes: 'x' }).prompt, /NAME SCRIPT/);
});

test('the notes language is never a clue about who the persona is; world names keep the world script', () => {
    for (const lang of ['en', 'th']) {
        const p = buildWeavePrompt({ lang, notes: 'เพื่อนสมัยเด็ก', charCard: { name: 'Ashton', text: 'A rich heir.' } });
        assert.match(p.systemPrompt, /says nothing about \[\[user\]\]/);
    }
    assert.equal(worldNamesInScript('Boston, บ้านริมน้ำ, Harbor Club, 2024', 'latin'), 'Boston, Harbor Club, 2024');
    assert.equal(worldNamesInScript('Boston, บ้านริมน้ำ', ''), 'Boston, บ้านริมน้ำ');
});

test('thinking models: reasoning with no answer is detected, answers are kept', async () => {
    const { splitThinking, thinkingBudget, THINKING_CAP } = await import('../core.js');
    // reasoning in its own field (DeepSeek reasoning_content), empty content
    assert.deepEqual(splitThinking('', 'Let me think about the persona...'), { text: '', thinking: true });
    assert.deepEqual(splitThinking('   \n', 'x'), { text: '', thinking: true });
    // a plain empty answer is not "thinking"
    assert.deepEqual(splitThinking('', ''), { text: '', thinking: false });
    assert.deepEqual(splitThinking(undefined, undefined), { text: '', thinking: false });
    // inline think block, closed, with an answer after it
    assert.deepEqual(splitThinking('<think>hmm</think>\n<core>Hi</core>'), { text: '<core>Hi</core>', thinking: true });
    // inline think block cut off mid-thought: no answer
    assert.deepEqual(splitThinking('<think>still thinking about'), { text: '', thinking: true });
    assert.deepEqual(splitThinking('<thinking>a</thinking>  '), { text: '', thinking: true });
    // a normal answer passes through untouched, even with reasoning beside it
    assert.deepEqual(splitThinking('<core>Hi</core>', 'thought'), { text: '<core>Hi</core>', thinking: true });
    assert.deepEqual(splitThinking('plain answer'), { text: 'plain answer', thinking: false });
    // budget grows, never shrinks, and is capped
    assert.equal(thinkingBudget(1000), 4000);
    assert.equal(thinkingBudget(1500), 6000);
    assert.equal(thinkingBudget(8000), THINKING_CAP);
    assert.equal(thinkingBudget(20000), 20000);
});

test('grow: next size up, stage-aware lorebook names, clean stage titles', async () => {
    const { nextSize, cleanStageTitle } = await import('../core.js');
    assert.equal(nextSize('lean'), 'standard');
    assert.equal(nextSize('standard'), 'rich');
    assert.equal(nextSize('rich'), 'rich');
    assert.equal(nextSize('nope'), 'standard');

    assert.equal(loreBookName('Mira'), 'PW - Mira');
    assert.equal(loreBookName('Mira', 'Heir of the Blade'), 'PW - Mira (Heir of the Blade)');
    assert.equal(loreBookName('Mira', ' a/b (c) '), 'PW - Mira (ab c)');
    assert.equal(loreBookName('Mira', '   '), 'PW - Mira');

    assert.equal(cleanStageTitle('"Heir of the Blade"\nsecond line'), 'Heir of the Blade');
    assert.equal(cleanStageTitle('- **after the coronation**'), 'after the coronation');
    assert.equal(cleanStageTitle(''), '');
    assert.ok(cleanStageTitle('x'.repeat(80)).length <= 40);
});

test('Grow asks for evidence-backed changes to the seed, with a stage title and summary', () => {
    const g = buildGrowPrompt({
        lang: 'en', size: 'rich', name: 'Mira', sections: { core: 'A drifter who owes {{char}}.' },
        transcript: '[m1|player] I will learn the blade.\n[m2|other] Then kneel.', focus: 'her apprenticeship to {{char}}',
        charCard: { name: 'Ren', text: '{{char}} is a swordmaster', greeting: '' }, gender: 'female',
    });
    for (const s of [g.systemPrompt, g.prompt]) assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(s), 'live macro leaked');
    assert.ok(g.prompt.includes('SEED PERSONA') && g.prompt.includes('sparse on purpose'));
    assert.ok(g.prompt.includes('WHAT HAS GROWN') && g.prompt.includes('her apprenticeship to [[char]]'));
    assert.ok(g.prompt.includes('THE STORY SO FAR') && g.prompt.includes('Then kneel.'));
    assert.ok(g.prompt.includes(`under about ${SIZES.rich.tokens} tokens`));
    for (const k of ['CORE', 'LOOK', 'TENSION', 'VOICE', 'SAMPLES', 'ASYMMETRY', 'RULES']) assert.ok(g.prompt.includes(k + ':'), k);
    for (const k of ['EVIDENCE', 'TITLE', 'SUMMARY']) assert.ok(g.prompt.includes(`<<${k}>>`), k);
    assert.match(g.prompt, /\[m1\|player\] I will learn the blade/);
    assert.match(g.prompt, /ref: focus/);
    assert.match(g.prompt, /topic or request to explore a possibility alone supports no change/);
    assert.ok(g.prompt.includes('FEMALE'));
    assert.ok(g.prompt.includes('as open as the seed left them'));

    // No focus: the model finds the thread; no story: no request to quote the player.
    const open = buildGrowPrompt({ lang: 'th', size: 'standard', name: 'Mira', sections: { core: 'c' }, transcript: '', focus: 'ความผูกพันกับอาจารย์' });
    assert.ok(!open.prompt.includes('THE STORY SO FAR') && !open.prompt.includes('quote or condense'));
    const found = buildGrowPrompt({ lang: 'en', size: 'standard', name: 'Mira', sections: { core: 'c' }, transcript: 'x', focus: '' });
    assert.ok(found.prompt.includes('not named by the author'));
    assert.ok(!found.prompt.includes('ref: focus'));
});

test('v0.10.0 stripBotCodeNoise removes style/script/svg/iframe/base64/fenced code and residual HTML', async () => {
    const { stripBotCodeNoise } = await import('../core.js');
    const messy = [
        '<style>.card { color: red; }</style>',
        '<script>alert(1)</script>',
        '<svg viewBox="0 0 10 10"><path d="M0 0"/></svg>',
        '<iframe src="https://example.com"></iframe>',
        'Avatar: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA',
        '```html\n<div class="banner">noise</div>\n```',
        '<div class="wrap"><b>Kingdom of Valen</b> — port city</div>',
    ].join('\n');
    const clean = stripBotCodeNoise(messy);
    assert.ok(clean.includes('Kingdom of Valen'));
    assert.ok(!clean.includes('color: red'));
    assert.ok(!clean.includes('alert(1)'));
    assert.ok(!clean.includes('<svg'));
    assert.ok(!clean.includes('<iframe'));
    assert.ok(!clean.includes('base64'));
    assert.ok(!clean.includes('banner'));
    assert.ok(!clean.includes('<div'));
});

test('v0.10.0 extractConstantLore reads ST World Info and embedded character_book, filters secrets, respects maxChars', async () => {
    const { extractConstantLore } = await import('../core.js');
    const stWorld = {
        0: { comment: 'Capital City', constant: true, disable: false, content: '<style>a{}</style>Port of Iron and Salt.' },
        1: { comment: 'Keyword Only', constant: false, disable: false, content: 'Should not appear.' },
        2: { comment: 'Disabled Entry', constant: true, disable: true, content: 'Disabled.' },
        3: { comment: 'GM-Only Secret Plot', constant: true, disable: false, content: 'The Duke is a lich.' },
        4: { comment: 'System Rules', constant: true, disable: false, content: 'Roll 1d20.' },
    };
    const out1 = extractConstantLore(stWorld, 2200);
    assert.ok(out1.includes('[Capital City]\nPort of Iron and Salt.'));
    assert.ok(!out1.includes('Should not appear'));
    assert.ok(!out1.includes('Disabled'));
    assert.ok(!out1.includes('lich'));
    assert.ok(!out1.includes('Roll 1d20'));

    const embedded = [
        { name: 'Guilds', constant: true, enabled: true, content: '<b>Salt Guild</b> controls river tolls.' },
        { name: 'Spoiler Twist', constant: true, enabled: true, content: 'Hidden betrayer.' },
        { name: 'Off Entry', constant: true, enabled: false, content: 'Inactive.' },
        { name: 'Long History', constant: true, enabled: true, content: 'A'.repeat(300) },
    ];
    const out2 = extractConstantLore(embedded, 140);
    assert.ok(out2.includes('[Guilds]\nSalt Guild controls river tolls.'));
    assert.ok(!out2.includes('Hidden betrayer'));
    assert.ok(!out2.includes('Inactive'));
    assert.ok(out2.length <= 140);
});

test('v0.10.0 sanitizeCadenceContext supports v0.5.6 payload, legacy 4-field grounding, and strips secret fields', async () => {
    const { sanitizeCadenceContext } = await import('../core.js');
    assert.equal(sanitizeCadenceContext(null), null);

    const full = sanitizeCadenceContext({
        schemaVersion: 1,
        hasPreflight: true,
        cardKind: 'world',
        grounding: {
            theme_tone: 'Court intrigue',
            period_era: 'Late Song dynasty',
            setting: 'Imperial river port',
            logic_boundaries: 'Low martial qi, no resurrection',
        },
        worldFabric: {
            card_kind: 'world',
            social_strata: 'Nine Clans, Salt Guild, Censorate',
            culture_naming: 'Surname-first Chinese names',
            protagonist_hooks: '{{user}} as a junior auditor',
        },
        toggles: { writingStyle: 'wuxia', resistance: 'prove', pov: 'third', hudTheme: 'oriental' },
        tags: ['Politics', 'Story'],
        oppositionSurface: 'Salt Guild tariff dispute',
        ouroboros_seed_en: 'SECRET MASTERMIND',
    });
    assert.equal(full.hasPreflight, true);
    assert.equal(full.cardKind, 'world');
    assert.equal(full.worldFabric.social_strata, 'Nine Clans, Salt Guild, Censorate');
    assert.equal('ouroboros_seed_en' in full, false);
    assert.equal(JSON.stringify(full).includes('SECRET MASTERMIND'), false);

    // Legacy 4-field grounding (Cadence < 0.5.6)
    const legacy = sanitizeCadenceContext({
        grounding: { theme_tone: 'Victorian mystery', period_era: '1890s London', setting: '', logic_boundaries: '' },
    });
    assert.equal(legacy.hasPreflight, true);
    assert.equal(legacy.cardKind, 'character');
    assert.equal(legacy.grounding.period_era, '1890s London');
});

test('v0.10.0 cadenceWorldBlock, world-card ASYMMETRY, world-legal WILD ideas, and zero raw macro leaks', async () => {
    const { sanitizeCadenceContext } = await import('../core.js');
    const { cadenceWorldBlock, charBlock, buildGrowPrompt } = await import('../prompts.js');

    const cad = sanitizeCadenceContext({
        hasPreflight: true,
        cardKind: 'world',
        grounding: {
            theme_tone: 'Court intrigue',
            period_era: '1890s Victorian London',
            setting: 'Fog-bound docks and Parliament',
            logic_boundaries: 'Strictly realistic historical, no magic or supernatural',
        },
        worldFabric: {
            card_kind: 'world',
            social_strata: 'Peers, dockworkers, Scotland Yard',
            culture_naming: 'Victorian English surnames and titles',
            protagonist_hooks: '{{user}} as a junior clerk or disgraced heir',
        },
        toggles: { writingStyle: 'court' },
        tags: ['Politics', 'Mystery'],
        oppositionSurface: 'Port tariff inquiry targeting {{user}}',
    });

    const wb = cadenceWorldBlock(cad);
    assert.ok(wb.includes('WORLD SETTING & RULES'));
    assert.ok(wb.includes('Social Strata: Peers, dockworkers, Scotland Yard'));
    assert.ok(wb.includes('Narrative Style: court'));
    assert.ok(wb.includes('[[user]]'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(wb), 'cadenceWorldBlock must not leak raw macros');

    const worldCard = { name: 'London 1890', text: 'Narrator for {{user}} in London.', greeting: 'Rain falls on {{user}}.', constantLore: 'Raw lore should be skipped when Cadence is active.' };
    const cbWithCad = charBlock(worldCard, '', cad);
    assert.ok(cbWithCad.includes('STORY WORLD / NARRATOR CARD'));
    assert.ok(!cbWithCad.includes('WORLD LORE (constant setting context'), 'skip raw Constant Lore when Cadence Pre-Flight is active');

    const cbFallback = charBlock(worldCard, '', null);
    assert.ok(cbFallback.includes('WORLD LORE (constant setting context'));

    const specsWorld = blockSpecs('standard', { worldCard: true, writingStyle: 'court' });
    assert.ok(specsWorld.asymmetry.includes('society, factions, or peers'));
    assert.ok(specsWorld.voice.includes('court'));

    const ideas = buildIdeasPrompt({ lang: 'en', charCard: worldCard, mix: 'wild', cadenceCtx: cad });
    assert.ok(ideas.prompt.includes('WORLD-LEGAL'));
    assert.ok(!ideas.prompt.includes('not human, not alone, not from this time'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(ideas.prompt));

    const weave = buildWeavePrompt({ lang: 'en', size: 'standard', name: 'Clara', notes: 'notes for {{user}}', sections: {}, charCard: worldCard, cadenceCtx: cad, withNames: true });
    assert.ok(weave.prompt.includes('WORLD SETTING & RULES'));
    assert.ok(weave.prompt.includes('Victorian English surnames and titles'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(weave.prompt));

    const names = buildNamesPrompt({ lang: 'en', notes: '', sections: {}, charCard: worldCard, cadenceCtx: cad });
    assert.ok(names.prompt.includes('Victorian English surnames and titles'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(names.prompt));

    const lore = buildLorePrompt({ lang: 'en', size: 'standard', name: 'Clara', notes: 'n', sections: { core: 'c' }, charCard: worldCard, cadenceCtx: cad });
    assert.ok(lore.prompt.includes('WORLD SETTING & RULES'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(lore.prompt));

    const grow = buildGrowPrompt({ lang: 'en', size: 'rich', name: 'Clara', sections: { core: 'c' }, transcript: 'Clara: hi', focus: 'guild', charCard: worldCard, cadenceCtx: cad });
    assert.ok(grow.prompt.includes('WORLD SETTING & RULES'));
    assert.ok(!/\{\{\s*(user|char)\s*\}\}/i.test(grow.prompt));
});


test('A03: every prompt builder gets the selected freedom level, independent of the sheet size', () => {
    const builders = [
        buildWeavePrompt, buildIdeasPrompt, buildNamesPrompt, buildNameMeaningPrompt,
        buildNameGimmickPrompt, buildCondensePrompt, buildMinePrompt, buildEvolvePrompt,
        buildGrowPrompt, buildLorePrompt,
    ];
    const charCard = { name: 'Iris', text: 'Historical court' };
    const stats = styleStats([{ is_user: true, mes: 'I can pay tomorrow.' }]);
    const sections = { core: 'คุณหนูตกอับ สุภาพ ไม่ชอบพึ่งใคร' };
    for (const freedom of [...FREEDOM_LEVELS, 'invalid']) {
        for (const size of Object.keys(SIZES)) {
            const input = { lang: 'th', size, freedom, name: 'Mira', sections, stats, charCard };
            const label = freedomKey(freedom).toUpperCase();
            for (const build of builders) {
                assert.ok(build(input).systemPrompt.includes(`CREATIVE FREEDOM (${label}`), build.name);
            }
            const { systemPrompt, prompt } = buildWeavePrompt(input);
            assert.match(prompt, new RegExp(`under about ${SIZES[size].tokens} tokens`));
            assert.ok(prompt.includes(`TENSION: at most ${SIZES[size].lines.tension} lines (zero is fine)`));
            assert.ok(prompt.includes(`ASYMMETRY: at most ${SIZES[size].lines.asymmetry} lines (zero is fine)`));
            if (freedom === 'open') assert.match(systemPrompt, /Leave unstated deep causes, backstory, relationships/);
            assert.doesNotMatch(prompt, /private secret|secret worth discovering|marry|wedding/i);
        }
    }
});

test('A04: Open keeps author facts, the locked role and the narrator’s setting', async () => {
    const { extractConstantLore } = await import('../core.js');
    const constantLore = extractConstantLore([
        { comment: 'GM-only plans', constant: true, content: 'PRIVATE_DOCK_PLOT' },
        { comment: 'Town records', constant: true, content: 'Guild members handwrite their records.' },
    ]);
    const charCard = {
        name: 'Narrator', text: 'An eighteenth-century port with no magic.',
        role: '{{user}} is the guild’s apprentice.', roleLocked: true, constantLore,
    };
    const input = { lang: 'th', name: 'Mira', premise: 'ผู้รักษาบัญชี', notes: 'เคยหมั้นแล้ว', charCard, freedom: 'open' };
    const { systemPrompt, prompt } = buildWeavePrompt(input);
    assert.match(prompt, /เคยหมั้นแล้ว/);
    assert.match(prompt, /FIXED BY THE CARD/);
    assert.match(prompt, /eighteenth-century port with no magic/);
    assert.match(prompt, /Guild members handwrite their records/);
    assert.match(prompt.split('ASYMMETRY:')[1].split('RULES:')[0], /society, factions, or peers/);
    assert.doesNotMatch(prompt, /PRIVATE_DOCK_PLOT|\{\{user\}\}/);
    assert.match(systemPrompt, /Preserve the author's facts, identity, relationships and deliberate gaps/);
    assert.match(systemPrompt, /return only <<CONFLICT>>/);
    assert.match(buildWeavePrompt({ ...input, charCard: { ...charCard, roleLocked: false } }).prompt, /DEFAULT ROLE/);
});

test('A05: a scoped rewrite ignores other blocks and preserves empty or overflowing existing layers', () => {
    const base = {
        ...emptySections(),
        voice: 'A familiar voice.',
        asymmetry: 'Only {{user}} knows the meeting time.',
        tension: 'First known fact.\nA second known fact.',
    };
    const scoped = buildWeavePrompt({ lang: 'en', sections: base, keys: ['voice'], freedom: 'open' });
    assert.doesNotMatch(scoped.prompt, /<<TENSION>>|<<ASYMMETRY>>/);
    const reply = [
        '<<VOICE>>Calls [[char]] by title.<</VOICE>>',
        '<<ASYMMETRY>><</ASYMMETRY>>',
        '<<TENSION>>New line.\nFirst known fact.\nSecond known fact.<</TENSION>>',
    ].join('\n');
    const voice = planLayerUpdate(base, parseTagged(reply, ['voice']), ['voice'], 'lean');
    const voicePatch = { voice: unmaskMacros(voice.patch.voice) };
    assert.deepEqual(applyPatch(base, voicePatch), { ...base, voice: 'Calls {{char}} by title.' });
    const optional = parseTagged(reply, ['asymmetry', 'tension'], { includeEmpty: true });
    assert.equal(optional.asymmetry, '');
    const result = planLayerUpdate(base, optional, ['asymmetry', 'tension'], 'lean');
    assert.deepEqual(result, { patch: {}, kept: ['tension'] });
    assert.deepEqual(applyPatch(base, result.patch), base);
    assert.equal(planLayerUpdate({}, optional, ['tension'], 'lean').patch.tension, 'New line.\nFirst known fact.');
});

test('full Weave grounds LOOK in the individual and allows a brief description', () => {
    const cases = [
        ['Creditor in a coastal market', 'Visits the quay every morning to negotiate payment in person.'],
        ['Princess in a mountain court', 'Spends mornings walking the terraces with her aunt.'],
        ['Virologist in a modern hospital', 'Starts the day briefing the clinical team in a conference room.'],
    ];
    for (const [premise, notes] of cases) {
        const { prompt } = buildWeavePrompt({ lang: 'en', size: 'lean', premise, notes, sections: emptySections() });
        assert.ok(prompt.includes(premise));
        assert.ok(prompt.includes(notes));
        assert.match(prompt, /<<CORE>>[\s\S]*<<LOOK>>/);
        assert.doesNotMatch(prompt, /CURRENT DRAFT|signs of a trade/);
        assert.match(prompt, new RegExp(`LOOK: at most ${SIZES.lean.lookWords} words`));
        assert.match(prompt, /Ground visible details in \[\[user\]\]'s established traits, specific circumstances, and setting/);
        assert.match(prompt, /rank alone is insufficient evidence for stains, wear, or body marks/);
        assert.match(prompt, /When evidence is sparse, keep LOOK brief/);
    }
});

test('Weave and LOOK regeneration qualify draft carryover and preserve explicit author details', () => {
    const oldLook = 'Ink stains on both cuffs.';
    const authorDetail = '{{user}} wears a blue coat with ink on the left sleeve.';
    const input = { lang: 'en', notes: authorDetail, sections: { look: oldLook }, premise: 'Creditor in a coastal market' };

    for (const keys of [SECTION_KEYS, ['look']]) {
        for (const premise of [input.premise, '']) {
            const { prompt } = buildWeavePrompt({ ...input, keys, premise });
            assert.ok(prompt.includes(oldLook));
            assert.match(prompt, /\[\[user\]\] wears a blue coat with ink on the left sleeve\./);
            assert.doesNotMatch(prompt, /\{\{user\}\}|signs of a trade/);
            assert.match(prompt, /For LOOK, keep deliberate author details and established facts about \[\[user\]\]/);
            assert.match(prompt, /Drop unsupported stock embellishments from the earlier wording/);
            assert.match(prompt, /Preserve explicit appearance facts the author supplied/);
            assert.match(prompt, /rank alone is insufficient evidence for stains, wear, or body marks/);
            assert.match(prompt, /<<LOOK>>\n\(look content\)\n<<\/LOOK>>/);
            if (keys.length === 1) assert.deepEqual(prompt.match(/<<[A-Z]+>>/g), ['<<LOOK>>']);
        }
    }

    const voice = buildWeavePrompt({ ...input, keys: ['voice'] });
    assert.doesNotMatch(voice.prompt, /For LOOK,|<<LOOK>>/);
});

test('A06: condensation uses ceilings, style examples do not establish facts and Lore can decline', () => {
    const input = {
        lang: 'th', size: 'lean', freedom: 'open', name: 'Mira',
        sections: { tension: 'นางคิดว่าเขาอาจเชื่อใจนาง', samples: '(angry) พอ', rules: 'จบด้วยคำถาม' },
        stats: styleStats([{ is_user: true, mes: 'พรุ่งนี้ค่อยคุย' }]),
        transcript: 'พรุ่งนี้ค่อยคุย',
    };
    const condense = buildCondensePrompt(input);
    assert.match(condense.prompt, /นางคิดว่าเขาอาจเชื่อใจนาง/);
    assert.match(condense.systemPrompt, /Preserve hedges and who holds each viewpoint/);
    assert.doesNotMatch(condense.prompt, /exactly \d+ lines/);
    assert.match(condense.prompt, /SAMPLES: at most 3 lines/);
    assert.match(buildGrowPrompt(input).prompt, /RULES: at most 3 short imperative lines/);
    assert.match(buildMinePrompt(input).systemPrompt, /Sample lines illustrate voice and establish no events/);
    assert.match(buildNameMeaningPrompt(input).systemPrompt, /a name alone establishes no fate, power, curse or hidden tie/);
    const lore = buildLorePrompt(input);
    assert.match(lore.prompt, /Suggest up to 6/);
    assert.match(lore.prompt, /output only @@NONE/);
    assert.deepEqual(parseLoreReply(' \`\`\`text\r\n@@NONE\r\n\`\`\` '), { kind: 'none' });
    assert.deepEqual(parseLoreReply('unreadable reply'), { kind: 'invalid' });
    assert.deepEqual(parseLoreReply('@@NONE\n@@ENTRY | Guild | ledger\nThey copy ledgers.'), { kind: 'invalid' });
    assert.deepEqual(parseLoreReply('@@ENTRY | Guild | ledger\nThey copy ledgers.'), {
        kind: 'entries', entries: [{ title: 'Guild', keys: ['ledger'], content: 'They copy ledgers.' }],
    });
});
