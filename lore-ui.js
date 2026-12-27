// Render Step 4 cards. The overlay handles their delegated events.

import { isRegexKey } from './lore-plan.js';

function keyEditor(entry, field, { t, esc, dis }) {
    const unknown = !['primary', 'and_any'].includes(entry.logic);
    const secondaryVisible = entry.logic === 'and_any' || entry.secondary.length || entry.secondaryText;
    return `
<label class="pw-field">${esc(t.lorePrimaryKeys)}
  <input class="text_pole" data-field="${field}:keys" value="${esc(entry.primaryText ?? entry.primary.join(', '))}" placeholder="${esc(t.loreEntryKeys)}" ${dis}>
</label>
<label class="pw-field">${esc(t.loreKeyLogic)}
  <select class="text_pole" data-field="${field}:logic" ${dis}>
    ${unknown ? `<option disabled selected>${esc(t.loreUnknownLogic)}</option>` : ''}
    <option value="primary" ${entry.logic === 'primary' ? 'selected' : ''}>${esc(t.lorePrimaryOnly)}</option>
    <option value="and_any" ${entry.logic === 'and_any' ? 'selected' : ''}>${esc(t.loreSecondaryKeys)}</option>
  </select>
</label>
${secondaryVisible ? `
<label class="pw-field">${esc(t.loreSecondaryInput)}
  <input class="text_pole" data-field="${field}:secondary" value="${esc(entry.secondaryText ?? entry.secondary.join(', '))}" placeholder="${esc(t.loreEntryKeys)}" ${dis}>
</label>
${entry.logic === 'and_any' ? `<div class="pw-hint">${esc(t.loreAndAnyHint)}</div>` : ''}` : ''}`;
}

export function loreCheckMarkup(check, { t, esc, fmt }) {
    if (!check.errors.length && !check.warnings.length) return '';
    return `<ul class="pw-hint pw-lore-checks">${[...check.errors, ...check.warnings].map((issue, i) =>
        `<li${i < check.errors.length ? ' class="pw-lore-key-error"' : ''}>${esc(fmt(t[issue.code], { key: issue.key ?? '', example: issue.example || t.loreUntitled }))}</li>`).join('')}</ul>`;
}

export function loreAddLabel(check, t) {
    return check.warnings.length && !check.errors.length ? t.loreAddWithWarnings : t.loreAddProposal;
}

const PLAN_STATUS = {
    create: 'lorePlanCreate', update: 'lorePlanUpdate', skip: 'lorePlanSkip', conflict: 'lorePlanConflict',
};

const PLAN_REASON = {
    user: 'lorePlanSkippedByUser', unchanged: 'lorePlanUnchanged', 'choose-target': 'lorePlanChooseTarget',
    'choose-fields': 'lorePlanChooseFields', 'invalid-entry': 'lorePlanInvalidEntry',
    'invalid-key-patch': 'lorePlanInvalidPatch', 'invalid-target': 'lorePlanChooseTarget',
    'missing-source': 'loreReviewStale', 'invalid-resolution': 'lorePlanChooseTarget',
};

const SECONDARY_LOGIC_LABELS = { 0: 'AND ANY', 1: 'NOT ALL', 2: 'NOT ANY', 3: 'AND ALL' };

