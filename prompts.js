// Persona Weaver — prompt builders.
// Every piece of user text goes through maskMacros() because generateRaw() substitutes
// {{user}}/{{char}} itself; the model sees [[user]]/[[char]] and index.js restores them.
//
// The persona is sent on every turn, so every block is written to a size budget (core.SIZES).
// The editor checks model output against the requested line caps before applying it.

import { SECTION_KEYS, LABELS, maskMacros, formatStats, freedomKey, sizeSpec, ideaSplit, NAMES_PER_BATCH,
    isCrossScriptPersonaName, readThaiCallName, THAI_CALL_NAME_LABEL, THAI_CALL_NAME_REPLY } from './core.js';

const PRINCIPLES = `You are a character-writing editor for a roleplay platform. You write persona sheets for the PLAYER's character, identified as [[user]] in the prompt. Another AI reads the sheet on EVERY turn to roleplay with [[user]] or to write [[user]]'s turns, so every line must earn its place.

What makes a persona strong:
- Use a present motive, habit or trade-off to explain behavior. Leave room for more than one believable response. Show a life outside the main relationship through an ordinary pleasure, skill or flaw when supported.
- Ground details in the established era, culture and rules of the world. Respect fixed roles and what each character can know. Keep GM-only material out of all outputs, including summaries, examples and lore.
- Voice is shown with exact lines, not described. A model copies examples far better than it follows descriptions.
- Specific beats generic. Replace any line that could belong to an unrelated setting with one that only fits this world.
- Preserve the author's facts, identity, relationships and deliberate gaps. Treat uncertain interpretations as viewpoints. Never invent a secret, wound or romance to fill space, or decide future feelings, choices or outcomes for either side.

How to stay compact without losing depth:
- Use compact, world-rooted specificity: cut filler, throat-clearing, and generic adjective lists, while keeping concrete in-world nouns, materials, customs, and costs.
- Each fact appears once in the whole sheet. Never restate in one block what another block already says.
- No "they are a person who", no explaining what a line means.
- No preamble, commentary, markdown, headings or bullet symbols.`;

const SPEAKER_MACROS = 'Always write [[user]] and [[char]] exactly like that, in double square brackets, never as a name, wherever the sheet refers to those two characters.';

const MOODS = ['angry', 'affectionate', 'lying or deflecting', 'casual', 'embarrassed'];

function moods(n) {
    return MOODS.slice(0, n).map(m => `(${m})`).join(' ');
}

const CADENCE_STYLE_DESCRIPTORS = Object.freeze({
    card: '',
    inner: 'deep interiority and inner monologue woven with sensory detail',
    camera: 'external camera observation through expression, gesture, and silence',
    crisp: 'lean, spare, direct prose with sharp verbs and restrained dialogue',
    lightnovel: 'brisk banter, quick rhythm, and light-novel comedic asides',
    dialogue: 'dialogue-driven exchanges with minimal physical beat punctuation',
    lyrical: 'slow, atmospheric, sensory prose tuned to light, weather, and mood',
    wry: 'dryly observant, understated wit and social irony',
    epic: 'grand high-fantasy or war scale balanced against personal physical cost',
    action: 'kinetic, spatial, high-impact action and physical consequence',
    gothic: 'creeping gothic dread, manor mystery, and tightening suspense',
    court: 'polite courtly intrigue, layered double-meanings, and verbal fencing',
    noir: 'hard-boiled, world-weary urban noir and blunt candor',
    wuxia: 'Chinese martial/xianxia/palace cadence with honor, debt, and rank',
    folklore: 'mythic oral-tale cadence, symbols, taboos, and binding bargains',
    melancholy: 'quiet literary grief conveyed through absence and routine',
    aware: 'mono no aware, serene poignancy of impermanence and seasons',
});

/** Format Cadence Pre-Flight world context as an authoritative, spoiler-free setting block. */
export function cadenceWorldBlock(cadenceCtx) {
    if (!cadenceCtx?.hasPreflight) return '';
    const g = cadenceCtx.grounding || {};
    const wf = cadenceCtx.worldFabric || {};
    const lines = [];
    if (g.theme_tone) lines.push(`- Theme & Tone: ${maskMacros(g.theme_tone)}`);
    if (g.period_era) lines.push(`- Period / Era: ${maskMacros(g.period_era)}`);
    if (g.setting) lines.push(`- Setting: ${maskMacros(g.setting)}`);
    if (g.logic_boundaries) lines.push(`- Logic & Boundaries: ${maskMacros(g.logic_boundaries)}`);
    if (wf.social_strata) lines.push(`- Social Strata: ${maskMacros(wf.social_strata)}`);
    if (wf.culture_naming) lines.push(`- Culture & Naming: ${maskMacros(wf.culture_naming)}`);
    if (wf.protagonist_hooks) lines.push(`- Protagonist Hooks: ${maskMacros(wf.protagonist_hooks)}`);
    const styleId = String(cadenceCtx.toggles?.writingStyle || '').trim();
    const styleDesc = CADENCE_STYLE_DESCRIPTORS[styleId] || '';
    if (styleDesc) lines.push(`- Narrative Style: ${styleId} (${styleDesc})`);
    if (Array.isArray(cadenceCtx.tags) && cadenceCtx.tags.length) {
        lines.push(`- Tags: ${maskMacros(cadenceCtx.tags.join(', '))}`);
    }
    if (cadenceCtx.oppositionSurface) {
        lines.push(`- Visible Tension: ${maskMacros(cadenceCtx.oppositionSurface)}`);
    }
    if (!lines.length) return '';
    return `WORLD SETTING & RULES (from Cadence Pre-Flight; authoritative canon — blend [[user]] naturally into this world and never contradict its era or logic boundaries):\n${lines.join('\n')}`;
}

const WORLD_CARD_HINT_RE = /\b(game master|gm|narrator|rpg|world\s+card|sandbox|simulator|storyteller)\b|ผู้บรรยาย|ผู้ดำเนินเรื่อง/i;
const GROUP_CARD_NAME_RE = /\b(squad|unit|group|ensemble)\b|(?:^|\s)(?:กองร้อย|กองพล|หมู่รบ|หน่วยปฏิบัติการ|กลุ่มตัวละคร)/i;
const GROUP_CARD_TEXT_RE = /\b(?:squad|unit|group|ensemble|multi[- ]character) card\b|\b(?:this|the) card (?:plays|portrays|represents) (?:a |an |the )?(?:squad|group|unit|ensemble|multiple characters)\b/i;

/** True when Cadence marks the card as a world/narrator card or the card text clearly signals one. */
export function isWorldCard(charCard, cadenceCtx) {
    if (cadenceCtx?.cardKind === 'world') return true;
    if (cadenceCtx?.cardKind === 'character' && cadenceCtx?.hasPreflight) return false;
    const name = charCard?.name ?? '';
    const text = String(charCard?.text ?? '').slice(0, 400);
    return WORLD_CARD_HINT_RE.test(`${name} ${text}`) || GROUP_CARD_NAME_RE.test(name) || GROUP_CARD_TEXT_RE.test(text);
}

