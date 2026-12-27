// Render Step 4 cards. The overlay handles their delegated events.

function loreEditor(entry, i, { t, esc, dis }) {
    return `
<div class="pw-lore-entry">
  <div class="pw-row">
    <input class="text_pole" data-field="lore:${i}:title" value="${esc(entry.title)}" placeholder="${esc(t.loreEntryTitle)}">
    <button class="menu_button pw-mini" data-act="loreRemove:${i}" title="${esc(t.loreRemove)}" ${dis}><i class="fa-solid fa-xmark"></i></button>
  </div>
  <input class="text_pole" data-field="lore:${i}:keys" value="${esc(entry.primaryText ?? entry.primary.join(', '))}" placeholder="${esc(t.loreEntryKeys)}">
  ${entry.logic === 'and_any' ? `<div class="pw-hint">${esc(t.loreSecondaryKeys)} ${esc(entry.secondary.join(', '))}</div>` : ''}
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

function loreProposal(entry, i, { t, esc, dis }) {
    return `
<div class="pw-lore-entry">
  <strong>${esc(entry.title)}</strong>
  <div>${esc(t.lorePrimaryKeys)} ${esc(entry.primary.join(', '))}</div>
  ${entry.logic === 'and_any' ? `<div>${esc(t.loreSecondaryKeys)} ${esc(entry.secondary.join(', '))}</div>` : ''}
  <div class="pw-hint">${esc(entry.content).replace(/\n/g, '<br>')}</div>
  <button class="menu_button" data-act="loreAdd:${i}" ${dis}>${esc(t.loreAddProposal)}</button>
</div>`;
}

export function renderLoreStep(options) {
    const { entries, proposals, loreOn, bookName, seedBook, t, esc, fmt, dis } = options;
    return `
<label class="pw-check"><input type="checkbox" data-field="loreOn" ${loreOn ? 'checked' : ''}> ${esc(t.loreToggle)}</label>
${loreOn ? `
<div class="pw-hint">${esc(fmt(t.loreHint, { name: bookName }))}</div>
${seedBook ? `<small class="pw-hint">${esc(fmt(t.branchLore, { book: seedBook }))}</small>` : ''}
${languagePicker(options)}
<button class="menu_button" data-act="loreGen" ${dis}><i class="fa-solid fa-book"></i> ${esc(t.loreGenerate)}</button>
${entries.map((entry, i) => loreEditor(entry, i, options)).join('')}
${proposals.length ? `<strong>${esc(t.loreProposals)}</strong>
${proposals.map((entry, i) => loreProposal(entry, i, options)).join('')}` : ''}` : ''}`;
}
