# SillyTavern-PersonaWeaver

The weaver who weaves your high quality persona.

A SillyTavern extension that turns a rough persona into a layered one.

You keep writing personas the way you always do, a few rough lines. Weaver keeps every fact in them and adds the layers that make a persona feel like a person: inner conflict, real voice samples, what each side knows about the other, and rules for how an AI should write your turns.

Works with SillyTavern 1.19 and newer. No server plugin.

## Install

Extensions → Install extension → paste this repository's URL. Or copy the folder to `public/scripts/extensions/third-party/SillyTavern-PersonaWeaver/` and reload.

Open it from the wand menu next to the chat box, from the Extensions panel, or with `/persona-weaver` (alias `/pweave`).

If it won't open or looks wrong on a phone: Extensions → Persona Weaver → **ตรวจปัญหา** (Diagnose), or `/pweave-debug`. It opens the weaver, measures what is really on screen, and gives you a report to copy and send.

## API and asking first

Pick the API Weaver uses: SillyTavern's main connection, or any Connection Manager profile (for example a cheap, fast model just for persona work). The choice is in the bar at the top of the window and in the Extensions panel.

**Nothing is sent without asking.** Before every request a dialog shows the task, the API it will go to (you can switch it right there), roughly how many tokens go out and the maximum that can come back, and, on demand, the exact text being sent. *Cancel* sends nothing. There is no silent fallback to another API.

**Thinking models** (DeepSeek reasoner / v4 pro, R1, o-series, Gemini thinking) count their reasoning against the answer limit. With a small limit they can think until it runs out and send back no answer, while the provider still bills those tokens. Weaver notices when a reply holds reasoning but no answer, says so, remembers that this API thinks first, and offers to send again with four times the room (up to 16 000 tokens). From then on the dialog gives that API the larger limit and says why. If it still runs out, raise *Max tokens* in the Extensions panel or lower the reasoning effort in the API's preset.

**DeepSeek profiles answer without thinking by default.** DeepSeek v4-pro can think through thousands of tokens on a persona task and still write nothing, and its `reasoning_effort` cannot help (DeepSeek raises "low" to "high" on v4-pro). So on a DeepSeek Connection Manager profile, Weaver asks for `thinking: disabled` (SillyTavern's *Request model reasoning*, overridden for Weaver's own requests only; your chat keeps its preset). The confirm dialog says so. Tick *Let DeepSeek think before answering* in the Extensions panel to have it think again. Other APIs, and the main connection, follow their preset.

## Persona size

The persona is in the prompt on every turn, so Weaver writes to a budget:

| Size | Budget | Conflicts | Samples | Knows | Rules |
|---|---|---|---|---|---|
| Lean (default) | ~320 tokens | 2 | 3 | 2 | 3 |
| Standard | ~480 tokens | 3 | 4 | 3 | 4 |
| Rich | ~760 tokens | 4 | 5 | 4 | 5 |

The model is told the budget and per-block word limits, asked never to repeat a fact across blocks, and Weaver checks the returned layers against their line limits. The token count at the bottom shows `used / budget`; when it is over, **Condense** (the compress button) rewrites the filled layers down to the budget in one request, keeping the facts. Evolve (Adjust) may replace what is no longer true but must not grow a layer; Evolve (Grow a new stage) writes to a larger size on purpose.

**Creative freedom** controls how much the model can add at any size. **Open** keeps the focus on present motives and leaves room for the story to develop. **Balanced** is the default and allows enough past detail to explain current choices. **Defined** gives the model more room to develop past commitments, beliefs and ties to the world. All three keep facts you've established and leave future decisions to you. The selector sits next to Size. Choose **Open** for more room to discover the persona in play, or **Defined** for a more developed starting point.

## What it does

The Weave tab is four numbered steps you can fold away: **1 Basics** (new or existing persona, the bot, gender and pronouns), **2 Concept** (your notes, or ideas from the bot turned into a premise), **3 Weave and name**, **4 Lorebook** (optional). A step shows a tick once it is done.