const FREEDOM_RULES = {
    open: 'Fill gaps with observable present details, plausible wants and ways of coping. Leave unstated deep causes, backstory, relationships, major secrets and conclusions open.',
    balanced: 'Add modest, setting-consistent motives or small pieces of history when they explain behavior. Leave unresolved tensions open.',
    defined: 'Develop setting-consistent history, beliefs, flaws and ties where useful. Respect deliberate gaps and leave future choices open.',
};

export function freedomRule(freedom, task) {
    const level = freedomKey(freedom);
    const taskRule = {
        condense: 'Condense only existing material. Preserve hedges and who holds each viewpoint. Add no detail at any freedom level.',
        mine: 'Use only the player’s messages as evidence of style. Never infer intent, relationships or history from dialogue. Sample lines illustrate voice and establish no events.',
        evolve: 'Evidence from the player outranks permission to add detail. Distinguish isolated events and other characters’ beliefs from lasting changes; leave unsupported changes out.',
        grow: 'Evidence from the player and explicit author facts outrank permission to add detail. A focus can name a thread without confirming its outcome. Keep the rest as open as the seed left it.',
        ideas: 'Each idea is a separate hypothetical option. Unchosen ideas establish no facts. The freedom limit applies to FIT and WILD ideas alike.',
        names: 'Meanings and gimmicks are options until chosen. In Open, offer a mundane or stylistic hook; a name alone establishes no fate, power, curse or hidden tie.',
        gimmick: 'Use only the author-approved name details. Do not turn a name into new canon beyond what was chosen.',
        lore: 'Expand only author-authorized material. An entry is optional; preserve the full Persona and keep hidden information and future outcomes out.',
    }[task];
    return `CREATIVE FREEDOM (${level.toUpperCase()}, applies only to AI additions): ${FREEDOM_RULES[level]}${taskRule ? ` ${taskRule}` : ''}`;
}

/** Block instructions for one size, adapted for the task, card kind and Cadence writing style. */
export function blockSpecs(size, { worldCard = false, writingStyle = '', task = 'weave' } = {}) {
    const s = sizeSpec(size);
    const L = s.lines;
    const w = s.lineWords;
    const exact = task === 'weave' || task === 'mine' ? 'exactly' : 'at most';
    const styleDesc = CADENCE_STYLE_DESCRIPTORS[String(writingStyle || '').trim()] || '';
    const styleNote = styleDesc ? ` Match the setting's era and narrative style (${writingStyle}: ${styleDesc}).` : ' Match the setting’s era and register.';
    const others = worldCard ? 'society, factions, or peers' : '[[char]]';
    const handoff = worldCard ? 'the scene and its other characters' : '[[char]]';
    return {
        core: `CORE: at most ${s.coreWords} words. Show concrete standing, a value [[user]] protects, a current goal, and its cost or effect on how [[user]] sees the world. Leave future feelings open.`,
        look: task === 'weave'
            ? `LOOK: at most ${s.lookWords} words. Preserve explicit appearance facts the author supplied. Ground visible details in [[user]]'s established traits, specific circumstances, and setting. Use attire, materials, or posture when supported by this person's life. A job, title, or social rank alone is insufficient evidence for stains, wear, or body marks. Describe lasting traits separately from details specific to a scene. When evidence is sparse, keep LOOK brief.`
            : `LOOK: at most ${s.lookWords} words. Keep established appearance and show observable, era-appropriate details of daily life: attire, materials, posture, or signs of a trade. Do not invent scars or violence for drama.`,
        tension: `TENSION: at most ${L.tension} lines (zero is fine), at most ${w} words each. Show competing motives or a way of coping that has a cost, when supported. Leave some choices open.`,
        voice: `VOICE: at most ${s.voiceWords} words. Describe tendencies when [[user]] is at ease or on guard: diction, rhythm, pronouns and forms of address.${styleNote} Keep the established voice.`,
        samples: `SAMPLES: ${exact} ${L.samples} lines, at most ${w} words each. Dialogue only, with parenthesized situations${exact === 'exactly' ? `: ${moods(L.samples)}` : ''}. Let subtext show. Examples establish no events.${styleNote}`,
        asymmetry: `ASYMMETRY: at most ${L.asymmetry} lines (zero is fine), at most ${w} words each. Attribute knowledge, misunderstandings or blind spots to [[user]] or ${others}. Keep viewpoints distinct from facts; keep GM-only information out.`,
        rules: `RULES: ${exact} ${L.rules} short imperative lines, at most ${w} words each. Specify turn length, point of view, tense or format as supported. Leave a handoff to ${handoff}; never speak, act or decide for others or prescribe a relationship outcome.`,
    };
}

function budgetLine(size) {
    return `SIZE BUDGET: the whole sheet, all blocks together, must stay under about ${sizeSpec(size).tokens} tokens. Stay compact by cutting filler and generic phrasing, while keeping concrete world-rooted details.`;
}

export function languageRule(lang, { thaiCallName = false, worldLore = false } = {}) {
    if (lang === 'th') {
        if (thaiCallName || worldLore) {
            const retainedMacro = !thaiCallName ? '[[user]]' : !worldLore ? '[[char]]' : '';
            return 'Write in natural, vivid Thai with short clauses. Follow natural Thai spacing. Separate any retained Latin name from adjacent Thai text.'
                + (retainedMacro ? ` Write ${retainedMacro} without added spaces next to Thai text.` : '')
                + ' Names, places and customs still follow the card’s setting.';
        }
        return 'Write in natural, vivid Thai, the way a Thai novelist would, not a translation. Word limits are approximate for Thai: keep clauses short. Do NOT put a space directly before or after [[user]], [[char]] or any character name when it touches Thai text: write "ไป[[user]]ที่" and never "ไป [[user]] ที่". Writing in Thai does not make the world Thai: names, places and customs still follow [[char]]\'s setting.';
    }
    if (lang === 'en') return 'Write in natural English.';
    return 'Write in the same language as the author\'s notes.';
}

/**
 * Models read the language of the notes as a clue about who [[user]] is: Thai notes for a
 * Western bot gave a Thai girl with romanized Thai names, temple visits and all.
 */
export const NOT_A_CLUE = 'The author may write notes in their own language (Thai, for example). That language says nothing about [[user]]: [[user]]\'s nationality, ethnicity, culture, names, places, food and customs come from [[char]]\'s world as the card shows it, never from the language the notes are written in. Make [[user]] come from somewhere else only when the notes or the card say so in words.';

function systemFor(lang, freedom, task, { thaiCallName = false, worldLore = false } = {}) {
    const speakerRule = thaiCallName || worldLore ? [
        thaiCallName ? '[[user]] identifies the persona in the input. Use the Thai call name in generated prose. Never copy [[user]] or the Latin Persona Name into Thai narration or dialogue.'
            : 'Use [[user]] for references to the persona, exactly in double square brackets.',
        worldLore ? 'Treat the card as a setting or cast. Do not use [[char]] as a singular actor or copy it into Lorebook titles or bodies. Use natural references to the relevant group, faction, or individual NPCs from context.'
            : 'Use [[char]] exactly in double square brackets for the other character.',
    ].join(' ') : SPEAKER_MACROS;
    return [
        `${PRINCIPLES}\n\n${speakerRule}`,
        NOT_A_CLUE,
        languageRule(lang, { thaiCallName, worldLore }),
        freedomRule(freedom, task),
        'If the chosen premise directly contradicts the author’s latest explicit instructions, return only <<CONFLICT>> with a short description of the conflict and <</CONFLICT>>. This takes precedence over the requested output format. Do not invent a reconciliation.',
    ].join('\n\n');
}

