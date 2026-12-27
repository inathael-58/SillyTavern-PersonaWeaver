import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseLoreDestination, nextLoreBookName, planLoreMerge } from '../lore-plan.js';

const snapshot = {
    book: 'Journal',
    source: 'Journal',
    data: {
        entries: {
            7: { uid: 7, comment: 'Trade', content: 'The guild keeps a record of shipments at the port.', key: ['ledger', 'my key', '/old/i'], disable: true },
        },
    },
};

function proposal(fields = {}) {
    return { title: 'Trade', content: 'They log shipments.', primary: ['Ledger', 'shipments'], secondary: [], logic: 'primary', ...fields };
}

test('S01: suggest the closest UID by prose but require a resolution for any update', () => {
    const row = proposal({ title: 'Records', content: 'The guild keeps a record of shipments at the old port.', primary: ['refinery'] });
    const match = planLoreMerge(snapshot, [row]).operations[0];
    assert.equal(match.action, 'conflict');
    assert.deepEqual(match.candidates, [{ book: 'Journal', uid: '7', title: 'Trade', disabled: true }]);
    assert.equal(planLoreMerge(snapshot, [row], [{ action: 'create' }]).operations[0].action, 'create');
    assert.equal(planLoreMerge(snapshot, [row], [{ action: 'skip' }]).operations[0].action, 'skip');
});

test('S02: key changes add literal keys, keep manual keys, and require explicit removal', () => {
    const approve = { action: 'update', book: 'Journal', uid: 7, fields: ['primary'] };
    const plan = planLoreMerge(snapshot, [proposal()], [approve]);
    assert.deepEqual(plan.operations[0].patch, { key: ['ledger', 'my key', '/old/i', 'shipments'] });
    assert.deepEqual(plan.operations[0].diff[0].removed, []);

    const removed = planLoreMerge(snapshot, [proposal()], [{ ...approve, removePrimary: ['MY KEY', '/old/i'] }]);
    assert.deepEqual(removed.operations[0].patch, { key: ['ledger', '/old/i', 'shipments'] });
    assert.deepEqual(removed.operations[0].diff[0], {
        field: 'key', before: ['ledger', 'my key', '/old/i'], after: ['ledger', '/old/i', 'shipments'],
        added: ['shipments'], removed: ['my key'],
    });
    removed.operations[0].diff[0].before.push('changes only the diff');
    assert.deepEqual(snapshot.data.entries[7].key, ['ledger', 'my key', '/old/i']);

    const duplicate = planLoreMerge(snapshot, [proposal(), proposal()], [approve, approve]);
    assert.equal(duplicate.operations[1].reason, 'invalid-target');
});

test('S02: repeat a primary-only save against a legacy entry without creating a duplicate', () => {
    const entry = { uid: 7, comment: 'Trade', content: 'They log shipments.', key: ['ledger', 'shipments'], selective: true, keysecondary: [] };
    const saved = { ...snapshot, data: { entries: { 7: entry } } };
    const again = planLoreMerge(saved, [proposal()]);
    assert.deepEqual(again.operations, [{ index: 0, title: 'Trade', action: 'skip', reason: 'unchanged', uid: '7', disabled: false }]);
});

test('S03: reserve names from other bindings and require an explicit shared-book choice', () => {
    assert.equal(nextLoreBookName('Journal', ['journal', 'Journal 2']), 'Journal 3');
    const context = { linkedBook: 'Journal', sharedBooks: ['JOURNAL'], names: ['Journal', 'Journal 2'] };
    assert.deepEqual(chooseLoreDestination(context), { book: 'Journal 3', source: 'Journal', mode: 'copy', requiresChoice: true });
    assert.deepEqual(chooseLoreDestination({ ...context, sharedChoice: 'copy' }), { book: 'Journal 3', source: 'Journal', mode: 'copy', requiresChoice: false });
    assert.deepEqual(chooseLoreDestination({ ...context, sharedChoice: 'update-shared' }), { book: 'Journal', source: 'Journal', mode: 'update' });
    assert.deepEqual(chooseLoreDestination({ base: 'Journal', seedBook: 'Source', hasChanges: false }), { book: 'Source', source: '', mode: 'keep' });
    assert.deepEqual(chooseLoreDestination({ base: 'Journal', names: ['Journal'] }), { book: 'Journal 2', source: '', mode: 'create' });
});

