// Render Step 4 cards. The overlay handles their delegated events.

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

function loreEditor(entry, i, check, { t, esc, fmt, dis }) {
    return `
<div class="pw-lore-entry">
  <div class="pw-row">
    <input class="text_pole" data-field="lore:${i}:title" value="${esc(entry.title)}" placeholder="${esc(t.loreEntryTitle)}">
    <button class="menu_button pw-mini" data-act="loreRemove:${i}" title="${esc(t.loreRemove)}" ${dis}><i class="fa-solid fa-xmark"></i></button>
  </div>
  ${keyEditor(entry, `lore:${i}`, { t, esc, dis })}
  <div data-lore-check="lore:${i}">${loreCheckMarkup(check, { t, esc, fmt })}</div>
  <textarea class="text_pole" rows="4" data-field="lore:${i}:content" placeholder="${esc(t.loreEntryContent)}">${esc(entry.content)}</textarea>
</div>`;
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

function loreProposal(entry, i, check, { t, esc, fmt, dis }) {
    return `
<div class="pw-lore-entry">
  <strong>${esc(entry.title)}</strong>
  ${keyEditor(entry, `loreProposal:${i}`, { t, esc, dis })}
  <div data-lore-check="loreProposal:${i}">${loreCheckMarkup(check, { t, esc, fmt })}</div>
  <div class="pw-hint">${esc(entry.content).replace(/\n/g, '<br>')}</div>
  <button class="menu_button" data-act="loreAdd:${i}" ${dis || (check.errors.length ? 'disabled' : '')}>${esc(loreAddLabel(check, t))}</button>
</div>`;
}

export function renderLoreStep(options) {
    const { entries, proposals, loreOn, bookName, seedBook, sharedSource, checks, bookStatus, canCheckBook, t, esc, fmt, dis } = options;
    return `
<label class="pw-check"><input type="checkbox" data-field="loreOn" ${loreOn ? 'checked' : ''}> ${esc(t.loreToggle)}</label>
${loreOn ? `
<div class="pw-hint">${esc(fmt(t.loreHint, { name: bookName }))}</div>
${seedBook ? `<small class="pw-hint">${esc(fmt(t.branchLore, { book: seedBook }))}</small>` : ''}
${sharedSource ? `<small class="pw-hint">${esc(fmt(t.loreSharedChoiceNeeded, { source: sharedSource, book: bookName }))}</small>` : ''}
${languagePicker(options)}
${canCheckBook ? `<button class="menu_button" data-act="loreCheckBook" ${dis || (bookStatus === 'loading' ? 'disabled' : '')}>${esc(t.loreCheckBook)}</button>` : ''}
${bookStatus ? `<div class="pw-hint" role="status">${esc(t['loreBookCheck_' + bookStatus])}</div>` : ''}
<div class="pw-hint" data-lore-thai-limit ${checks.limitedThaiCheck ? '' : 'hidden'}>${esc(t.loreThaiCheckLimited)}</div>
<button class="menu_button" data-act="loreGen" ${dis}><i class="fa-solid fa-book"></i> ${esc(t.loreGenerate)}</button>
${entries.map((entry, i) => loreEditor(entry, i, checks.entries[i], options)).join('')}
${proposals.length ? `<strong>${esc(t.loreProposals)}</strong>
${proposals.map((entry, i) => loreProposal(entry, i, checks.entries[entries.length + i], options)).join('')}` : ''}` : ''}`;
}