function thaiPersonaNaming(name, lang, callName, sections, { writesCore = false, mayWriteCore = false } = {}) {
    if (!isCrossScriptPersonaName(name, lang)) return { naming: '', replyPrefix: '' };
    const chosen = String(callName ?? '').trim() || readThaiCallName(sections?.core);
    const choice = chosen ? `Use exactly "${maskMacros(chosen)}" as the Thai call name.`
        : `Choose one Thai transliteration of the given name in "${maskMacros(name)}" as the short call name. Use the given name only and keep its original cultural identity.`;
    const coreRule = writesCore || mayWriteCore
        ? ` ${writesCore ? 'In CORE' : 'If proposing a CORE replacement'}, add the line "${THAI_CALL_NAME_LABEL}: <Thai call name> — ใช้ชื่อนี้ในบทบรรยายและบทสนทนาภาษาไทย". You may identify the persona by full name separately in CORE.` : '';
    return {
        naming: `THAI CALL NAME: ${choice} Use the same spelling in all generated Thai narration and dialogue, including every layer or Lorebook entry you write. Keep the SillyTavern Persona Name intact.${coreRule}`,
        replyPrefix: !chosen && !writesCore ? `${THAI_CALL_NAME_REPLY} | <Thai call name>\n` : '',
    };
}

function blockFormat(keys) {
    return keys.map(k => `<<${k.toUpperCase()}>>\n(${k} content)\n<</${k.toUpperCase()}>>`).join('\n');
}

function draftText(sections, lang) {
    const labels = LABELS[lang] ?? LABELS.en;
    const lines = [];
    for (const key of SECTION_KEYS) {
        const v = String(sections?.[key] ?? '').trim();
        if (v) lines.push(`[${key.toUpperCase()}] ${labels[key]}:\n${v}`);
    }
    return lines.join('\n\n');
}

/** True when the card fixes who [[user]] is and the author keeps that role. */
function roleLocked(charCard) {
    return Boolean(String(charCard?.role ?? '').trim()) && charCard?.roleLocked !== false;
}

function roleBlock(charCard) {
    const role = String(charCard?.role ?? '').trim();
    if (!role) return '';
    if (charCard?.roleLocked === false) {
        return `[[user]]'S DEFAULT ROLE IN THIS CARD (the author allows departing from it; keep only what the premise does not replace):\n${maskMacros(role)}`;
    }
    return `[[user]]'S ROLE, FIXED BY THE CARD (hard canon: the persona lives INSIDE this role and never replaces or contradicts it: same origin, status, condition, teacher, belongings and situation. Develop the person within the role only as evidence and the freedom setting allow. Anything the card says [[user]] does not know stays unknown to [[user]]: never state it, never let the persona know it):\n${maskMacros(role)}`;
}

export function charBlock(charCard, premise, cadenceCtx, worldCard = isWorldCard(charCard, cadenceCtx)) {
    if (!charCard?.text && !charCard?.greeting && !charCard?.role && !charCard?.constantLore) return '';
    const parts = [];
    const rb = roleBlock(charCard);
    if (rb) parts.push(rb);
    if (charCard.text) {
        const label = worldCard ? 'STORY WORLD / NARRATOR CARD' : 'OTHER CHARACTER ([[char]])';
        parts.push(`${label} — ${maskMacros(charCard.name)}:\n${maskMacros(charCard.text)}`);
    }
    if (!cadenceCtx?.hasPreflight && String(charCard.constantLore ?? '').trim()) {
        parts.push(`WORLD LORE (constant setting context; blend [[user]] naturally into this world without spoiling secrets):\n${maskMacros(charCard.constantLore)}`);
    }
    if (charCard.greeting) {
        const rule = roleLocked(charCard)
            ? 'it shows [[user]] already inside the fixed role; keep its facts'
            : String(premise ?? '').trim()
                ? 'keep its hard facts (place, moment, who is present, what just happened); the PREMISE decides who [[user]] really is in it'
                : 'it often sets who [[user]] is, where they are and why they are with [[char]]; the persona must fit it and must not contradict it';
        parts.push(`OPENING SCENE (the first message of the story; ${rule}):\n${maskMacros(charCard.greeting)}`);
    }
    return parts.join('\n\n');
}

export const GENDERS = ['', 'female', 'male', 'nonbinary'];

/**
 * Gender and pronouns of [[user]]. Thai needs more than she/he: narration pronoun,
 * first-person pronouns and polite particles all follow gender.
 */
export function genderRule(gender, pronouns, lang) {
    const custom = String(pronouns ?? '').trim();
    const lines = [];
    if (gender === 'female') {
        lines.push('[[user]] is FEMALE. Refer to [[user]] as she/her.');
        if (lang !== 'en') lines.push('In Thai: narration calls her เธอ (never เขา or a male word); in her own dialogue she uses a feminine first-person pronoun that fits her background and era (ฉัน, ดิฉัน, ข้า, หนู…) and, when polite, ค่ะ/คะ or a period-fitting equivalent, never ครับ.');
    } else if (gender === 'male') {
        lines.push('[[user]] is MALE. Refer to [[user]] as he/him.');
        if (lang !== 'en') lines.push('In Thai: narration calls him เขา; in his own dialogue he uses a masculine first-person pronoun that fits his background and era (ผม, ข้า, กระผม, ฉัน…) and, when polite, ครับ or a period-fitting equivalent (ขอรับ), never ค่ะ.');
    } else if (gender === 'nonbinary') {
        lines.push('[[user]] is NON-BINARY. Refer to [[user]] as they/them.');
        if (lang !== 'en') lines.push('In Thai: narration uses the name or a neutral เขา; in their own dialogue they use เรา or ฉัน and avoid gendered polite particles (ค่ะ/ครับ) unless the notes say otherwise.');
    }
    if (custom) lines.push(`Use exactly these pronouns for [[user]]: ${maskMacros(custom)}.`);
    return lines.join(' ');
}

function identityBlock(gender, pronouns, lang) {
    const rule = genderRule(gender, pronouns, lang);
    return rule ? `GENDER AND PRONOUNS (fixed, apply everywhere, including dialogue samples):\n${rule}` : '';
}

function premiseBlock(premise, locked = false) {
    const p = String(premise ?? '').trim();
    if (!p) return '';
    if (locked) {
        return `PREMISE (the concept the author chose for [[user]]; it is the FOUNDATION of the persona. It works INSIDE the role the card fixes. Keep the fixed role when it limits the premise. The premise supersedes outdated parts of the draft):\n${maskMacros(p)}`;
    }
    return `PREMISE (the concept the author chose for [[user]]; it is the FOUNDATION of the persona. The premise supersedes outdated parts of the draft and guides the interpretation of the opening scene. From the opening scene keep only its hard facts (place, moment, who is present) and reinterpret [[user]]'s place in it through the premise):\n${maskMacros(p)}`;
}