export function lorePlanStatusMarkup(row, { t, esc, fmt }) {
    const reason = PLAN_REASON[row.reason];
    const reasonLine = reason ? `<div class="pw-hint">${esc(t[reason])}</div>` : '';
    const uidLine = row.uid != null ? `<div>${esc(fmt(t.lorePlanUid, { uid: row.uid }))}</div>` : '';
    if (row.action !== 'update') return uidLine + reasonLine;
    const fields = {
        comment: t.loreEntryTitle, content: t.loreEntryContent, selective: t.loreKeyLogic,
        selectiveLogic: t.loreKeyLogic, disable: t.lorePlanAvailability,
        key: t.lorePrimaryKeys, keysecondary: t.loreSecondaryInput,
    };
    const display = (value, field) => {
        if (field === 'disable') return value ? t.lorePlanDisabled : t.lorePlanEnabled;
        if (field === 'selective') return value ? t.loreSecondaryKeys : t.lorePrimaryOnly;
        if (field === 'selectiveLogic' && Object.hasOwn(SECONDARY_LOGIC_LABELS, value)) return SECONDARY_LOGIC_LABELS[value];
        return String(value ?? '') || t.lorePlanNone;
    };
    const changesSelective = row.diff.some(change => change.field === 'selective');
    const changes = row.diff.filter(change => change.field !== 'selectiveLogic' || !changesSelective).map(change => {
        const { field, before, after, added, removed } = change;
        const detail = added
            ? `<span>${esc(fmt(t.lorePlanKeysAdded, { keys: added.join(', ') || t.lorePlanNone }))}</span>
               <span>${esc(fmt(t.lorePlanKeysRemoved, { keys: removed.join(', ') || t.lorePlanNone }))}</span>`
            : `<span>${esc(fmt(t.lorePlanBefore, { value: display(before, field) }))}</span>
               <span>${esc(fmt(t.lorePlanAfter, { value: display(after, field) }))}</span>`;
        return `<div><strong>${esc(fields[field] ?? field)}</strong>${detail}</div>`;
    }).join('');
    return `${uidLine}
        ${row.disabled ? `<div class="pw-hint">${esc(t.lorePlanDisabled)}</div>` : ''}
        <div class="pw-lore-diff">${changes}</div>`;
}

export function loreReviewSummaryMarkup(plan, { t, esc, fmt, dis }) {
    return `
<div class="pw-hint" role="status">${esc(fmt(t.lorePlanTotals, plan.counts))}</div>
${plan.confirmed
    ? `<div role="status">${esc(t.loreReviewConfirmed)}</div>`
    : `<button class="menu_button pw-primary" data-act="loreReviewConfirm" ${dis || (plan.needsChoice || plan.counts.conflict ? 'disabled' : '')}>${esc(t.loreReviewConfirm)}</button>`}`;
}

function targetControls(i, row, { review, t, esc, fmt, dis }) {
    const resolution = review.resolutions[i];
    const value = resolution?.action === 'update' ? 'uid:' + resolution.uid : resolution?.action ?? 'auto';
    const options = (key, label) => `<option value="${esc(key)}" ${key === value ? 'selected' : ''}>${esc(label)}</option>`;
    const originals = review.snapshot.data.entries;
    const candidates = new Set((row.candidates ?? []).map(item => item.uid));
    const existing = resolution?.action === 'update' ? originals[resolution.uid] : null;
    const base = `loreResolution:${i}`;
    const check = (field, checked, label) => `
<label class="pw-check">
  <input type="checkbox" data-field="${field}" ${checked ? 'checked' : ''} ${dis}>
  <span>${esc(label)}</span>
</label>`;
    const fields = [
        ['title', t.loreEntryTitle], ['content', t.loreEntryContent], ['primary', t.lorePrimaryKeys],
        ['secondary', t.loreSecondaryInput], ['logic', t.loreKeyLogic],
    ];
    const removals = (kind, keys) => Array.isArray(keys) && keys.length ? `
<div class="pw-hint">${esc(fmt(t.lorePlanExistingKeys, { keys: keys.join(', ') }))}</div>
${keys.map((key, k) => typeof key === 'string' && key.trim() && !isRegexKey(key.trim())
        ? check(`${base}:${kind}:${k}`, resolution[kind]?.includes(key), fmt(t.lorePlanRemoveKey, { key })) : '').join('')}` : '';
    return `
<label class="pw-field">${esc(t.lorePlanTarget)}
  <select class="text_pole" data-field="${base}:action" ${dis}>
    ${options('auto', t.lorePlanAuto)}
    ${options('create', t.lorePlanSeparate)}
    ${options('skip', t.lorePlanSkip)}
    ${Object.entries(originals).filter(([, old]) => old).map(([uid, old]) => options('uid:' + uid,
        [fmt(t.lorePlanUid, { uid }), old.comment || t.loreUntitled,
            ...(old.disable ? [t.lorePlanDisabled] : []), ...(candidates.has(uid) ? [t.lorePlanSuggested] : [])].join(' · '))).join('')}
  </select>
</label>
${existing ? `
<div class="pw-lore-review-fields">
  <strong>${esc(t.lorePlanChooseFields)}</strong>
  ${fields.map(([field, label]) => check(`${base}:field:${field}`, resolution.fields.includes(field), label)).join('')}
  ${removals('removePrimary', existing.key)}
  ${removals('removeSecondary', existing.keysecondary)}
  <label class="pw-field">${esc(t.lorePlanAvailability)}
    <select class="text_pole" data-field="${base}:disable" ${dis}>
      <option value="keep">${esc(existing.disable ? t.lorePlanKeepDisabled : t.lorePlanKeepEnabled)}</option>
      <option value="enable" ${resolution.disabled === false ? 'selected' : ''}>${esc(t.lorePlanEnabled)}</option>
      <option value="disable" ${resolution.disabled === true ? 'selected' : ''}>${esc(t.lorePlanDisabled)}</option>
    </select>
  </label>
</div>` : ''}`;
}

