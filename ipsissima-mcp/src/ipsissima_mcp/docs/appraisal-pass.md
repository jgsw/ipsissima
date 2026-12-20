# Appraising a text, on request

Profile 1.28, 19 November 2026. Read this only when the user has asked for an appraisal. A map
reports what a text says and never evaluates it, so Ipsissima appraises only on request: "critique
this", "what's wrong with it", "its weaknesses", "how could it be strengthened", "assess", "evaluate",
"how good is the argument". An appraisal assesses three things, where the text has them:
- **the argumentation:** whether the premises are acceptable and the inferences go through;
- **the mechanisms:** whether the causal mechanisms it invokes are plausible, and, only if the user
  chooses it, whether they stand up against evidence from outside the text (part 4);
- **the comparisons:** whether its systematic comparisons are cogent.

## What the trial found, and what follows

Twelve blind appraisals of three texts were judged blind (18 November 2026): half were written with
the checked map, half from the text alone.
- **The map made appraisals more exact.** Writers with the map never put their own words in quotation
  marks; writers with the text alone did so ten times. Map appraisals were also a little better
  argued: fidelity, depth and the strength of the top three were all rated higher.
- **It did not make them find more or stronger objections.** Every objection rated 4 or 5 for strength
  was found by both arms.
- **Having the comparisons and the mechanism laid out did not prompt a critique of them.** Comparisons
  were assessed slightly worse with the map.
- **Two runs differed about as much as the two arms did.**

So:
- **A map is not worth making for the appraisal alone.** Where there is no map, offer the user the
  choice with its costs (`argdown_plan` with `intent: "appraise"` states them), and make the map only
  if they want it anyway.
- **Use the map for what it is good at:** exactness, and the computed questions in `argdown_audit`.
  Don't spend the appraisal re-reading the map. Read the text, and use the audit to make sure the
  mechanism and the comparisons are assessed, not passed over.
- **Depth beats breadth.** The judges preferred a few criticisms argued to a verdict over many in a line.

## The routes

| route | when | what you write |
|---|---|---|
| **from the map** | a checked map exists | the report, its claims linked to the map |
| **from the text** | no map, and the user chose it | the report, with no links |
| **pooled** | no map, the user chose it | two independent appraisals, then one report from both |
| **map first** | no map, and the user wants one anyway | the ORDER OF WORK, then the from-map route |

**Pooled:** run the two appraisals in separate fresh sessions, so neither sees the other. Then merge
them: keep every distinct criticism, and rank the merged set.

## The three moves

### 1. Diagnose: where to look

Call `argdown_audit` on the map. It lists, from the map alone, with what most rests on first:
- the premises the reconstruction had to supply;
- the concessions and objections the map records no reply to;
- the sets the text says cannot all hold;
- the causal steps that are only asserted, or put as possibilities;
- an outcome the chain never reaches, or a start that leads nowhere;
- each causal move's critical questions the map records nothing on;
- declared rival accounts no reason bears on differently;
- comparison tables' empty cells, and pairs alike but judged apart.

These are facts about the map, not verdicts. Each is a place to look. A group of more than three is
summarised, with its three heaviest shown and the rest marked `more`: read them all. How much rests on a
claim only orders the list. A load-bearing claim is a linchpin, not a weakness; Study's "which would
cost the most?" names those. Decide, for each worth pursuing, whether it is a weakness of the text, a
limit of the reconstruction, or nothing.

**Also go through the forms** the map names: each argument's scheme, and each bridge's causal
scheme. Ask their critical questions (`argdown_method("method")` lists them). And read the text
again where the audit points.

### 2. Appraise, and 3. Report

The appraisal is one document: a report in Markdown beside the map, named `<map stem>.appraisal.md`.
Ipsissima shows it in the Appraisal pane, with its references as links into the map and the text.
Nothing is written into the map. (Profile 1.27 put appraisal claims in a sibling `.argdown` file. In
use they were hidden until switched on, drawn far from what they appraised, and hard to read; the
argued verdicts, which are the value, are prose.)

**What it says.** Aim for about 1,500 to 2,000 words:
- **The argument in brief:** at most 200 words.
- **The criticisms, ranked, most powerful first.** For the leading three to five:
  - what the author says, quoted, with the page;
  - the objection;
  - the author's best reply;
  - whether it succeeds, and why.

  Cover the mechanism and the comparisons where the text has them: the audit says where to look.
- **Strengthenings:** how the position could be made stronger, and the most powerful criticisms of that
  stronger version, which is what the author "could have said if the argument were better".
- **Where a critique should aim:** a paragraph. Objections to the whole strategy, which attach to no
  single claim, go here.

**Links.** Name what you appraise so the reader can go to it:
- **A claim or argument of the map:** its title, exactly, between ‹ and ›: "‹The explanation bootstraps›".
  Use the map's titles, never your own wording of a claim; the checker refuses a title the map does not
  have. In the Mechanism view the same link selects the step the claim states, so a causal step is
  named by the claim that states it.
- **A state of the mechanism:** `[its label](#state:ID)`, with the state's id from the map's
  `mechanism:` block.
- **A table:** `[its label](#table:FRAME)`, with the frame's id from `frames:`.
- **A page of the text:** write it as "(p. 431)" or "pp. 12–14"; the pane opens the Manuscript there.