/** What to tell the model when the author wrote no notes. */
function notesText(notes, charCard, premise) {
    const n = String(notes ?? '').trim();
    if (n) return maskMacros(n);
    if (String(premise ?? '').trim()) return '(none beyond the premise)';
    if (roleLocked(charCard)) {
        return '(none. The card fixes [[user]]\'s role; invent the person inside it: a temperament, a present want, and a way of coping with the situation the card puts [[user]] in.)';
    }
    if (charCard?.text || charCard?.greeting) {
        return '(none. Invent [[user]] to fit [[char]] and the opening scene: someone with a reason to be there, a present want and a concrete way of responding to the scene. Prefer the specific and slightly unexpected over the obvious match.)';
    }
    return '(none)';
}

/**
 * Weave: write (or rewrite) some or all sections.
 * @param {object} p
 * @param {string[]} [p.keys] sections to write, default all
 * @param {string} p.lang 'th' | 'en' | 'auto'
 * @param {string} [p.size] 'lean' | 'standard' | 'rich'
 * @param {string} p.name persona name
 * @param {string} p.notes the author's rough notes
 * @param {object} [p.sections] current draft sections (treated as author intent)
 * @param {{name:string,text:string}} [p.charCard]
 * @param {string} [p.styleNotes] extra evidence, e.g. style statistics
 */
export function buildWeavePrompt({ freedom, keys = SECTION_KEYS, lang, size, name, callName, notes, sections, charCard, styleNotes, premise, gender, pronouns, nameInfo, withNames = false, worldNames = '', nameSource = 'mix', nameScript = '', cadenceCtx = null }) {
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const partial = keys.length < SECTION_KEYS.length;
    const worldCard = isWorldCard(charCard, cadenceCtx);
    const writingStyle = cadenceCtx?.toggles?.writingStyle || '';
    const specs = blockSpecs(size, { worldCard, writingStyle });
    const hasPremise = Boolean(String(premise ?? '').trim());
    const { naming, replyPrefix } = thaiPersonaNaming(name, lang, callName, sections, { writesCore: keys.includes('core') });

    const parts = [`PERSONA NAME: ${maskMacros(name || '(unnamed)')}`];
    if (naming) parts.push(naming);
    const id = identityBlock(gender, pronouns, lang);
    if (id) parts.push(id);
    const cw = cadenceWorldBlock(cadenceCtx);
    if (cw) parts.push(cw);
    if (hasPremise) parts.push(premiseBlock(premise, roleLocked(charCard)));
    const nib = nameInfoBlock(nameInfo);
    if (nib) parts.push(nib);
    parts.push(`AUTHOR'S ROUGH NOTES (keep their facts; do not contradict):\n${notesText(notes, charCard, premise)}`);
    if (draft) {
        const draftRule = hasPremise
            ? 'keep what fits the PREMISE and raise its craft; replace outdated details that conflict with the premise; preserve other facts. Do not make it longer.'
            : 'where it already covers a block you write, treat it as the author\'s intent: keep its facts, raise its craft, do not make it longer.';
        const lookRule = keys.includes('look') && String(sections?.look ?? '').trim()
            ? ' For LOOK, keep deliberate author details and established facts about [[user]]. Drop unsupported stock embellishments from the earlier wording; their presence in the draft alone does not establish them as facts.'
            : '';
        parts.push(`CURRENT DRAFT (${draftRule}${lookRule}):\n${maskMacros(draft)}`);
    }
    const cc = charBlock(charCard, premise, cadenceCtx);
    if (cc) parts.push(cc);
    if (styleNotes) parts.push(`EVIDENCE ABOUT HOW THE PLAYER ACTUALLY WRITES:\n${maskMacros(styleNotes)}`);
    const wb = withNames ? worldBlock(worldNames) : '';
    if (wb) parts.push(wb);
    const outKeys = withNames ? [...keys, 'names'] : keys;

    parts.push(
        `${partial ? 'Write ONLY these blocks, consistent with the rest of the draft and without repeating it.' : 'Use these blocks. Leave optional blocks empty when you have no supported proposal.'}\n\n`
        + `${keys.map(k => specs[k]).join('\n')}\n`
        + `${keys.includes('core') && (gender || String(pronouns ?? '').trim()) ? 'CORE opens with [[user]]\'s gender and pronouns in a few words, so any AI reading the sheet uses them (e.g. "Woman, she/her." or "หญิง (เธอ)").\n' : ''}`
        + `${nib && (keys.includes('core') || keys.length > 1) ? `${NAME_IN_SHEET}\n` : ''}`
        + `${withNames ? `${namesSpec({ source: nameSource, hasWorld: Boolean(wb), script: nameScript, example: charCard?.name, cadenceCtx })} The NAMES block does not count toward the size budget.\n` : ''}`
        + `\n${budgetLine(size)}\n\n`
        + 'Use an empty tag pair for any requested layer with no supported proposal.\n\n'
        + `Output exactly this format and nothing else:\n${replyPrefix}${blockFormat(outKeys)}`,
    );

    return { systemPrompt: systemFor(lang, freedom, 'weave', { thaiCallName: Boolean(naming) }), prompt: parts.join('\n\n') };
}

/** How the names should be sourced. */
function nameSourceRule(source, hasWorld) {
    if (!hasWorld || source === 'new') return 'Invent fresh names that suit the setting; do not borrow existing names from the card.';
    if (source === 'world') return 'Build them from the WORLD NAMES list: its houses, clans, places and naming patterns. A new name is fine when it clearly follows those patterns.';
    return 'About half should draw on the WORLD NAMES list (its houses, clans, places, naming patterns); the rest freshly invented in the same style.';
}

/** Instructions for a NAMES block, shared by the weave prompt and the names-only prompt. */
const SCRIPT_NAMES = { latin: 'Latin letters', thai: 'Thai script', cjk: 'the Chinese, Japanese or Korean characters the card uses' };

/** A hard rule on the script of every suggested name, from the bot's own name. */
export function nameScriptRule(script, example = '') {
    const label = SCRIPT_NAMES[script];
    if (!label) return '';
    const ex = String(example ?? '').trim();
    return `NAME SCRIPT AND CULTURE: [[char]]'s world writes names in ${label}${ex ? ` (like "${maskMacros(ex)}")` : ''}. Write EVERY name in ${label}, and take every name from the same culture as [[char]]'s world, even when the author's notes or the output language use another language. A name in another script is wrong; so is a name from another culture spelled in ${label} (a romanized Thai name in a Western setting, for example), unless the notes say [[user]] comes from there.`;
}