function loreCard(entry, i, check, options, proposal = false) {
    const { t, esc, fmt, dis, plan } = options;
    const id = `${proposal ? 'loreProposal' : 'lore'}:${i}`;
    const row = proposal ? null : plan?.operations[i];
    return `
<details class="pw-lore-entry" data-lore-card="${id}" ${i === 0 ? 'open' : ''}>
  <summary><strong>${esc(entry.title || t.loreUntitled)}</strong>
    ${row ? `<span data-lore-status-label="${i}">${esc(t[PLAN_STATUS[row.action]])}</span>` : ''}
  </summary>
  <label class="pw-field">${esc(t.loreEntryTitle)}
    <input class="text_pole" data-field="${id}:title" value="${esc(entry.title)}" ${dis}>
  </label>
  ${keyEditor(entry, id, options)}
  <label class="pw-field">${esc(t.loreEntryContent)}
    <textarea class="text_pole" rows="4" data-field="${id}:content" ${dis}>${esc(entry.content)}</textarea>
  </label>
  <div data-lore-check="${id}">${loreCheckMarkup(check, { t, esc, fmt })}</div>
  ${row ? `${targetControls(i, row, options)}
    <div data-lore-plan-status="${i}">${lorePlanStatusMarkup(row, options)}</div>` : ''}
  ${proposal
      ? `<button class="menu_button" data-act="loreAdd:${i}" ${dis || (check.errors.length || !entry.title.trim() || !entry.content.trim() ? 'disabled' : '')}>${esc(loreAddLabel(check, t))}</button>`
      : `<button class="menu_button" data-act="loreRemove:${i}" ${dis}>${esc(t.loreRemove)}</button>`}
</details>`;
}

export function lorePlanLabel(row, t) {
    return t[PLAN_STATUS[row.action]];
}

function languagePicker({ keywordLanguage, customKeywordLanguage, autoLanguage, t, esc, fmt, dis }) {
    const detected = { Thai: t.langTh, English: t.langEn, 'Thai + English': t.loreKeywordBoth }[autoLanguage];
    const labels = {
        auto: detected ? fmt(t.loreKeywordAuto, { language: detected }) : t.langAuto,
        th: t.langTh, en: t.langEn, 'th-en': t.loreKeywordBoth, custom: t.loreKeywordCustom,
    };
    const options = Object.entries(labels).map(([key, label]) =>
        `<option value="${key}" ${keywordLanguage === key ? 'selected' : ''}>${esc(label)}</option>`).join('');
    return `
<label class="pw-field">${esc(t.loreKeywordLanguage)}
  <select class="text_pole" data-field="keywordLanguage" ${dis}>${options}</select>
</label>
${keywordLanguage === 'custom' ? `
<label class="pw-field">${esc(t.loreKeywordCustomName)}
  <input class="text_pole" data-field="customKeywordLanguage" maxlength="64" value="${esc(customKeywordLanguage)}" ${dis}>
</label>` : ''}`;
}

function changedLoreMarkup({ book, changes }, { t, esc, fmt }) {
    const value = data => data === undefined ? t.lorePlanNone : JSON.stringify(data);
    return `
<details class="pw-lore-entry" open>
  <summary>${esc(fmt(t.loreDataChangedTitle, { book }))}</summary>
  <div class="pw-lore-diff">
    ${changes.map(change => `
    <div>
      <strong>${esc([change.uid == null ? t.loreBookMetadata : fmt(t.lorePlanUid, { uid: change.uid }), change.field].filter(Boolean).join(' · '))}</strong>
      <span>${esc(fmt(t.lorePlanBefore, { value: value(change.before) }))}</span>
      <span>${esc(fmt(t.lorePlanAfter, { value: value(change.after) }))}</span>
    </div>`).join('')}
  </div>
</details>`;
}