Link where it helps the reader find the thing, not every mention. A paragraph with one or two links is
easier to read than one where every phrase is underlined.

**Quote exactly, and only the text.** Put the page in brackets straight after the quotation:
"words" (p. 431). Never put your own wording in quotation marks, however natural it is to voice the
author. A paraphrase gets a page and no quotation marks. Mark recalled literature "(from memory)".

**Check it** with `argdown_check` on the `.md` file, with `source_root`:
- **a quotation not in the text** is queried;
- **a quotation on another page than cited** is a fault;
- **a link to a title, state or table the map does not have** is a fault, with the nearest title.

Repeat until it reports ok.

## 4. The mechanism against the evidence: only when the user chose it

Read this part only when the user chose it from `argdown_plan` (`appraisal.evidence`). It tests
the steps of the text's mechanism against evidence from outside the text. It costs several times an
ordinary appraisal, so it is never done unasked. Before you start, tell the user that it will search
the web. Search with the titles of works and the claims at issue, never with the user's own text.
(Rulings of 18 December 2026, after the Bates pilot.)

**Which steps.** A step is a claim of the map that carries `causes:`; with no map, a causal claim
the text makes. Take the few that most rests on: those `argdown_audit` lists first (only asserted,
put as possibilities, critical questions unanswered), and the step the text's conclusion needs.
Three or four steps argued to a verdict are worth more than every step in a line.

**Where to look, in this order.**
1. **The text's own references for the step.** A study the text cites may report what the text does
   not, or state a condition the text drops. A comparison table (`frames:`) often lists them
   already. In the pilot this was both the cheapest source and the most productive.
2. **Independent studies** of the same step.
3. **Evidence at scale:** what happened where the policy was adopted.

Look in the user's own Zotero library before the web: it is on their machine, and it holds full
texts where the web often gives only an abstract.

**Ask for the papers; do not fetch them.** Once the searches have found the sources a step needs,
look each up with `zotero_lookup`, by DOI or else by title. For every source the library lacks, or
holds without a file, give the user a reading list, and wait for their answer before reading any
publisher's page. Do not download papers from publishers' sites yourself. Most licences, an
institution's included, forbid automated or systematic downloading, and the sites often refuse it
anyway: four of the six the pilot tried did. With the list, the access is the user's own, through
their institution, and the papers stay in their library for next time. (Added 18 December 2026.)

The reading list has two parts:
- **The identifiers alone,** one to a line, in a code block: a DOI, an ISBN for a book, an arXiv ID
  for a preprint. Zotero's Add Item by Identifier (the wand on its toolbar) takes several pasted at
  once.
- **The same works with what each is for,** the ones the steps need most first: author, year, the
  title in italics, the step as ‹title›, and the kind (*the same study*, *another study*, *at
  scale*). Give a link to the page of any work with no identifier.

Tell the user that this adds the records only. For the full texts, they open each work while signed
in through their institution and save it with the Zotero Connector. Zotero's Find Available PDF
adds open-access copies. Ask them to say when they have saved what they can, or to go on without.
Then read each work from the file `zotero_lookup` names. For a work they could not get, read what
the web offers openly. If that is only the abstract, say so in the step's section.

**The evidence goes in the report**, in a part of its own after the ranked criticisms, with a
numbered section for each step. A finding strong enough to rank among the criticisms is ranked there
as well, with a pointer to its section ("section 3"). Call them sections, not cards: Ipsissima's
cards are things on screen (a paragraph in the Exposition view, Study's prompts), and these are
headings in a report.

**One section for each step,** under the same five headings:
- **The step:** its claim as ‹title›, and the two states it joins as state links.
- **What the text says:** quoted, with the page, and the evidence the text gives for it.
- **Outside the text:** each source, marked by kind (*the same study*, *another study*, *at scale*)
  and by direction (supports, qualifies, cuts against). Say what was read: the full text, or the
  abstract only. Then say how far it carries, in two parts:
  - *The kind of evidence:* a trial, a comparison of before with after, a model's attribution,
    preliminary figures.
  - *From there to here:* whether it transfers to this step. Answer the questions of the From there
    to here scheme by name (`argdown_method("mechanism-parallel")` lists them): is the mechanism
    of action present here; are its support factors; is there a counteracting mechanism here that
    was absent there. Where the map has a From there to here bridge for the step, these are that
    bridge's critical questions, and the section answers them.
- **Looked for, not found:** what was sought and could not be read, and any secondary source.
- **Verdict:** for the step alone. Say whether the finding is a weakness of the text, a limit of the
  reconstruction, or both.

**Outside sources are paraphrased, never quoted.** Set their titles in italics: the checker queries
anything in quotation marks that it cannot find in the text. End with a list, "Sources read", naming
each source in full, with what was read of it.

**A secondary source is a pointer, not evidence.** A summary by someone else (a research centre's
digest, a review that reports a study's figures) may say that a primary source exists and roughly
what it finds. Put it under "Looked for, not found", naming the primary. Its figures stay out of the
section, and it never carries a verdict: nothing in it can be checked against the work it reports.

## Handing it over

The deliverable is the map, its `source/`, and the report beside them. Tell the user:
- what the audit pointed at;
- the three criticisms you rank highest;
- that the report opens in Ipsissima's Appraisal pane, where its links go to the map.

`zotero_store` carries the report inside the map's bundle, and stores it as its own attachment.