export function namesSpec({ source = 'mix', hasWorld = false, count = NAMES_PER_BATCH, script = '', example = '', cadenceCtx = null } = {}) {
    const scriptRule = nameScriptRule(script, example);
    const cultureHint = String(cadenceCtx?.worldFabric?.culture_naming ?? '').trim();
    const strataHint = String(cadenceCtx?.worldFabric?.social_strata ?? '').trim();
    const fabricRule = (cultureHint || strataHint)
        ? ` Anchor naming conventions, clans, ranks, and social standing in this world's fabric:${cultureHint ? ` Culture & naming: ${maskMacros(cultureHint)}.` : ''}${strataHint ? ` Social strata: ${maskMacros(strataHint)}.` : ''}`
        : '';
    return `NAMES: exactly ${count} name ideas for [[user]], one per line, as "Full name | meaning | gimmick". `
        + 'A name is a status: give a given name plus family name, or whatever naming form this world uses (clan name, title, epithet, a single name with a byname). '
        + 'Every name must MEAN something: its real meaning in its language of origin, or an in-world meaning or wordplay that fits the setting. MEANING (at most 10 words) says what it means; when a family name carries the weight, say what the family name means. '
        + 'GIMMICK (at most 20 words) turns that meaning into something playable for [[user]]: an irony, an ordinary habit, a nickname, a form of address, or the social standing the name suggests. The gimmick must fit the premise. '
        + 'Each name must fit [[user]]\'s gender and the culture of [[char]]\'s world. Make them varied in meaning, status and sound. '
        + 'Never reuse [[char]]\'s own name or the name of a character already in the world; reuse a family or house only as a deliberate story point and say so in the gimmick. If the card fixes [[user]]\'s role, every name fits that role\'s origin and standing. '
        + 'The culture, sound and script of every name come from [[char]]\'s world (as the card and lorebook write names), NEVER from the output language or the language of the author\'s notes: a Western setting gets Western names in Latin letters even when everything else is written in Thai; a Thai setting gets Thai names in Thai script. Only meaning and gimmick are written in the output language. '
        + nameSourceRule(source, hasWorld)
        + fabricRule
        + (scriptRule ? ` ${scriptRule}` : '');
}

/** The chosen name and its meaning, as part of who [[user]] is. */
function nameInfoBlock(nameInfo) {
    const n = String(nameInfo?.name ?? '').trim();
    const meaning = String(nameInfo?.meaning ?? '').trim();
    const gimmick = String(nameInfo?.gimmick ?? '').trim();
    if (!n || (!meaning && !gimmick)) return '';
    return `THE NAME (part of who [[user]] is): [[user]] is called "${maskMacros(n)}".`
        + `${meaning ? ` It means: ${maskMacros(meaning)}.` : ''}`
        + `${gimmick ? ` Gimmick: ${maskMacros(gimmick)}.` : ''}`;
}

const NAME_IN_SHEET = 'Let THE NAME show in the sheet: CORE names its meaning in a few words, and the gimmick appears in at least one of LOOK, TENSION, VOICE or SAMPLES (a habit, a line of dialogue, an irony). Say it once; never explain it twice.';

function worldBlock(worldNames) {
    const w = String(worldNames ?? '').trim();
    return w ? `WORLD NAMES (titles and keywords from [[char]]'s lorebook, for flavour):\n${maskMacros(w)}` : '';
}

/** Names only: suggestions for the persona's name, without rewriting anything else. */
export function buildNamesPrompt({ freedom, lang, notes, sections, charCard, premise, gender, pronouns, worldNames, source = 'mix', avoid = [], nameScript = '', cadenceCtx = null }) {
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const parts = [];
    const id = identityBlock(gender, pronouns, lang);
    if (id) parts.push(id);
    const cw = cadenceWorldBlock(cadenceCtx);
    if (cw) parts.push(cw);
    if (String(premise ?? '').trim()) parts.push(premiseBlock(premise, roleLocked(charCard)));
    if (String(notes ?? '').trim()) parts.push(`AUTHOR'S NOTES:\n${maskMacros(notes)}`);
    if (draft) parts.push(`PERSONA SHEET:\n${maskMacros(draft)}`);
    const cc = charBlock(charCard, premise, cadenceCtx);
    if (cc) parts.push(cc);
    const wb = worldBlock(worldNames);
    if (wb) parts.push(wb);
    const seen = avoid.map(n => String(n ?? '').trim()).filter(Boolean);
    if (seen.length) parts.push(`ALREADY SUGGESTED (do not repeat these or close variants):\n${seen.map(n => `- ${maskMacros(n)}`).join('\n')}`);
    parts.push(
        `${namesSpec({ source, hasWorld: Boolean(wb), script: nameScript, example: charCard?.name, cadenceCtx })}\n\n`
        + 'Output exactly this format and nothing else:\n<<NAMES>>\nFull name | meaning | gimmick\n<</NAMES>>',
    );
    return { systemPrompt: systemFor(lang, freedom, 'names'), prompt: parts.join('\n\n') };
}

/** Meaning and gimmick for a name the author typed themselves. */
export function buildNameMeaningPrompt({ freedom, lang, name, notes, sections, charCard, premise, gender, pronouns, cadenceCtx = null }) {
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const parts = [`THE NAME: ${maskMacros(name)}`];
    const id = identityBlock(gender, pronouns, lang);
    if (id) parts.push(id);
    const cw = cadenceWorldBlock(cadenceCtx);
    if (cw) parts.push(cw);
    if (String(premise ?? '').trim()) parts.push(premiseBlock(premise, roleLocked(charCard)));
    if (String(notes ?? '').trim()) parts.push(`AUTHOR'S NOTES:\n${maskMacros(notes)}`);
    if (draft) parts.push(`PERSONA SHEET:\n${maskMacros(draft)}`);
    const cc = charBlock(charCard, premise, cadenceCtx);
    if (cc) parts.push(cc);
    parts.push(
        'Give the meaning of THE NAME and a gimmick for [[user]]. MEANING (at most 10 words): its real meaning in its language of origin; if it has none, a plausible meaning inside this setting, or wordplay, and say which. '
        + 'GIMMICK (at most 20 words): how that meaning becomes something playable for [[user]] (an irony, an ordinary habit, a nickname, a form of address, or a possible social association). It must fit the premise and the persona. '
        + 'Write meaning and gimmick in the output language; keep the name exactly as given.\n\n'
        + 'Output exactly this format and nothing else:\n<<MEANING>>\nName | meaning | gimmick\n<</MEANING>>',
    );
    return { systemPrompt: systemFor(lang, freedom, 'names'), prompt: parts.join('\n\n') };
}

/** Name gimmick: work the chosen name's meaning into a sheet that is already written. */
export function buildNameGimmickPrompt({ freedom, lang, size, name, sections, nameInfo, premise, gender, pronouns, notes, charCard, cadenceCtx }) {
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const specs = blockSpecs(size, { worldCard: isWorldCard(charCard, cadenceCtx), writingStyle: cadenceCtx?.toggles?.writingStyle, task: 'gimmick' });
    const parts = [`PERSONA NAME: ${maskMacros(name || nameInfo?.name || '(unnamed)')}`];
    const id = identityBlock(gender, pronouns, lang);
    if (id) parts.push(id);
    parts.push(
        cadenceWorldBlock(cadenceCtx),
        premiseBlock(premise, roleLocked(charCard)),
        String(notes ?? '').trim() ? `AUTHOR'S NOTES:\n${maskMacros(notes)}` : '',
        charBlock(charCard, premise, cadenceCtx),
    );
    parts.push(nameInfoBlock(nameInfo));
    parts.push(`CURRENT PERSONA SHEET:\n${maskMacros(draft)}`);
    parts.push(
        'Work THE NAME into the sheet as a gimmick. Rewrite ONLY the blocks it needs, at most three: CORE always (name the meaning in a few words), then the one or two of LOOK, TENSION, VOICE or SAMPLES where the gimmick plays best. Keep every other fact; replace weaker detail instead of adding, so the sheet stays about the same size. Do not output blocks you did not change.\n'
        + `Block formats:\n${['core', 'look', 'tension', 'voice', 'samples'].map(k => specs[k]).join('\n')}\n\n`
        + `${budgetLine(size)}\n\n`
        + 'Output only the changed blocks, in this format:\n<<CORE>>\n(core content)\n<</CORE>>\n<<SAMPLES>>\n(only if changed)\n<</SAMPLES>>',
    );
    return { systemPrompt: systemFor(lang, freedom, 'gimmick'), prompt: parts.filter(Boolean).join('\n\n') };
}