function reviewHeader({ entries, review, plan, reviewStale, sharedSource, dataChanges, t, esc, fmt, dis }) {
    if (!entries.length) return '';
    return `
<div class="pw-lore-review">
  <button class="menu_button" data-act="loreReview" ${dis || (review?.status === 'loading' ? 'disabled' : '')}>${esc(t.loreReviewOpen)}</button>
  ${reviewStale ? `<div class="pw-hint">${esc(t.loreReviewStale)}</div>` : ''}
  ${review?.status === 'loading' ? `<div class="pw-hint" role="status">${esc(t.loreBookCheck_loading)}</div>` : ''}
  ${review?.status === 'failed' ? `<div class="pw-hint" role="alert">${esc(review.error)}</div>` : ''}
  ${sharedSource && review ? `
    <label class="pw-field">${esc(t.lorePlanTarget)}
      <select class="text_pole" data-field="loreSharedChoice" ${dis || (review.status === 'loading' ? 'disabled' : '')}>
        <option value="">${esc(t.loreReviewChooseBook)}</option>
        <option value="copy" ${review.sharedChoice === 'copy' ? 'selected' : ''}>${esc(fmt(t.loreReviewCopy, { book: review.copyBook }))}</option>
        <option value="update-shared" ${review.sharedChoice === 'update-shared' ? 'selected' : ''}>${esc(fmt(t.loreReviewShared, { book: sharedSource }))}</option>
      </select>
    </label>` : ''}
  ${review?.earlierBook ? `<div class="pw-hint" role="status">${esc(fmt(t.loreReviewEarlierBook, { book: review.earlierBook }))}</div>` : ''}
  ${dataChanges?.changes.length ? changedLoreMarkup(dataChanges, { t, esc, fmt }) : ''}
  <div data-lore-plan-summary>${plan ? loreReviewSummaryMarkup(plan, { t, esc, fmt, dis }) : ''}</div>
</div>`;
}

export function renderLoreStep(options) {
    const { entries, proposals, loreOn, persona, bookName, seedBook, sharedSource, checks, bookStatus, canCheckBook, t, esc, fmt, dis } = options;
    return `
<label class="pw-check"><input type="checkbox" data-field="loreOn" ${loreOn ? 'checked' : ''}> ${esc(t.loreToggle)}</label>
${loreOn ? `
<div class="pw-hint">${esc(fmt(t.loreReviewPerson, { name: persona }))}</div>
<div class="pw-hint">${esc(fmt(t.loreReviewBook, { book: bookName }))}</div>
<div class="pw-hint">${esc(t.loreReviewKeepPersona)}</div>
${seedBook ? `<small class="pw-hint">${esc(fmt(t.branchLore, { book: seedBook }))}</small>` : ''}
${sharedSource ? `<small class="pw-hint">${esc(fmt(t.loreSharedChoiceNeeded, { source: sharedSource, book: bookName }))}</small>` : ''}
${languagePicker(options)}
${canCheckBook ? `<button class="menu_button" data-act="loreCheckBook" ${dis || (bookStatus === 'loading' ? 'disabled' : '')}>${esc(t.loreCheckBook)}</button>` : ''}
${bookStatus ? `<div class="pw-hint" role="status">${esc(t['loreBookCheck_' + bookStatus])}</div>` : ''}
<div class="pw-hint" data-lore-thai-limit ${checks.limitedThaiCheck ? '' : 'hidden'}>${esc(t.loreThaiCheckLimited)}</div>
<button class="menu_button" data-act="loreGen" ${dis}><i class="fa-solid fa-book"></i> ${esc(t.loreGenerate)}</button>
${reviewHeader(options)}
${entries.map((entry, i) => loreCard(entry, i, checks.entries[i], options)).join('')}
${proposals.length ? `<strong>${esc(t.loreProposals)}</strong>
${proposals.map((entry, i) => loreCard(entry, i, checks.entries[entries.length + i], options, true)).join('')}` : ''}` : ''}`;
}