**Cadence Pre-Flight bridge & Constant Lore fallback.** When [Cadence](https://github.com/inathael-58/SillyTavern-Cadence) (`v0.5.6+`) has scanned the picked bot, Weaver automatically reuses its spoiler-free World Grounding and World Fabric (era, logic boundaries, social strata, culture/naming, protagonist hooks, narrative style) and skips sending raw Constant Lore to save tokens. When Cadence is not installed, not scanned yet, or toggled off in Step 1, Weaver strips HTML/CSS/SVG noise from the card and falls back to the bot's enabled Constant Lore entries (skipping GM-only/secret/rules entries). World/Narrator cards automatically adapt `ASYMMETRY` to factions and society, and `WILD` ideas stay strictly world-legal whenever era or logic boundaries are known.

**Bots that fix your role.** Many cards already decide who `{{user}}` is (a disciple of this sect, the new maid, the reborn deity who doesn't know it yet). Weaver reads that from the card: sections whose heading reads like the premise or the player's role, lines such as "`{{user}}` is…", and the scenario, wherever they sit in a long description. Writing rules ("never write `{{user}}`'s dialogue") and mechanics are skipped. When a role is found, step 1 says so and shows what was read. Ideas, weaving, names and lore then stay inside that role: the ideas vary the *person* (temperament, motives, habits, private secrets, a hidden reason for being there) instead of changing what the card fixes, and anything the card keeps from `{{user}}` stays out of the persona. Tick *Let ideas break out of this role* to treat it as a starting point instead.

**Names.** A name and surname are a status in the story, so Weaver suggests them. For a new persona, *Weave all layers* also returns about eight names in the same request, each with a short note on what it signals (old nobility, fallen house, commoner, foreigner, an alias that hides the truth…). Tap one to put it in the name field; *More names* adds another batch without repeats. Pick where names come from: *From the bot's world* (the titles and keywords of the bot's lorebook, linked or embedded in the card, never their contents; GM-only entries and bracketed notes in titles are left out), *Brand new*, or *Mixed*. Names follow the persona's gender, the premise and the setting's naming style.

Every suggested name **means something**: each comes as *name, meaning, gimmick*. The gimmick turns the meaning into something playable (an irony between name and person, a habit or superstition, a power or curse, how people react to hearing it). Pick a name and its meaning card opens: edit it freely, then *Work the meaning into the persona* rewrites only Core and the one or two layers where the gimmick fits best, without re-weaving the rest. Later weaves, condense and lorebook entries keep the meaning too (a lore entry may tell who gave the name and why). Typed your own name? *Find its meaning* gives it a meaning and gimmick.

**Weave.** Paste rough notes, press *Weave all layers*. You get seven editable layers:

| Layer | What it holds |
|---|---|
| Core | Who they are, what they want now |
| Appearance | Everyday details others can see, such as clothing, fabrics, posture, or signs of a trade |
| Inner conflict | Competing motives or ways of coping, when the persona supports them |
| Voice | Rhythm, habits, what they never say |
| Voice samples | Short lines of dialogue in different moods (angry, tender, deflecting…) |
| What each knows | What `{{user}}` and `{{char}}` each know, assume, or overlook, if relevant |
| Writing rules | Turn length, point of view, never deciding for `{{char}}`, how to end a turn |

Every layer has its own rewrite button. Text you already wrote in a layer is treated as your intent: kept and sharpened, not replaced. *Undo* steps back through the last ten AI changes.

**Fresh start, no chat yet.** Weave never needs a chat. Pick the bot under *Build for this bot* (this chat's character, any other character, or none) and Weaver reads its card **and its opening message**, the one on screen if you swiped to another greeting, because that is usually where the bot decides who `{{user}}` is and why they are there. Notes can be empty: Weaver then invents someone who fits the scene. Or press *Suggest ideas from the bot*: six short concepts per batch, half grounded in the scene and half wild (not what the scene assumes, a forgotten link to the bot, a reversed power balance, a genre collision, an absurd premise played straight…). Choose *Mixed*, *Fit the scene* or *Wild and unexpected only*. *More ideas* adds another batch without repeating titles. Tap *Use as premise* on one (or several, to combine them). The **premise** gets its own box and goes to the model first, ahead of your notes and any older layers: weave rewrites whatever no longer fits it, the opening scene keeps only its hard facts (place, moment, who is there), and lorebook entries must grow out of it (its origin, rules and costs, the things and people bound to it, the secret at its center) instead of generic backstory.

**Gender and pronouns.** Set the persona's gender (or leave it to the notes) and, optionally, exact pronouns such as `ข้า/เจ้า` or `she/her`. Every prompt gets it, ideas included. In Thai that also fixes the narration pronoun (เธอ / เขา), first-person pronouns and polite particles (ค่ะ / ครับ). Core opens with the gender and pronouns so the bot reading the persona uses them too. Mine and Evolve are for later, once you have played a while.

**Mine from chat.** Reads your own messages in the current chat, measures how you actually write (median length, question and ellipsis habits, quoted speech, `*action*` markup), then builds Voice, Samples and Rules from your real lines. Impersonate then sounds like you.

**Evolve** shows a before-and-after review with the source lines that support each proposal. A **Moment** provides context. To choose a **Pattern** you recognize, tap *Accept as a change*. You can tap it again to withdraw it. You can choose supported **Change** layers one at a time or use *Select all Change layers*. Review what the source actually establishes before applying.

- **Adjust.** Reads the recent story and proposes small revisions. Choose the layers you want and press *Apply to draft*. Undo restores the draft in one step. To keep playing with the current persona as saved, discard the proposal.
- **Grow a new stage.** Start from the active persona or the editor. Use recent chat, describe a change in your own words, or do both. Grow defaults to one size up (Lean → Standard → Rich), with room for the changes you select. Edit the stage title and press *Open as a new persona* to review the new draft in Weave under the same name. It contains the original layers with your selected changes. *Create persona* saves the new stage with a copy of the source avatar when one is available. It can share the source lorebook or get its own `PW - <name> (<stage>)` book, seeded from the source when you add entries.

If the chat, source persona or draft changes while a proposal is pending, review the current context and ask for a fresh proposal.

**Lorebook (optional).** Add extra details that appear when their keywords come up in chat. The always-on persona sheet stays intact. Weaver uses the lorebook attached to the active persona. For a new book, it suggests `PW - <persona name>` and adds a number if that name is taken. Saving skips identical entries. In Step 4, open *Review lore changes* to see the destination, choose an entry by UID, check the before and after values and explicitly skip entries. Confirming keeps the plan in the draft until you press Save. Weaver checks the reviewed book again, writes the approved changes, and reads them back before linking the book to the Persona. If the book changed during review, inspect the differences and review it again. If the write result is uncertain, the next save checks the book before attempting a write.

- **Trigger keys.** Choose the key language separately from the persona's language. With the secondary-key rule enabled, World Info needs a match in both groups. The primary and secondary matches can come from different messages within its scan depth.
- **Shared books and copies.** In the review, choose the shared book explicitly or choose a separate copy. Grow keeps the source book linked when there are no new lore changes. With changes, it seeds a separate book for the new stage.
- **Save the persona by itself.** Turn off *Add extra details to a lorebook* before saving. Existing lorebook links are retained. To recover from a partial save, check the named book and persona before trying again. If the avatar creation result is uncertain, check Persona Management for the avatar.

## Notes

- The full persona is shown with a live token count against the size budget.
- The `{{user}}` and `{{char}}` macros are protected while talking to the model. SillyTavern normally swaps them for real names inside raw generations, which would leave names where macros belong.
- **Thai spacing.** Models copy the spacing they see around names, so "ไป {{user}} ที่" tends to spread. With the option on (default), spaces between Thai text and `{{user}}`, `{{char}}` or a character name are removed, both in generated text and again on save. Spaces next to English text are never touched.
- **Output language.** *Auto* writes in the bot card's language, because the persona is read next to that card on every turn: Thai notes for an English bot give an English persona. With no bot picked, Auto follows your notes. Pick Thai or English to override.
- **Your notes' language is not a clue.** Every prompt says that the language you write notes in says nothing about the persona: nationality, culture, names, places and customs come from the bot's world unless your notes or the card say otherwise. Thai notes for a Western bot no longer give a Thai girl with romanized Thai names.
- **Names follow the world, not the language.** Weaver reads which script the bot's world writes names in (the bot's own name decides; otherwise its lorebook titles, then its card), tells the model to take names from that culture, leaves out lorebook titles written in another script, and drops any suggestion in another script. A Western bot gets Western names in Latin letters even when your notes or the persona are in Thai; only the meaning and gimmick follow the output language. Want a name from another culture anyway? Type it in the name field and press *Find its meaning*.
- The interface is available in Thai and English. Strings live in `i18n.js`.
- Your work in the window is kept in memory while the page stays open, so closing and reopening does not lose it.
- If the model does not follow the block format, the raw output is shown under the editor so nothing is lost.

## Updates

Weaver compares the version it is running with the one installed on the server (when the page loads, when you open it, and when the chat changes). Browsers, and iOS home-screen apps especially, often keep running old files after *Update*. If a newer version is installed, a toast and a badge in the window title say so; tap either, or *Load latest version* in the Extensions panel, to fetch every file fresh and reload. An open draft survives the reload.

## Development

See the [development roadmap](ROADMAP.md) for proposed 0.11 and 0.12 work, implementation specs, and acceptance tests (in Thai).

Pure logic is in `core.js`, `prompts.js` and `i18n.js` and has no SillyTavern imports. `api.js` sends one request to the chosen API. When you bump the version, change it in both `manifest.json` and `VERSION` in `index.js` (a test checks they match), and add any new file to `FILES` in `index.js`.

```
node --test test/core.test.mjs
```