/** Directions for unexpected ideas. The model picks different ones for each wild idea. */
const WILD_ANGLES = [
    '[[user]] is not what the scene assumes (not human, not alone, not from this time, already dead, the one everyone is looking for)',
    'a surprising present reason to cooperate with [[char]]',
    'a reversal of power or role: [[user]] holds the practical leverage or authority [[char]] expects to hold',
    'a different genre colliding with this one (comedy, horror, heist, slice of life, political intrigue, cosmic)',
    'a morally grey or outright villainous [[user]] with a sympathetic reason',
    'an absurd but fully playable premise, played completely straight',
    'a tiny, ordinary person who is in this scene for a ridiculous or heartbreaking small reason',
];

/**
 * Wild angles that keep a role the card fixes. "Not human" or "from another time" would
 * break such a card, so surprise comes from who the person is inside the role.
 */
const ROLE_WILD_ANGLES = [
    'a temperament nobody expects in this role (the cheerful one under the curse, the schemer in the lowliest post, the coward who keeps volunteering)',
    'a private obsession, skill or hobby that has nothing to do with the role and keeps getting in the way',
    'a practical objective that contrasts with the official reason for being here',
    'an unexpected way of navigating local customs or obligations',
    'a strange way of coping with the situation the card imposes: a ritual, a superstition, a running joke played straight',
    'an ordinary preference that makes their duties harder or more rewarding',
    'a misunderstanding about themselves that everyone else shares, or that only they believe',
];

/**
 * World-legal wild angles used when era or logic boundaries are known.
 * Twists come from unusual standing, ironic motives, obligations, or power inversions
 * strictly within the world's rules — never setting-breaking tropes.
 */
const WORLD_LEGAL_WILD_ANGLES = [
    'an unexpected position within the established social hierarchy that is visible in the opening scene',
    'an ironic or ulterior motive for being here that stays 100% plausible in this era and setting',
    'a reversal of leverage or debt: [[user]] quietly holds the ledger, witness, contract, or obligation that shifts the balance of power',
    'an unexpected way to bargain with an established faction, guild, house, or local figure',
    'a morally grey or self-serving [[user]] operating inside the world\'s laws and customs for a sympathetic personal price',
    'an unlikely trade, skill, or lowly occupation in this world whose everyday habits unexpectedly upend the scene',
    'a case of mistaken identity or misread reputation that everyone in this world believes — and [[user]] decides whether to exploit or escape',
];

/**
 * Ideas: persona concepts that fit a bot, for a fresh start with no chat yet.
 * @param {object} p
 * @param {'mix'|'fit'|'wild'} [p.mix] how many grounded vs unexpected ideas
 * @param {string[]} [p.avoid] titles already shown, so a new batch does not repeat them
 */
export function buildIdeasPrompt({ freedom, lang, notes, charCard, mix = 'mix', avoid = [], gender, pronouns, cadenceCtx = null }) {
    const { fit, wild } = ideaSplit(mix);
    const total = fit + wild;
    const locked = roleLocked(charCard);
    const worldCard = isWorldCard(charCard, cadenceCtx);
    const worldLegalWild = Boolean(
        String(cadenceCtx?.grounding?.logic_boundaries ?? '').trim()
        || String(cadenceCtx?.grounding?.period_era ?? '').trim(),
    );
    const parts = [];
    const id = identityBlock(gender, pronouns, lang);
    if (id) parts.push(`${id}\nEvery idea keeps this gender${locked || worldLegalWild ? '' : ', if an idea considers a non-human role allowed by the setting'}.`);
    const cw = cadenceWorldBlock(cadenceCtx);
    if (cw) parts.push(cw);
    const cc = charBlock(charCard, '', cadenceCtx);
    if (cc) parts.push(cc);
    const n = String(notes ?? '').trim();
    if (n) parts.push(`AUTHOR'S NOTES (every idea must respect these):\n${maskMacros(n)}`);
    const seen = avoid.map(t => String(t ?? '').trim()).filter(Boolean);
    if (seen.length) parts.push(`ALREADY SUGGESTED (do not repeat these or close variations of them):\n${seen.map(t => `- ${maskMacros(t)}`).join('\n')}`);

    const asks = [];
    if (locked) {
        if (fit) asks.push(`${fit} FIT idea${fit > 1 ? 's' : ''}: the role exactly as the card fixes it, each a clearly different PERSON inside it (temperament, what they want, how they cope, how they treat the people around them). Avoid the most obvious take.`);
        if (wild) {
            asks.push(`${wild} WILD idea${wild > 1 ? 's' : ''}: surprising takes the player would never think of, still fully inside the fixed role and playable from the very first reply. Surprise comes from who [[user]] is, never from changing what the card fixes. Each takes a different angle; draw on these, or better:\n${ROLE_WILD_ANGLES.map(a => `  * ${a}`).join('\n')}`);
        }
    } else if (worldLegalWild) {
        if (fit) {
            asks.push(`${fit} FIT idea${fit > 1 ? 's' : ''}: deeply rooted in this world's era, social strata, and opening scene, each with a distinct standing and ${worldCard ? 'hook into the world' : 'dynamic with [[char]]'} (friction, tenderness, mystery, rivalry, dependence, protection…). Avoid the most obvious match.`);
        }
        if (wild) {
            asks.push(`${wild} WILD idea${wild > 1 ? 's' : ''}: surprising, against-the-grain concepts that stay 100% WORLD-LEGAL — obey the established era and logic boundaries strictly. Never use setting-breaking tropes (no aliens, time travel, isekai, or non-human twists in grounded historical/realistic worlds). Each takes a different in-world angle; draw on these, or better:\n${WORLD_LEGAL_WILD_ANGLES.map(a => `  * ${a}`).join('\n')}`);
        }
    } else {
        if (fit) asks.push(`${fit} FIT idea${fit > 1 ? 's' : ''}: grounded in the card and the opening scene, each with a clearly different ${worldCard ? 'hook into the setting' : 'dynamic with [[char]]'} (friction, tenderness, mystery, rivalry, dependence, protection…). Avoid the most obvious match.`);
        if (wild) {
            asks.push(`${wild} WILD idea${wild > 1 ? 's' : ''}: surprising, against the grain, ideas the player would never think of, yet still playable from the very first reply without breaking the facts of the opening scene. Each one takes a different angle; draw on these, or better:\n${WILD_ANGLES.map(a => `  * ${a}`).join('\n')}`);
        }
    }

    parts.push(
        `The player is about to start a NEW story${worldCard ? ' in this world' : ' with [[char]]'} and has no persona yet. Propose exactly ${total} persona concepts for [[user]], all different from each other:\n${asks.join('\n')}\n\n`
        + (locked
            ? 'Each idea: a short, vivid title, then 2-3 short lines: who [[user]] is as a person inside the fixed role; what they want and a habit or choice that shows it; the hook it gives the story. Never contradict the role, and never reveal what the card keeps from [[user]]. At most 45 words per idea.\n\n'
            : worldCard
                ? 'Each idea: a short, vivid title, then 2-3 short lines: [[user]]\'s concrete standing in this world and why they are in this scene; what they want and how they navigate society or factions; the hook it creates. At most 45 words per idea.\n\n'
                : 'Each idea: a short, vivid title, then 2-3 short lines: who [[user]] is and why they are in this scene; what they want and how they might respond to [[char]]; the dynamic or the hook it creates. At most 45 words per idea.\n\n')
        + 'Output exactly this format and nothing else, with fit or wild as the second field:\n@@IDEA | fit | Title\n(2-3 lines)\n@@IDEA | wild | Title\n(2-3 lines)',
    );
    return { systemPrompt: systemFor(lang, freedom, 'ideas'), prompt: parts.join('\n\n'), count: total };
}