test('S04: changing a secondary rule needs a matching approved key change', () => {
    const row = proposal({ logic: 'and_any', secondary: ['debt'] });
    const approve = { action: 'update', book: 'Journal', uid: 7 };
    const invalid = planLoreMerge(snapshot, [row], [{ ...approve, fields: ['logic'] }]);
    assert.equal(invalid.operations[0].reason, 'invalid-key-patch');

    const valid = planLoreMerge(snapshot, [row], [{ ...approve, fields: ['logic', 'secondary'] }]);
    assert.deepEqual(valid.operations[0].patch, { keysecondary: ['debt'], selective: true, selectiveLogic: 0 });

    const added = planLoreMerge({ book: 'New', source: '', data: { entries: {} } }, [
        proposal({ title: 'Trade one', priority: 'low' }),
        proposal({ title: 'Trade two' }),
        proposal({ title: 'Trade three', priority: 'high' }),
    ]);
    assert.deepEqual(added.operations.map(row => row.fields.order), [90, 100, 110]);
});

test('S05: never plan to create when a previously linked source failed to load', () => {
    const missing = { ...snapshot, data: null };
    assert.equal(planLoreMerge(missing, [proposal()], [{ action: 'create' }]).operations[0].reason, 'missing-source');
});

test('S02: apply caps only to changed key lists and preserve large manual groups', () => {
    const manual = Array.from({ length: 9 }, (_, i) => `manual key ${i + 1}`);
    const plan = (entry, row, fields) => planLoreMerge({
        ...snapshot, data: { entries: { 7: { ...snapshot.data.entries[7], ...entry } } },
    }, [row], [{ action: 'update', book: 'Journal', uid: 7, fields }]).operations[0];

    const withSecondary = plan({ key: manual },
        proposal({ logic: 'and_any', secondary: ['debt'] }), ['logic', 'secondary']);
    assert.equal(withSecondary.action, 'update');
    assert.deepEqual(withSecondary.patch, { keysecondary: ['debt'], selective: true, selectiveLogic: 0 });

    const withPrimary = plan({ keysecondary: manual, selective: true },
        proposal({ logic: 'and_any', secondary: ['debt'] }), ['primary']);
    assert.equal(withPrimary.action, 'update');
    assert.deepEqual(withPrimary.patch.key, ['ledger', 'my key', '/old/i', 'shipments']);
    assert.equal(Object.hasOwn(withPrimary.patch, 'keysecondary'), false);

    const overCapPrimary = plan({ key: manual }, proposal(), ['primary']);
    assert.equal(overCapPrimary.reason, 'invalid-key-patch');
    const overCapSecondary = plan({ keysecondary: manual, selective: true },
        proposal({ logic: 'and_any', secondary: ['debt'] }), ['secondary']);
    assert.equal(overCapSecondary.reason, 'invalid-key-patch');
});

test('S02: match padded existing keys for deduplication and explicit removal', () => {
    const key = [' ledger ', ' hand-added ', ' /old/i '];
    const old = { ...snapshot, data: { entries: { 7: { ...snapshot.data.entries[7], key } } } };
    const approve = { action: 'update', book: 'Journal', uid: 7, fields: ['primary'] };

    const added = planLoreMerge(old, [proposal()], [approve]).operations[0];
    assert.deepEqual(added.patch.key, [...key, 'shipments']);
    assert.deepEqual(added.diff[0].added, ['shipments']);
    assert.deepEqual(added.diff[0].removed, []);

    const removed = planLoreMerge(old, [proposal()], [{ ...approve, removePrimary: ['Ledger', '/old/i'] }]).operations[0];
    assert.deepEqual(removed.patch.key, [' hand-added ', ' /old/i ', 'shipments']);
    assert.deepEqual(removed.diff[0].removed, [' ledger ']);
    assert.deepEqual(old.data.entries[7].key, key);
});
