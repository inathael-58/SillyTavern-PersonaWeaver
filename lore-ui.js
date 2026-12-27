// Render Step 4 cards. The overlay handles their delegated events.

function loreEditor(entry, i, { t, esc, dis }) {
    return `
<div class="pw-lore-entry">
  <div class="pw-row">
    <input class="text_pole" data-field="lore:${i}:title" value="${esc(entry.title)}" placeholder="${esc(t.loreEntryTitle)}">
    <button class="menu_button pw-mini" data-act="loreRemove:${i}" title="${esc(t.loreRemove)}" ${dis}><i class="fa-solid fa-xmark"></i></button>
  </div>
  <input class="text_pole" data-field="lore:${i}:keys" value="${esc(entry.primaryText ?? entry.primary.join(', '))}" placeholder="${esc(t.loreEntryKeys)}">
  <textarea class="text_pole" rows="4" data-field="lore:${i}:content" placeholder="${esc(t.loreEntryContent)}">${esc(entry.content)}</textarea>
</div>`;
}

export function renderLoreStep(options) {
    const { entries, loreOn, bookName, seedBook, t, esc, fmt, dis } = options;
    return `
<label class="pw-check"><input type="checkbox" data-field="loreOn" ${loreOn ? 'checked' : ''}> ${esc(t.loreToggle)}</label>
${loreOn ? `
<div class="pw-hint">${esc(fmt(t.loreHint, { name: bookName }))}</div>
${seedBook ? `<small class="pw-hint">${esc(fmt(t.branchLore, { book: seedBook }))}</small>` : ''}
<button class="menu_button" data-act="loreGen" ${dis}><i class="fa-solid fa-book"></i> ${esc(t.loreGenerate)}</button>
${entries.map((entry, i) => loreEditor(entry, i, options)).join('')}` : ''}`;
}