/** Condense: rewrite every filled block so the whole sheet fits the size budget. */
export function buildCondensePrompt({ freedom, lang, size, name, sections, premise, gender, pronouns, nameInfo, notes, charCard, cadenceCtx }) {
    const keys = SECTION_KEYS.filter(k => String(sections?.[k] ?? '').trim());
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const specs = blockSpecs(size, {
        worldCard: isWorldCard(charCard, cadenceCtx),
        writingStyle: cadenceCtx?.toggles?.writingStyle,
        task: 'condense',
    });
    const prompt = [
        `PERSONA NAME: ${maskMacros(name || '(unnamed)')}`,
        identityBlock(gender, pronouns, lang),
        cadenceWorldBlock(cadenceCtx),
        premiseBlock(premise, roleLocked(charCard)),
        String(notes ?? '').trim() ? `AUTHOR'S NOTES (constraints only; add nothing to the sheet):\n${maskMacros(notes)}` : '',
        charBlock(charCard, premise, cadenceCtx),
        nameInfoBlock(nameInfo) ? `${nameInfoBlock(nameInfo)} Keep the name's meaning and gimmick while cutting.` : '',
        `CURRENT PERSONA SHEET (too long):\n${maskMacros(draft)}`,
        'Condense the filled blocks below. Keep established facts and preserve hedges and viewpoint attribution. Remove repetition and filler first. Keep the author\'s strongest exact lines in SAMPLES. Add nothing.\n\n'
        + `${keys.map(k => specs[k]).join('\n')}\n\n`
        + `${budgetLine(size)}\n\n`
        + `Output exactly this format and nothing else:\n${blockFormat(keys)}`,
    ].filter(Boolean).join('\n\n');
    return { systemPrompt: systemFor(lang, freedom, 'condense'), prompt, keys };
}

/** Mine: derive voice, samples and writing rules from the player's real messages. */
export function buildMinePrompt({ freedom, lang, size, name, transcript, stats, sections, gender, pronouns, charCard, cadenceCtx }) {
    const keys = ['voice', 'samples', 'rules'];
    const specs = blockSpecs(size, { worldCard: isWorldCard(charCard, cadenceCtx), writingStyle: cadenceCtx?.toggles?.writingStyle, task: 'mine' });
    const n = sizeSpec(size).lines.samples;
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const parts = [
        `PERSONA NAME: ${maskMacros(name || '(unnamed)')}`,
        identityBlock(gender, pronouns, lang),
        cadenceWorldBlock(cadenceCtx),
        roleBlock(charCard),
        `STATISTICS (computed from the player's messages, treat as fact):\n${formatStats(stats)}`,
        `THE PLAYER'S OWN MESSAGES, oldest first:\n${maskMacros(transcript)}`,
    ];
    if (draft) parts.push(`CURRENT PERSONA DRAFT (stay consistent with it, do not repeat it):\n${maskMacros(draft)}`);
    parts.push(
        'Study how this player really writes, then produce:\n'
        + `${specs.voice}\n`
        + `SAMPLES: exactly ${n} lines in the situations ${moods(n)}. Quote or condense REAL lines from the messages whenever a fitting one exists; when none fits, write a style-only example without adding facts or implying intent. Dialogue only, short.\n`
        + `${specs.rules} Ground them in the statistics (turn length, question habit, action markup, dialogue style).\n\n`
        + `${budgetLine(size)}\n\n`
        + `Output exactly this format and nothing else:\n${blockFormat(keys)}`,
    );
    return { systemPrompt: systemFor(lang, freedom, 'mine'), prompt: parts.filter(Boolean).join('\n\n') };
}

/** Output contract shared by Adjust and Grow. */
function evidenceOutput({ grow = false, hasFocus = false, replyPrefix = '' } = {}) {
    return [
        'Propose a whole replacement only for a layer with supported Pattern or Change evidence. Keep every still-true fact; do not copy unchanged layers or rewrite for style.',
        'Each EVIDENCE line must be: section | level | refs | claim. Use the lowercase section key and level, comma-separated IDs from the supplied lines, and a short explanation with the exact scope of the evidence. List every claim needed to support the proposed layer. Never invent IDs.',
        '- moment: an isolated action, ambiguous dialogue, a clipped line, or another character’s view. Show it as context only. One event can establish what happened without establishing a lasting feeling.',
        '- pattern: at least two distinct, complete player messages showing the same tendency. The player must confirm it.',
        '- change: a complete player line explicitly establishes the new fact or lasting change.'
            + (hasFocus ? ' You may cite focus only for a fact the author explicitly confirms there. A topic or request to explore a possibility alone supports no change.' : ''),
        'Other characters, clipped lines, and background material cannot establish Pattern or Change. If the evidence for a layer conflicts, report the conflict as moment, citing both sides, and omit that replacement. Do not infer future feelings or reveal GM-only facts.',
        (replyPrefix ? 'If proposing a replacement layer, begin with the call-name line shown below. Then output tagged blocks. ' : 'Output only tagged blocks. ')
            + 'Include only the layer blocks with supported proposals, then EVIDENCE, then '
            + (grow ? 'a short TITLE for the new stage if any layer changed, then ' : '')
            + 'a non-empty SUMMARY. If nothing changed, SUMMARY alone is valid; include EVIDENCE only if there is context worth reviewing.',
        replyPrefix + blockFormat(['tension', 'evidence', ...(grow ? ['title'] : []), 'summary'])
            .replace('(tension content)', '(example layer; include only changed layers)')
            .replace('(evidence content)', 'section | level | refs | claim')
            .replace('(title content)', '(2–5 words, no quotes or persona name)')
            .replace('(summary content)', '(briefly explain the proposals or why nothing changed)'),
    ].join('\n');
}

/** Evolve: propose a minimal patch after the story has moved on. */
export function buildEvolvePrompt({ freedom, lang, size, name, sections, transcript, gender, pronouns, premise, notes, charCard, cadenceCtx }) {
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const specs = blockSpecs(size, { worldCard: isWorldCard(charCard, cadenceCtx), writingStyle: cadenceCtx?.toggles?.writingStyle, task: 'evolve' });
    const prompt = [
        `PERSONA NAME: ${maskMacros(name || '(unnamed)')}`,
        identityBlock(gender, pronouns, lang),
        cadenceWorldBlock(cadenceCtx),
        premiseBlock(premise, roleLocked(charCard)),
        String(notes ?? '').trim() ? `AUTHOR'S NOTES:\n${maskMacros(notes)}` : '',
        charBlock(charCard, premise, cadenceCtx),
        `CURRENT PERSONA SHEET:\n${maskMacros(draft)}`,
        `RECENT STORY (oldest first, player/other labels identify who wrote each line):\n${maskMacros(transcript)}`,
        'Propose the smallest revisions supported by the recent story. A changed block must not be longer than before: replace what is no longer true instead of adding to it.',
        Object.values(specs).join('\n'),
        budgetLine(size),
        evidenceOutput(),
    ].filter(Boolean).join('\n\n');
    return { systemPrompt: systemFor(lang, freedom, 'evolve'), prompt };
}

