import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLoreKeys, loreKeyErrors, normalizeKeys, parseLoreExpansion, resolveKeywordLanguage, restoreLoreDraft, splitKeys } from '../lore-plan.js';

function entry(title, primary, secondary = [], logic = 'primary', content = '') {
    return { title, primary, secondary, logic, content };
}

test('K04: Thai substring diagnostics give an example and handle unavailable segmentation', () => {
    const entries = [entry('Medicine', ['มาลี', 'ยา'], [], 'primary', 'เขาพยายามอีกครั้ง')];
    const warnings = checkLoreKeys(entries, { names: ['มาลี'] }).entries[0].warnings;
    assert.deepEqual(warnings.find(issue => issue.code === 'loreSpeakerKey'), {
        code: 'loreSpeakerKey', key: 'มาลี',
    });
    assert.deepEqual(warnings.find(issue => issue.code === 'loreThaiSubstring'), {
        code: 'loreThaiSubstring', key: 'ยา', example: 'พยายาม',
    });
    const limited = checkLoreKeys(entries, { names: ['มาลี'], segmenter: null });
    assert.equal(limited.limitedThaiCheck, true);
    assert.ok(limited.entries[0].warnings.some(issue => issue.code === 'loreSpeakerKey'));
    assert.ok(!limited.entries[0].warnings.some(issue => issue.code === 'loreThaiSubstring'));
    assert.deepEqual(entries[0].primary, ['มาลี', 'ยา']);
});

test('K05: normalize composed spellings and comma variants, without legacy truncation', () => {
    const variants = 'Cafe\u0301，CAFÉ،Valentine、valentine,มาลี';
    assert.deepEqual(normalizeKeys(variants), ['Café', 'Valentine', 'มาลี']);
    assert.deepEqual(normalizeKeys(['Cafe\u0301', 'CAFÉ', 'Valentine']), ['Café', 'Valentine']);
    assert.equal(splitKeys('a,b,c,d,e,f,g,h,i').length, 8);
    assert.equal(normalizeKeys('a,b,c,d,e,f,g,h,i').length, 9);
    assert.equal(loreKeyErrors(entry('Long', normalizeKeys('a,b,c,d,e,f,g,h,i')))[0].code, 'loreKeyLimit');
    assert.equal(resolveKeywordLanguage('unexpected', '', 'th'), 'Thai');
    const oldChat = { is_user: true, mes: 'ภาษาไทย'.repeat(100) };
    const newestChat = Array.from({ length: 20 }, () => ({ is_user: true, mes: 'The shop is open.' }));
    assert.equal(resolveKeywordLanguage('auto', '', 'th', [oldChat, ...newestChat]), 'English');
    assert.equal(resolveKeywordLanguage('auto', '', 'th', [{ is_user: true, mes: 'งานวิวาห์ wedding' }]), 'Thai + English');
});

test('K06: reject invalid key groups and preserve conditional and legacy regex drafts', () => {
    for (const [invalid, code] of [
        [entry('Missing primary', []), 'loreMissingPrimary'],
        [entry('Missing secondary', ['ledger'], [], 'and_any'), 'loreMissingSecondary'],
        [entry('Unused secondary', ['ledger'], ['gate']), 'loreUnusedSecondary'],
        [entry('Unknown logic', ['ledger'], [], 'or'), 'loreUnknownLogic'],
        [entry('Regex', ['/ledger/i']), 'loreLiteralKey'],
        [entry('Overflow', ['ledger'], normalizeKeys('a,b,c,d,e,f,g,h,i'), 'and_any'), 'loreKeyLimit'],
    ]) assert.ok(loreKeyErrors(invalid).some(issue => issue.code === code), code);
    assert.equal(restoreLoreDraft([{ keysText: '/ledger/i' }])[0].primary[0], '/ledger/i');
    assert.equal(restoreLoreDraft([entry('Unknown logic', ['ledger'], [], 'or')])[0].logic, 'or');
    assert.deepEqual(parseLoreExpansion('@@ENTRY | Lore | /ledger/i\nContent.'), { kind: 'invalid' });
    assert.deepEqual(loreKeyErrors(entry('Wedding', ['แต่งงาน'], ['ใช้หนี้'], 'and_any')), []);
});

test('K06: warn on overlap, common keys, macros, and other entries without changing them', () => {
    const proposal = entry('Entry', ['Ledger', 'the', '123', '{{char}}'], ['ledger'], 'and_any');
    const book = entry('Old book entry', ['ledger', '/ledger/i']);
    const sibling = entry('Another draft', ['ledger']);
    const checks = checkLoreKeys([proposal, sibling], { bookEntries: [book] });
    assert.deepEqual(checks.entries[0].errors, []);
    const warnings = checks.entries[0].warnings;
    assert.ok(warnings.some(issue => issue.code === 'loreBothGroups' && issue.key === 'Ledger'));
    assert.ok(warnings.some(issue => issue.code === 'loreSharedKey' && issue.example.includes('Old book entry') && issue.example.includes('Another draft')));
    assert.ok(warnings.some(issue => issue.code === 'loreSpeakerKey' && issue.key === '{{char}}'));
    assert.ok(warnings.some(issue => issue.code === 'loreBroadKey' && issue.key === '123'));
    assert.ok(warnings.some(issue => issue.code === 'loreBroadKey' && issue.key === 'the'));
    assert.deepEqual(book.primary, ['ledger', '/ledger/i']);
});