/** Grow: propose the next stage as changes to the seed the editor will copy. */
export function buildGrowPrompt({ freedom, lang, size, name, callName, sections, transcript, focus, notes, charCard, premise, gender, pronouns, nameInfo, cadenceCtx = null }) {
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const specs = blockSpecs(size, {
        worldCard: isWorldCard(charCard, cadenceCtx),
        writingStyle: cadenceCtx?.toggles?.writingStyle,
        task: 'grow',
    });
    const { naming, replyPrefix } = thaiPersonaNaming(name, lang, callName, sections, { mayWriteCore: true });
    const parts = [
        `PERSONA NAME (stays the same): ${maskMacros(name || '(unnamed)')}`,
        naming,
        identityBlock(gender, pronouns, lang),
        cadenceWorldBlock(cadenceCtx),
        premiseBlock(premise, roleLocked(charCard)),
        String(notes ?? '').trim() ? `AUTHOR'S NOTES:\n${maskMacros(notes)}` : '',
        nameInfoBlock(nameInfo),
        charBlock(charCard, premise, cadenceCtx),
        `SEED PERSONA (the player kept it sparse on purpose, to stay free while the story found its shape):\n${maskMacros(draft)}`,
        transcript ? `THE STORY SO FAR (oldest first, player/other labels identify who wrote each line):\n${maskMacros(transcript)}` : '',
        focus ? `WHAT HAS GROWN (author evidence, ref: focus):\n${maskMacros(focus)}`
            : 'WHAT HAS GROWN: not named by the author. Expand a thread only if the player established it and the seed leaves it sparse.',
        'Propose the NEXT STAGE of the same person. The editor copies the seed and applies only the selected replacement layers. The larger size leaves room for supported detail; keep untouched areas as open as the seed left them.',
        transcript ? 'SAMPLES: keep seed lines that still fit; quote or condense the player’s own lines where they illustrate a supported change.' : '',
        Object.values(specs).join('\n'),
        budgetLine(size),
        evidenceOutput({ grow: true, hasFocus: Boolean(focus), replyPrefix }),
    ];
    return { systemPrompt: systemFor(lang, freedom, 'grow', { thaiCallName: Boolean(naming) }), prompt: parts.filter(Boolean).join('\n\n') };
}

/** Lore: expand supported detail in optional keyword-triggered entries. */
export function buildLorePrompt({ freedom, lang, size, name, callName, notes, sections, charCard, premise, gender, pronouns, nameInfo, cadenceCtx = null, keywordLanguage, worldCard = isWorldCard(charCard, cadenceCtx) }) {
    const draft = draftText(sections, lang === 'auto' ? 'en' : lang);
    const words = { lean: '30-70', standard: '40-90', rich: '50-120' }[size] ?? '30-70';
    const hasPremise = Boolean(String(premise ?? '').trim());
    const { naming, replyPrefix } = thaiPersonaNaming(name, lang, callName, sections);
    const parts = [`PERSONA NAME: ${maskMacros(name || '(unnamed)')}`];
    if (naming) parts.push(naming);
    const id = identityBlock(gender, pronouns, lang);
    if (id) parts.push(id);
    const cw = cadenceWorldBlock(cadenceCtx);
    if (cw) parts.push(cw);
    if (hasPremise) parts.push(premiseBlock(premise, roleLocked(charCard)));
    const nib = nameInfoBlock(nameInfo);
    if (nib) parts.push(`${nib}\nOne entry may tell where the name comes from: when its origin is established and useful in play.`);
    parts.push(`AUTHOR'S ROUGH NOTES:\n${notesText(notes, null, premise)}`);
    if (draft) parts.push(`CURRENT PERSONA SHEET (always in the prompt, so do not repeat its content, but every entry must agree with it${hasPremise ? ' and with the PREMISE; if they disagree, the premise wins' : ''}):\n${maskMacros(draft)}`);
    const cc = charBlock(charCard, premise, cadenceCtx, worldCard);
    if (cc) parts.push(`${cc}\n(Background only: use it to ground the persona in the setting. The persona is the subject of each entry.)`);
    if (worldCard && lang === 'th') parts.push('For Thai entry prose, use natural references such as สมาชิกในหน่วย or คนรอบข้าง when these fit, or use the named NPC who actually acts.');
    if (lang === 'th' || /\bThai\b/i.test(keywordLanguage ?? '')) {
        parts.push('THAI TRIGGER KEYS: Thai matching can fire inside unrelated words. Avoid bare one-syllable or high-collision primary keys such as กรง, ชื่อ, หู, ตา, มือ, หน้า, ใจ, ตัว, คน, งาน. Prefer specific compounds or concrete scene phrases such as กรงขัง, ศูนย์วิจัย, นามแฝง, แพทย์สนาม, or สารคัดหลั่ง. If a short or setting-ubiquitous key such as หู, หาง, ชื่อ, ผู้ติดเชื้อ, or เลือด is necessary, require Selective AND (selective: true with non-empty keysecondary) using @@AND_ANY. Choose distinct secondary terms that narrow the match to the persona’s actual situation.');
    }
    parts.push(
        'Suggest up to 6 keyword-triggered entries specific to [[user]], only when the material is useful in play and suitable to surface in context. Keep the always-on sheet intact.\n'
        + (hasPremise
            ? 'Every entry must grow directly out of the PREMISE and the sheet. Use established places, objects, people, customs or limits that matter to the concept. An entry that would still make sense for a different persona is wrong; replace it.\n'
            : 'Draw on what the notes and sheet establish: places, objects, routines or past episodes the author established. An entry that would make sense for any persona is wrong; replace it.\n')
        + `Choose the scene where each fact would help first. Then propose phrases a player would actually say in that scene. Write the trigger keys in ${maskMacros(keywordLanguage || (lang === 'th' ? 'Thai' : 'English'))}. Preserve established spellings of proper names. Include known aliases or local names only when a speaker would use them. Write the title and content in the content language.\n`
        + 'Use 1–8 literal primary keys, comma separated. Add 1–8 secondary keys only when at least one is needed along with a primary key. Do not use regex or put commas or pipes inside keys. Keep private GM information out of the title, keys and content.\n'
        + `Give each entry a short title and ${words} words in third person about [[user]]. Describe established details or past events. Leave future choices and outcomes open.\n\n`
        + 'Output exactly this format and nothing else. Omit the @@AND_ANY line entirely when secondary keys are unnecessary:\n'
        + `${replyPrefix}@@ENTRY | Title | primary key one, primary key two\n@@AND_ANY | secondary key one\n(content)\n\nIf you have no suitable entries, output only @@NONE.`,
    );
    return { systemPrompt: systemFor(lang, freedom, 'lore', { thaiCallName: Boolean(naming), worldLore: worldCard }), prompt: parts.join('\n\n') };
}
