#!/usr/bin/env python3
"""Ipsissima-MCP — the tools an assistant needs to turn a document into a map that cites it.

    ipsissima-mcp                 # stdio, which is what an MCP client launches

WHAT THIS SERVER DOES AND DOES NOT DO. It does not reconstruct arguments. The judgement that
turns a paper into a map belongs to the model on the other end of the connection, and the
instructions for it are served as PROMPTS — `docs/extraction-prompt.md`, loaded fresh every run,
so improving a reconstruction means editing prose rather than shipping a release.

What the server provides is everything mechanical around that judgement, and the mechanical half
is most of the cost:

  * working out WHAT WAS ASKED FOR before anything expensive starts (`argdown_plan`)
  * getting the text out of a PDF, .docx, .epub or HTML with its paragraphs intact
  * saying when a PDF is too damaged to convert mechanically, and handing back page crops
  * checking a finished reconstruction against the text it cites, in a form a fix loop can act on

THE ORDER MATTERS, and one tool enforces it. A reconstruction is the expensive step, and the two
requests "make a map of each article in this folder" and "make one map from the chapters in this
folder" are indistinguishable from the files alone. So `argdown_plan` returns QUESTIONS as data, and
`extract_text` refuses a multi-source run that has not answered them. Asking is not politeness
here; it is the difference between one reconstruction and six.

VOCABULARY. "Argdown map", "Ipsissima diagram", "argument map", "reconstruct the argument",
"map this paper" all name the same job. The server instructions say so, because users say all
five.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from mcp.server import MCPServer
from unpetrify import tools as _unpetrify

HERE = Path(__file__).resolve().parent

#: The prompts and reference documents, INSIDE the package rather than beside it.
#:
#: They used to be found by walking up from this file to `ipsissima-mcp/docs`, which is only
#: where they live in a source checkout. Installed anywhere else, that walk arrives above
#: site-packages and every prompt the server serves comes back as "(missing: ...)": a server that
#: starts, registers, answers its handshake, and hands the model an apology instead of the
#: instructions. Editable installs hide it completely, which is why it survived this long.
DOCS = HERE / "docs"

sys.path.insert(0, str(HERE))

INSTRUCTIONS = """\
Ipsissima-MCP turns documents into Argdown maps that cite the text they read, and checks finished
maps against their sources.

WHAT THE MAP IS FOR. A map is one ordinary Argdown file holding several layers of a text, each
feeding a way into it in Ipsissima:
  - the argument and its reasons: the Reasons view, What if…? (suppose a claim false and see what
    loses its support), Study, and Weigh the accounts (each rival account, the reasons for and
    against it);
  - the order the text tells them in: the Exposition view;
  - the causal chain it says happens: the Mechanism view;
  - the questions it asks: the question the map opens on;
  - the comparisons it draws: the Tables panel.
The reader questions the map, not only looks at it. Record what makes those questions answerable:
draw a reason's relation to each account it bears on, and leave an absence as an absence -- an
empty cell is a question for the reader, not a gap to fill. `argdown_plan` says which layers a
text seems to offer; the method documents say how each is made.

WHAT USERS CALL THIS. "Make an Argdown", "make an Ipsissima diagram", "map the argument",
"reconstruct this paper", "make an argument map" are all the same request. Treat them as such.
"Map the debate" and "the arguments for and against X" are the same request minus the text —
A MAP WITH NO SOURCE TEXT below says what changes.

THE ORDER OF WORK
  1. `argdown_plan` — always, before anything expensive. It reports what it found, which route each
     source will take, and what is genuinely ambiguous. If it returns `questions`, PUT THEM TO
     THE USER and do not guess: reconstructing the wrong text, or making one map where six were
     wanted, costs the user real money.
  2. `extract_text` — writes the structured Markdown a reconstruction can point at.
  3. Reconstruct. Read the method first: `argdown_method("all")` serves every document a
     reconstruction reads, in two or three parts (or use the `reconstruct_argument` prompt, if your
     client fetches prompts). The reconstruction itself is your judgement, not a tool.
  4. `argdown_check` — repeatedly, until it reports ok. It returns faults with locations
     and fixes; apply the fixes, do not rewrite the map.
  5. Where the map names inference rules, `next` will say how many formalizations carry no
     `formalized:` stamp. PUT THAT TO THE USER. The stamp records that a person has read the
     formula against the claim and found it fair — you cannot do that reading for them, and a
     value invented here would vouch for an agreement nobody made. They run
     `check_argdown.py <file> --stamp` when they are satisfied.

THE TEXT'S COMPARISONS ARE READ WITH EVERY ARGUMENT (since 22 Oct 2026, as the mechanism is).
Read `argdown_method("tabulation")` with the reconstruction documents, before writing any node:
cases against a definition, options against criteria, studies against questions and rival
accounts against findings are declared as `frames:` and claims placed in them with `about:`. Where
the text compares nothing, write `frames: none`. Extraction notes a table the text cites but the
conversion lost: once the skeleton says a frame uses it, rebuild it from its page, before writing
the claims that quote it.

APPRAISAL ON REQUEST, NEVER BY DEFAULT (profile 1.28, ruled 19 Nov 2026). A map reports what a
text says; it does not evaluate it. Appraise only when the user asks in words like "critique",
"what's wrong with", "weaknesses", "how could it be strengthened", "assess", "evaluate", "how
good is". Then call `argdown_plan` with `intent: "appraise"` and read `argdown_method("appraisal")`.
If there is NO MAP and the user wants only the appraisal, OFFER THE CHOICE with its costs (the
plan states them): a blind trial found a map makes an appraisal more exact, not more insightful,
so a map is not worth making for the appraisal alone unless the user wants one anyway. The
appraisal is a ranked report beside the map, `<map>.appraisal.md`, naming the map's claims as
‹their titles› so Ipsissima's Appraisal pane links each to the map; `argdown_check` checks its
quotations and its links, and `argdown_audit` lists what the map records no reply, reason or
evidence for. Testing the mechanism against evidence from outside the text searches the web and
costs more: the plan offers it (`appraisal.evidence`), and it runs only if the user chooses it.

EXTRACTION ALONE IS A COMPLETE REQUEST. "Just get me the text" or "extract the markdown" stops
after step 2. Do not go on to reconstruct unless asked.

LEAVE THE FOLDER AS YOU WOULD HAND IT OVER. The deliverable is the .argdown and its source/
folder, nothing else. If you wrote a scratch map to try the checker's conventions — a
probe.argdown, a test file — delete it before you report the job done: it sits beside the real
map wearing the same extension, and the user or the next session has to open it to learn it
means nothing. You should rarely need one: everything a probe would discover is stated in the
reference documents, and the checker's own report names each fault it finds.

A MAP WITH NO SOURCE TEXT is a genre, not a mistake. A debate map surveys a pattern of public
argument — "the arguments for and against X" — rather than reading one document, so there is
nothing to extract: skip `argdown_plan` and `extract_text`, write the map, and still run
`argdown_check`, which holds it to parsing and structure and does not ask a sourceless
map for fidelity. Claims carry no fidelity markers — there is no text to stand at a distance
from — and the front matter carries `author:` and `date:`, because a debate map stands on who
drew it. The analogue of accuracy here is fairness to the position: each side's best
publicly-circulating case, laid out to be examined.

A GENERATED REPORT IS THE OTHER CASE. Where the user first has an overview written -- "report
on the arguments about X", by you or another assistant -- that report is a manuscript:
gold-route Markdown, full fidelity, the whole ORDER OF WORK above. Declare
`text-provenance: generated` in the map's front matter (Ipsissima shows it beside the title),
and tell the user what the checks then establish: that the map is faithful to the report, not
that the report is true.

WHICH FILE TO ASK FOR. Markdown is gold, pandoc-readable formats (.docx, .odt, .html, .epub,
.tex) are silver, PDF is bronze — a PDF only records where ink sat, so paragraphs and headings
have to be inferred. If a user offers a PDF of a document they also have as .docx, say so and
ask for the .docx. `argdown_plan` detects this and reports it as advice.
"""

def _version():
    """The installed package's version, rather than a second copy of it written out here.

    IT WAS HARDCODED, which made it the sixth place in this repository stating the version and
    the only one nothing checked. A server that announces 0.1.0 while being 0.3.0 works perfectly
    and misleads the one person trying to reproduce a fault. The fallback matters for the case
    where the package is not installed at all -- running the file straight out of a checkout --
    where metadata does not exist and guessing a number would be worse than admitting it.
    """
    from importlib.metadata import PackageNotFoundError, version
    try:
        return version("ipsissima-mcp")
    except PackageNotFoundError:
        return "0+unknown"


VERSION = _version()

server = MCPServer(
    name="ipsissima",
    title="Ipsissima — argument reconstruction",
    version=VERSION,
    instructions=INSTRUCTIONS,
)


# ------------------------------------------------------------------ helpers ---- #

def _run_check(path, source_root=None, fmt="json", extra=()):
    """Run check_argdown as a subprocess.

    A SUBPROCESS RATHER THAN AN IMPORT, deliberately. check_argdown owns a module-level findings
    list and prints as it goes; calling it twice in one process would accumulate the first run's
    faults into the second's report. A process boundary is the cheapest correct isolation, and
    the script is already the supported entry point for the viewer build.
    """
    # NO `--cli`. Finding the Argdown parser is `check_argdown.find_cli`'s job and it now has a
    # better answer than this did: the copy bundled into this package, run with `node`. What was
    # here looked for `app/node_modules/.bin/argdown`, which tied the server to a source checkout
    # -- and npm writes no extensionless shim of that name on Windows, so it could never have
    # worked there at all.
    # NO `cwd`. This used to run in what it took to be the repository root, so that the checker
    # could find `app/node_modules/.bin/argdown` by looking there; the bundled parser made that
    # unnecessary, and keeping it would now be actively wrong -- a relative path from the client
    # would be resolved against a directory inside site-packages instead of against the one the
    # caller is actually sitting in.
    cmd = [sys.executable, str(HERE / "check_argdown.py"), str(path), "--format", fmt, *extra]
    if source_root:
        cmd += ["--source-root", str(source_root)]
    r = subprocess.run(cmd, capture_output=True, text=True)
    return r


# ------------------------------------------------------------------- tools ---- #

@server.tool(
    structured_output=True,
    title="Plan the job",
    description=(
        "ALWAYS CALL THIS FIRST. Reads what the user pointed at — files, folders, or both — and "
        "reports every source found, which conversion route it will take, how big it is, and "
        "what is ambiguous about the request. Writes nothing and converts nothing.\n\n"
        "If the result has `questions`, ask the user those questions before going further. They "
        "are the things that cannot be inferred from the files: whether several sources are one "
        "work or several, and which of two drafts is the current one. `advice` reports a source "
        "available in a better format than the one offered. Under the parallel method (in force by "
        "default) `mechanism` says that the text's mechanism is read with the argument, as far as "
        "the argument relies on it: tell the user in a sentence, and follow its `how`. Under the "
        "series method the mechanism is instead among the `offers` -- things to MENTION to the user, "
        "not to do -- and runs after the map, only if the user says yes.\n\n"
        "`layers` lists the structures the map will hold and the way into the map each feeds. Where a "
        "source cites tables of its own, `advice` says so: the comparisons are read with every "
        "argument, and a table the conversion loses is rebuilt from its page once the skeleton says a "
        "frame uses it."),
)
def argdown_plan(sources: list[str], intent: str = "reconstruct",
             out: str | None = None, recursive: bool = True) -> dict[str, Any]:
    """
    Args:
        sources: files and/or folders the user named.
        intent: "reconstruct" for a map, "extract" for the Markdown alone, "appraise" when the
            user asked for a critique (an appraisal) of the text, with or without a map.
        out: where output should go. Proposed if omitted.
        recursive: walk subfolders of any folder given.
    """
    from ipsissima_mcp import sources as srcmod
    from unpetrify import ingest

    plan = srcmod.describe(sources, recursive=recursive)

    if plan["count"] == 0:
        plan["next"] = "nothing to do — no readable source was found"
        return plan

    # A DEFAULT THAT IS SAID OUT LOUD. Writing beside the source is what people expect; writing
    # somewhere clever is what they later cannot find.
    #
    # SLUGGED, BECAUSE THE STEM IS SOMEBODY ELSE'S FILENAME. It used to be `first.stem` verbatim,
    # which is fine until the stem came from a reference manager: Zotero drops the colon out of a
    # title and leaves the two spaces around it, so "Rethinking Healthcare Improvement:
    # Philosophy…" arrives as a name with a double space in it. A folder-approval prompt refused
    # that path as undisplayable and the extraction landed somewhere the caller could not reach
    # -- a failure with no error in it, one directory above where anyone thought to look.
    # `ingest.slug` is what the extracted FILENAMES already go through, so this is the folder
    # agreeing with the files inside it rather than a new rule.
    first = Path(plan["sources"][0]["path"])
    plan["proposed_out"] = str(out or (first.parent if plan["count"] > 1 else
                                       first.parent / ingest.slug(first.stem)))
    plan["layout"] = ("<out>/source/*.md for the extracted text; the .argdown beside it, so the "
                      "reconstruction and the text it cites open together")

    # ---- what it will cost ------------------------------------------------ #
    # AN ESTIMATE, LABELLED AS ONE. Words to tokens is about 4/3 for academic prose; a
    # reconstruction reads the source once and writes a map a fraction of its size, and the
    # check-and-fix rounds are small since argdown_check returns faults rather than
    # reports. Better than nothing and worse than measurement, which is what the range says.
    src_tokens = int(plan["total_words"] * 4 / 3)
    plan["estimate"] = dict(
        source_tokens=src_tokens,
        reconstruction_tokens=f"{int(src_tokens * 1.4):,}–{int(src_tokens * 2.6):,} per map",
        maps="1 (or one per source — unanswered)" if plan["questions"] else None,
        caveat="an estimate from word counts, not a measurement of this text")

    if intent == "appraise":
        return _appraisal_plan(plan, sources, src_tokens)

    if intent == "extract":
        plan["questions"] = [q for q in plan["questions"] if q["id"] != "grouping"]
        # Extraction alone is a complete request: nothing is to be mapped, so nothing is offered.
        plan["offers"] = []
        plan.pop("mechanism", None)
        plan.pop("layers", None)

    plan["next"] = ("ask the user the questions above, then call extract_text with `grouping` set"
                    if plan["questions"] else "call extract_text")
    if plan.get("mechanism"):
        plan["next"] += ("; and tell the user, in a sentence, that the mechanism is read with the "
                         "argument (`mechanism`). Read argdown_method `mechanism` with the "
                         "reconstruction documents before writing any node, and record `depth` -- "
                         "unless the user wants the argument alone (`depth: none`)")
    elif any(o["id"] == "mechanism" for o in plan["offers"]):
        plan["next"] += ("; and tell the user of the mechanism pass in `offers` -- in a sentence, "
                         "without running it. If they want it, run it after the map checks ok "
                         "and verified")
    if plan.get("layers"):
        plan["next"] += ("; read argdown_method `tabulation` with the reconstruction documents too: "
                         "the text's comparisons are read with every argument (`frames: none` where "
                         "it compares nothing)")
    if any(a.get("kind") == "tables-cited" for a in plan.get("advice", [])):
        plan["next"] += ("; and rebuild from their pages the tables extract_text reports lost that a "
                         "frame uses, once the skeleton is written and before the claims (`advice`)")
    return plan


def _maps_near(sources):
    """Maps the user named, or that sit beside what they named.

    THE FOLDER ABOVE ONLY FROM A `source/` FOLDER, which is the layout extract_text writes: the map
    beside `source/`, the text inside it. Looking above every source found whatever map happened to
    sit in the parent -- in CI, another test's scratch map in /tmp, offered as this text's map
    (19 Nov 2026)."""
    from ipsissima_mcp import appraisal as ap
    seen, out = set(), []
    for s in sources:
        p = Path(s).expanduser()
        cands = [p] if p.suffix.lower() in (".argdown", ".ad") else []
        here = p if p.is_dir() else p.parent
        dirs = [here] + ([here.parent] if here.name.lower() == "source" else [])
        for d in dirs:
            if d.is_dir():
                cands += sorted(d.glob("*.argdown"))
        for c in cands:
            if c.exists() and str(c) not in seen:
                seen.add(str(c)); out.append(str(c))
    return out


def _appraisal_plan(plan, sources, src_tokens):
    """The appraisal routes and what each costs.

    THE COSTS ARE MEASURED, NOT GUESSED: the appraisal trial of 18 Nov 2026 (12 blind runs on three
    texts of 10-15k words) metered whole sessions at about 90k tokens appraising from the text alone
    (about 5.7 times the source's tokens) and about 112k from an existing map (about 7.1 times).
    Making the map costs what a reconstruction costs. The trial's finding is why the choice is
    OFFERED: the map arm was more exact (it never put its own words in quotation marks) and a
    little better argued, but found no strong objection the text-only arm missed.
    """
    from ipsissima_mcp import appraisal as ap
    maps = _maps_near(sources)
    lo, hi = int(src_tokens * 5), int(src_tokens * 6.5)
    mlo, mhi = int(src_tokens * 6.5), int(src_tokens * 8)
    rlo, rhi = int(src_tokens * 1.4), int(src_tokens * 2.6)
    routes = [
        dict(id="text", what="appraise from the text alone: a ranked report, quotations checked",
             tokens=f"{lo:,}–{hi:,}"),
        dict(id="pooled", what="two independent appraisals from the text, pooled into one report "
                               "(the trial found two runs together hold more objections than one)",
             tokens=f"{2 * lo:,}–{2 * hi:,}"),
        dict(id="map", what="make the checked map first, then a report from it with links into the "
                            "map: worth it when the user wants the map anyway",
             tokens=f"{rlo + mlo:,}–{rhi + mhi:,} (the map, then the appraisal)"),
    ]
    plan["appraisal"] = dict(
        maps=maps,
        report=[re.sub(r"\.argdown$", ".appraisal.md", m) for m in maps],
        routes=routes if not maps else [dict(id="from-map", what="appraise from the existing map "
                                             "into a report beside it, its claims linked",
                                             tokens=f"{mlo:,}–{mhi:,}")],
        finding=("A blind trial (18 Nov 2026) found that a map makes an appraisal more exact and a "
                 "little better argued, but does not find stronger objections. So a map is not worth "
                 "making for the appraisal alone, unless the user wants the map for itself."),
        caveat="costs are from whole metered sessions in that trial, scaled by this source's words",
        evidence=_evidence_option(maps))
    plan.pop("offers", None)
    plan.pop("mechanism", None)
    if maps:
        plan["next"] = (f"appraise the existing map: read argdown_method(\"appraisal\"), call argdown_audit "
                        f"on {Path(maps[0]).name}, write {Path(maps[0]).stem}.appraisal.md with the map's claims as ‹titles›, "
                        f"check it with argdown_check, then write the report and check that too")
    else:
        plan["questions"] = list(plan.get("questions") or []) + [dict(
            id="appraisal-route",
            question="There is no map of this text. Which would you like: an appraisal from the text "
                     "alone, two independent appraisals pooled, or a checked map first and an "
                     "appraisal from it?",
            options=[r["id"] for r in routes])]
        plan["next"] = ("put the appraisal-route question to the user, with each route's cost from "
                        "`appraisal.routes`; then read argdown_method(\"appraisal\") and follow the "
                        "route chosen (the map route runs the ORDER OF WORK first)")
    # OFFERED, NEVER RUN UNASKED (ruling 1 of 18 Dec 2026): it searches the web and costs several
    # times an ordinary appraisal, so the user hears of it, with its cost, and chooses.
    plan["next"] += ("; and tell the user, in a sentence with its cost, of the option in "
                     "`appraisal.evidence` (it searches the web): run its part 4 only if they choose it")
    return plan


def _evidence_option(maps):
    """The mechanism tested against outside evidence: part 4 of the appraisal method.

    THE COST IS ONE PILOT'S, IN SEARCHES AND READS, NOT TOKENS: the Bates pilot (18 Dec 2026) took
    four steps for about a dozen searches, six source reads and two PDF extractions, and its session
    was not metered. Said as a count of what will be done, with the caveat, rather than as a token
    figure nobody measured (B4: the cost model is measured, or it says it is not)."""
    has_mech = None
    if maps:
        try:
            head = Path(maps[0]).read_text(encoding="utf-8").split("\n===", 1)[0]
            has_mech = bool(re.search(r"(?m)^mechanism:", head))
        except OSError:
            has_mech = None
    what = ("test the mechanism against the evidence: for the three or four causal steps most rests "
            "on, read the text's own references, then independent studies, then evidence at scale, "
            "and write a section for each step in the report. It searches the web (titles and claims "
            "only, never the user's text); the user's Zotero library is read first, and for papers "
            "it lacks the user is given a reading list of DOIs to add to Zotero and save through "
            "their own access, rather than having them downloaded")
    if has_mech is False:
        what += ". This map records no mechanism, so the steps are the causal claims the text makes"
    return dict(
        id="evidence", what=what,
        cost="about 3 searches and 1–2 source reads per step, on top of the appraisal",
        caveat="from one pilot (Bates et al. 2012, four steps, 18 Dec 2026), not a metered measurement",
        method='argdown_method("appraisal"), part 4')


#: The conventions a reconstruction is checked against, compressed to ride in a tool result.
#:
#: WHY THIS EXISTS, AND WHY IT RIDES ON extract_text. The method lives in the
#: `reconstruct_argument` prompt and the reference resources, and MCP clients support prompts
#: and resources unevenly: tools are the one universal primitive. A session that could not
#: fetch the prompt used to discover these conventions by experiment -- writing a probe
#: .argdown of guessed field names and reading what argdown_check said about it, twice
#: leaving the probe beside the finished map. extract_text is step 2 of the order of work and
#: always runs immediately before the reconstruction, so its reply is the one place the
#: rulebook reaches every client. For a client that can read the prompt this is a moment's
#: redundancy; for the others it is the difference between knowing the conventions and
#: guessing them.
#:
#: THE KEY LIST IS THE REGISTRY'S. Written by hand it said "the only metadata keys anything reads"
#: and named ten, leaving out `echoes`, `about`, `causes`, `constitutes`, `question`, `mechanism` and
#: `inconsistent` -- and then told the model to use `about:` (review of 22 Oct 2026). `lineSource` is
#: the tooling's record of how `line` was arrived at, never a reconstruction's to write.
_PROFILE = json.loads((HERE / "profile.json").read_text(encoding="utf-8"))
_DIGEST_KEYS = ", ".join(k for k in _PROFILE["claim_data"] if k != "lineSource")
_DIGEST_PCS_KEYS = " and ".join(k for k in _PROFILE["pcs_data"] if k != "formalized")
CONVENTIONS_DIGEST = """\
The map the checker can verify uses these conventions. The `reconstruct_argument` prompt and
the server's resources carry the full method -- prefer them when your client can fetch them,
and when it cannot, the `argdown_method` tool serves the same documents as tool
results. This digest is the short form.

FRONT MATTER, fenced by === lines:
    ===
    title: Author YEAR -- short title
    reconstruction:
        generated: true      # a model wrote the map; the checker may then correct markers
        aim: fit             # fit | appropriation
        unit: meaning        # meaning | commitment
        mode: coherence      # coherence | truth | soundness | agreement | interest
        strength: ordinary   # minimal | ordinary | strong
    defaults:
        chapter: "source/<file>.md"   # declared once here, not repeated on every claim
    ===
RARELY, a paper argues thesis -> application -> closing corollary, and the computed apex
then crowns only the corollary. Add a front-matter `contentions:` list (`- Title` lines)
naming the paper's STATED theses -- additive to the computed apex, checked, and only ever
the author's own theses, never a persona's. Most maps need no declaration.

A CLAIM, and the only metadata keys anything reads:
    [Title in prose]: Claim text, quoting the source's exact words "in double quotation
    marks" wherever the words allow. #tag {fidelity: "compression", note: "..."}
The keys are: """ + _DIGEST_KEYS + """ --
plus """ + _DIGEST_PCS_KEYS + """ on premise-conclusion lines. `reviewed` records a PERSON's
pass over the map: never set it on a map you generated; the reviewer sets it, removing
`generated: true` at the same time. There is NO other quotation
field: quoted spans of 10+ characters inside the claim's own text, and in `source:`, are
verified character-by-character against the chapter file. HOUSE STYLE: quote in the
claim's own text -- the map draws fidelity as the border of the box, and only words in
the claim itself are ever shown, so a map whose spans all hide in `source:` shows the
reader none of the author's words. `source:` is for pinning a claim whose own text has
to be a summary. Whitespace is normalised, so a quotation may run across the converter's
line and paragraph breaks -- quote the sentence as prose. Never correct the source inside
quotation marks, even where it is wrong; where a span you need carries OCR damage, repair
the SOURCE first (page_images to read the page, repair_source to fix it, documented) and
then quote it clean -- quote damage only when the page image cannot settle it. Critical
editions glue superscript footnote letters to the word before them ("judgingh an
object", "his ownd taste") -- that is damage of the same kind: repair-then-quote.

FIDELITY says how far the CLAIM TEXT stands from the author's words (not the `source:`
field): quotation | paraphrase | compression (the default) | interpretation | imputation.
`quotation` means the ENTIRE claim text is the source's words: a claim that wraps a
verbatim span in framing of your own ("The proposer says ...") is `compression`, however
exact the span. A trailing full stop, a #tag and the {braces} are NOT framing: a claim
that is nothing but the span is a `quotation`, and punctuation, case and quote marks are
normalised before checking. Do not agonise over this marker in either direction -- it is
the one level with a fact of the matter, so the checker computes it and names every miss.
Every interpretation and imputation carries `warrant:` -- one line saying why the
departure is allowed (enthymeme, hyperbole, sloppy-phrasing, secret-sign, other-texts,
coherence, convention; any short reason is accepted). WHOSE view a claim is, is a TAG,
not a fidelity level: #reported (set out, not held), #conceded, #contested (an objection
the TEXT voices, never your own), #authority.
A claim you settled by choosing among live scholarly readings is a CRUX: tag it #crux
and let its note: name the reading followed and the road not taken. A rival reading
that is local may be #reported beside your own; one that would re-wire the argument or
move the apex is a sibling file -- one file, one reading, never two multiplexed.
A WHOLLY DRAMATISED text (satire, dialogue, a persona throughout) also declares itself
once, whole: `voice:` in the SOURCE file's front matter, one or two sentences of yours
on whose voice the mapped argument is in -- the app shows it where the reader orients.

RELATIONS: `<+` support, `<-` attack, `<_` undercut -- the child acts on the parent;
`+>`, `->`, `_>` reverse it. An objection that grants the premises and denies that they
license the conclusion is an undercut, and an undercut targets an argument, not a claim.
A numbered argument is `<Title>: text`, premises (1)..(n), an inference line `----`, then
the conclusion; with two or more steps every inference line declares `-- {uses: [..]} --`.
An <Argument> takes a fidelity marker like any other node.

COMPARISONS: the text's cases against a definition, options against criteria, studies against
questions and rival accounts are declared under front-matter `frames:`, and a claim stating a cell
carries `about: {case: I, justified: yes}`. Only the text's own frames and values; an empty cell
stays empty. Rival accounts are rival answers to a declared question: the frame names it,
`question: q2`, and its members are the explanations or predictions the text weighs against each
other in its body. Its finding is a row, not a member; a worry a finding answers is a claim and
its rebuttal, not a set; a possibility named in passing or in a conclusion is a claim; an
explanation of the text's result raised only to be answered by argument is an objection
(`#contested`). One rivalry, one frame. A label, or a question's text, in the text's own words carries quotation marks inside
the value (`label: "\"(i) P is true\""`) and is verified; without them it is yours. `frames: none` where the text compares nothing. argdown_method `tabulation` has it.

QUESTIONS the text works on go under front-matter `questions:`, id to {text, pinpoint}. A claim
that moves on one says how: `question: {id: q1, move: answers}` -- answers, reframes, splits or
dissolves, with `into: [q2]` naming what takes a reframed or split question's place -- on the
question the claim itself settles, read against that question's own words. A SET THE
TEXT SAYS CANNOT ALL HOLD (a trilemma, a trade-off it names): give each member the same
`inconsistent:` name. The conventions have both.

Then run argdown_check, fix exactly what it names, and stop only when `ok` AND
`verified` are BOTH true. Hand over a clean folder -- the .argdown and source/, with no
probe or scratch files left beside them.
"""


@server.tool(
    structured_output=True,
    title="Extract the text",
    description=(
        "Convert sources to the structured Markdown a reconstruction can cite, and write them "
        "to `<out>/source/`. PDFs keep their page numbers as `<!-- p.N begins here -->` "
        "comments, which is what lets Ipsissima's Manuscript view show page numbers.\n\n"
        "Call `argdown_plan` first. With more than one source this REFUSES to run until `grouping` "
        "is given, because 'one map from these chapters' and 'a map of each of these articles' "
        "are different jobs and choosing wrongly wastes a whole reconstruction.\n\n"
        "THE TEXT IS WRITTEN TO DISK, NOT RETURNED. The reply reports what was written and "
        "carries only a short `head` of each file, so a book does not arrive in the "
        "conversation twice. You must open the files at `written` to reconstruct from them — "
        "and if those paths do not resolve for you, this server is on a different machine and "
        "you should say so rather than working from the `head`."),
)
def extract_text(sources: list[str], out: str, grouping: str | None = None,
                 title: str | None = None, allow_ocr: bool = True,
                 dry_run: bool = False, collate: bool | None = None,
                 witness: str | None = None) -> dict[str, Any]:
    """
    Args:
        sources: the files to convert (resolved paths from argdown_plan).
        out: the folder to write into; `source/` is created inside it.
        grouping: "one-map" or "map-each". Required when there is more than one source.
        title: title for the project file, when one is written.
        allow_ocr: allow OCR when a PDF's text layer looks damaged.
        dry_run: report what would happen and write nothing.
        collate: read a scan's page images again and vote the reading against its text layer. Left unset (or true), this happens for every scan where tesseract is installed -- an old OCR layer is often wrong without looking garbled; false never.
        witness: another OCR text of the same work -- a .txt, or a saved HTML page such as archive.org's "Full text of" -- to vote with. One PDF source only.
    """
    from ipsissima_mcp import sources as srcmod

    files, unreadable, skipped = srcmod.resolve(sources)
    if not files:
        return dict(ok=False, error="no readable source in what was given",
                    unreadable=unreadable, skipped=skipped)

    # THE REFUSAL, and it is the point of the tool rather than an obstacle in it. See the module
    # docstring: this is where "ask before spending" stops being advice.
    if len(files) > 1 and grouping not in ("one-map", "map-each"):
        return dict(ok=False, needs_answer="grouping",
                    question=f"{len(files)} sources were given. One map covering all of them "
                             f"(\"one-map\"), or one map each (\"map-each\")?",
                    options=["one-map", "map-each"], sources=[os.path.basename(f) for f in files],
                    why="chapters of one work belong in one map; separate articles belong in "
                        "separate maps, and nothing in the files settles which this is")

    if witness:
        pdfs = [f for f in files if Path(f).suffix.lower() == ".pdf"]
        if len(pdfs) != 1:
            return dict(ok=False, error=f"a witness belongs to one scan; {len(pdfs)} PDF(s) were "
                                        f"given. Extract that one PDF on its own with the witness.")
        if not Path(witness).expanduser().exists():
            return dict(ok=False, error=f"no such witness file: {witness}")

    results, failures = [], []
    for p in files:
        try:
            results.append(_unpetrify.convert_one(p, allow_ocr=allow_ocr, collate=collate,
                                                  witness=witness))
        except SystemExit as e:                    # ingest refuses tracked changes this way
            failures.append(dict(path=p, refused=str(e)))

    written = []
    if not dry_run and results:
        for r in results:
            written += _unpetrify.write_one(r, Path(out) / "source")
        if len(results) > 1 and grouping == "one-map":
            proj = Path(out) / "argdown-project.yml"
            if not proj.exists():
                proj.write_text(
                    f'title: "{title or Path(out).resolve().name}"\n\n'
                    "# Reading order, in the order the files were given. Paths are relative to\n"
                    "# this file. Edit freely; a re-run will not overwrite it.\n"
                    "chapters:\n"
                    + "".join(f"  - source/{r['name']}\n" for r in results), encoding="utf-8")
                written.append(str(proj))

    # A HEAD OF THE TEXT, NOT THE TEXT (`reply_of` says why), and a bridged assistant that
    # cannot open `written` is told so in `next` rather than left to work from the head.
    settle_first = _unpetrify.settle_first(results)
    return dict(
        ok=True, dry_run=dry_run, grouping=grouping, out=str(out), written=written,
        sources=[_unpetrify.reply_of(r) for r in results],
        failures=failures, unreadable=unreadable, skipped=skipped,
        conventions=CONVENTIONS_DIGEST,
        next=("nothing written (dry run)" if dry_run else settle_first +
              "the text is on disk at `written`; `head` is its first few lines and nothing more. "
              "OPEN THOSE FILES and reconstruct from them. If the paths do not resolve for you, "
              "this server is running on a different machine from you: say so and ask for the "
              "folder to be shared. Do NOT reconstruct from `head`, and do NOT fall back to "
              "reading the original document yourself -- a map built that way cites no text and "
              "argdown_check cannot verify one word of it. Then reconstruct with the "
              "`reconstruct_argument` prompt and call argdown_check until it reports ok. "
              "If your client cannot fetch that prompt, call `argdown_method` -- it "
              "serves the same instructions as a tool result. `conventions` above is the "
              "compressed rulebook; follow it rather than guessing, and prefer the full method "
              "when a document-sized read is affordable"))


#: The method, model-fetchable. MCP's prompts are user-invoked and its resources are
#: application-attached, and clients support both unevenly -- Cowork's remote-devices bridge,
#: measured 6 Sep 2026, forwards tools alone, and even a client that surfaces prompts gives the
#: MODEL no way to pull one mid-task. Tools are the one primitive every client hands the model,
#: so the documents are served through one. This is a delivery route, not a workaround.
METHOD_DOCS = {
    "extraction-prompt": ("extraction-prompt.md",
                          "the full reconstruction instructions -- read this one first"),
    "syntax": ("argdown-cheatsheet.md",
               "the whole Argdown language, checked against the parser"),
    "method": ("reconstruction-cheatsheet.md",
               "how to reconstruct: the conclusion first, the Assertibility Question, "
               "linked vs convergent, undercuts, Stern on charity"),
    "conventions": ("ipsissima-conventions.md",
                    "what Ipsissima records on a claim: provenance, fidelity, warrants, "
                    "tags, front matter"),
    # THE APPRAISAL (profile 1.27): served only when the user asks for one, never with "all".
    "appraisal": ("appraisal-pass.md",
                  "appraising a text ON REQUEST: the routes and their costs, where to look "
                  "(argdown_audit), and the report: its form, its links into the map, and its "
                  "report and its quotation check"),
    # THE MECHANISM. `mechanism` is the METHOD IN FORCE (1.15): parallel-pass.md by default,
    # mechanism-pass.md when IPSISSIMA_MECHANISM_METHOD=series -- resolved when served, see
    # argdown_method. Under parallel it is part of every reconstruction (1.17), and the replies to the
    # other documents say so; under series it is served only when the user asks for the mechanism.
    # Both methods are always reachable by their own names.
    "mechanism": ("parallel-pass.md",
                  "the mechanism, by the method in force: under `parallel` (the default) the argument "
                  "and the causal chain reconstructed together, for every text, as far as the "
                  "argument relies on it; under `series` the chain marked on a FINISHED map -- only "
                  "when the user has asked for the mechanism"),
    "mechanism-parallel": ("parallel-pass.md",
                           "the parallel method: argument and mechanism read together, the mechanism "
                           "entering the argument through bridges -- part of every reconstruction"),
    "mechanism-series": ("mechanism-pass.md",
                         "the series method: the chain marked on a finished map, only when the user "
                         "has asked for it, and only when IPSISSIMA_MECHANISM_METHOD=series"),
    # THE NOTATION BOTH METHODS MARK THE CHAIN IN, split out of the series document (phase 2 of the
    # extraction-materials review, 22 Oct 2026): it used to be served whole with a note naming the
    # five passages that did not apply under the method in force.
    "mechanism-notation": ("mechanism-notation.md",
                           "the notation for the mechanism: the cast (actors, states, levels, chains), "
                           "the steps a claim marks with `causes:`, and what the census reports -- "
                           "read with `mechanism` under either method"),
    # HOW TO READ A MECHANISM, as the argument sheet says how to read an argument (28 Sep 2026):
    # served with the method in force -- every reconstruction under parallel, on request under series.
    "mechanism-method": ("mechanism-cheatsheet.md",
                         "how to read the chain a text asserts before marking it: strength, "
                         "necessity, moderators, time and size, rival accounts -- read with "
                         "`mechanism`, under either method"),
    # THE TEXT'S COMPARISONS (a trial from 20 Oct 2026; part of every reconstruction since 22 Oct,
    # profile 1.21): declared as frames a reader can work, read with the argument as the mechanism is.
    "tabulation": ("tabulation-pass.md",
                   "the text's own comparisons (cases against dimensions, options against criteria, "
                   "rival accounts) declared as `frames:` and placed with `about:` -- read with every "
                   "reconstruction; `frames: none` where the text compares nothing"),
    # WHAT ONLY SOME TEXTS NEED (phase 2 of the extraction-materials review, 22 Oct 2026): sections
    # every reconstruction used to read, moved out so a text that needs none of them reads none. Each
    # is named, with the text that calls for it, where it used to stand.
    "judgments": ("appendix-judgments.md",
                  "a court judgment: the disposal, the ratio and obiter; #authority, and what to do where "
                  "one arrow does several jobs"),
    "drafts": ("appendix-drafts.md",
               "a working draft (`draft: true`): the four things that change, and the one that does not"),
    "dramatised": ("appendix-dramatised.md",
                   "a wholly dramatised text (satire, dialogue, persona): #reported throughout, the "
                   "author's imputed contentions, and `voice:`"),
    "formal": ("appendix-formal.md",
               "naming a rule of inference, writing `formalization:` (NLTK syntax), and strict mode"),
    "coleman": ("appendix-coleman.md",
                "the Coleman boat (macro-micro-macro), drawn in the mechanism notation"),
    # THE MECHANISM NOTATION'S RARER MARKS (profile 1.25, ruled 22 Oct 2026): keys used in few
    # ordinary maps, each plain in the texts that need it, read only by those.
    "rarer-marks": ("appendix-rarer-marks.md",
                    "the mechanism notation's rarer marks: nested levels, a state's role in one chain, "
                    "what is not actual, measures, and a step's period, blocker, regime, threshold, "
                    "reflexivity and Gross's decomposition"),
}
_ON_REQUEST = {"mechanism", "mechanism-method", "mechanism-parallel", "mechanism-series", "mechanism-notation"}
#: Served when a text calls for one, never named in the replies to the core documents.
_CONDITIONAL = {"judgments", "drafts", "dramatised", "formal", "coleman", "rarer-marks"}


#: EVERYTHING EVERY RECONSTRUCTION READS, IN AS FEW CALLS AS A CLIENT'S RESULT LIMIT ALLOWS (phase 2 of
#: the extraction-materials review, 22 Oct 2026). Reading the documents one by one took 17 calls in the
#: tabulation trial of 21 Oct. Parts are cut at document boundaries and kept under _PART_CHARS: a
#: client's tool-result limit is about 25,000 tokens, and a reply past it reaches the model as nothing.
_PART_CHARS = 80_000


def _always_read():
    from ipsissima_mcp import mechanism
    docs = ["extraction-prompt", "syntax", "method", "conventions", "tabulation"]
    if mechanism.mechanism_method() == "parallel":
        docs += ["mechanism", "mechanism-method", "mechanism-notation"]
    return docs


def _parts():
    parts, cur, size = [], [], 0
    for d in _always_read():
        n = len(_doc(_file_of(d)))
        if cur and size + n > _PART_CHARS:
            parts.append(cur); cur, size = [], 0
        cur.append(d); size += n
    if cur:
        parts.append(cur)
    return parts


def _file_of(document):
    fname = METHOD_DOCS[document][0]
    if document == "mechanism":
        from ipsissima_mcp import mechanism
        fname = "parallel-pass.md" if mechanism.mechanism_method() == "parallel" else "mechanism-pass.md"
    return fname


@server.tool(
    structured_output=True,
    title="The reconstruction method",
    description=(
        "Serve the reconstruction method as a tool result, for clients that cannot reach this "
        "server's prompts and resources -- many expose tools alone, and none lets the model "
        "pull a prompt mid-task. The `reconstruct_argument` prompt and the ipsissima:// "
        "resources carry the same documents; use those when your client surfaces them. "
        "Otherwise call this BEFORE writing any .argdown. \"all\" serves every document a "
        "reconstruction reads, in two or three parts (`part`: 1, 2, ...): the fewest calls. Or ask "
        "for one by name, starting with \"extraction-prompt\", "
        "which names the other three and the order to read them: \"syntax\" (the Argdown "
        "language -- do not write Argdown from memory), \"method\" (how to reconstruct), "
        "\"conventions\" (what goes on a claim). The `conventions` digest in extract_text's "
        "reply is the compressed form of these documents; this tool serves what it "
        "compresses. A fifth, \"mechanism\", reconstructs the causal chain a text asserts, by the "
        "method in force. Under the parallel method (the default) it is part of EVERY "
        "reconstruction: the mechanism is read with the argument and mapped as far as the argument "
        "relies on it. Under the series method serve it only when the user has asked for the "
        "mechanism of a text. With it, \"mechanism-method\" says how to read a "
        "text's causal claims, and \"mechanism-notation\" gives the notation for steps. "
        "\"tabulation\" reads the comparisons a text makes, as tables a reader can work: part of "
        "EVERY reconstruction, read with the others before writing any node."),
)
def argdown_method(document: str = "extraction-prompt", part: int = 1) -> dict[str, Any]:
    """
    Args:
        document: "all" -- every document a reconstruction reads, in parts (start with this);
            or one document by name: "extraction-prompt", "syntax", "method" or "conventions";
            or "mechanism" (the method in force: under `parallel`, the default, part of every
            reconstruction; under `series`, only when asked), "mechanism-method" (how to read
            causal claims),
            "mechanism-parallel" or "mechanism-series" (either method by name), "mechanism-notation"
            (the notation both use); or "tabulation"
            (the text's comparisons as frames, read with every reconstruction); or an appendix the
            extraction prompt names for a kind of text ("judgments", "drafts", "dramatised",
            "formal", "coleman"), or the mechanism notation's "rarer-marks".
        part: with "all", which part to serve (1, 2, ...); the reply says how many there are.
    """
    if document == "all":
        parts = _parts()
        if not 1 <= part <= len(parts):
            return dict(ok=False, error=f"part {part}: there are {len(parts)} parts", parts=len(parts))
        names = parts[part - 1]
        text = "\n\n---\n\n".join(f"<!-- argdown_method document: {d} -->\n\n" + _doc(_file_of(d)) for d in names)
        nxt = (f"call argdown_method again with document \"all\" and part {part + 1}"
               if part < len(parts) else
               "that is every document a reconstruction reads. Read the appendix the extraction prompt "
               "names for your text, if it names one (judgments, drafts, dramatised, formal, coleman); "
               "then read the source and follow the extraction prompt's order of work")
        return dict(ok=True, document="all", part=part, parts=len(parts), documents=names, text=text, next=nxt)
    if document not in METHOD_DOCS:
        return dict(ok=False, error=f"no document called {document!r}",
                    documents={k: v[1] for k, v in METHOD_DOCS.items()})
    fname, _ = METHOD_DOCS[document]
    if document == "tabulation":
        return dict(ok=True, document=document, text=_doc(fname),
                    next=("read it with the reconstruction documents, before writing any node; declare "
                          "`frames:` with the skeleton (or `frames: none` where the text compares nothing), "
                          "then rebuild in the source the lost tables a frame uses, place claims "
                          "with `about:` as you write them, and run argdown_check with source_root "
                          "until ok and verified, reading the FRAMES section of the census"))
    if document in _ON_REQUEST:
        from ipsissima_mcp import mechanism
        method = mechanism.mechanism_method()
        if document == "mechanism":
            fname = "parallel-pass.md" if method == "parallel" else "mechanism-pass.md"
        parallel = fname == "parallel-pass.md"
        if parallel:
            nxt = ("read \"mechanism-method\" (how to read causal claims) and \"mechanism-notation\" "
                   "(the notation for states and steps) too, and the four reconstruction "
                   "documents; then reconstruct the argument and the mechanism together, write "
                   "`method: parallel` in the reading policy, and run argdown_check with source_root "
                   "until ok and verified, reading the CHAIN section of the census")
        elif document == "mechanism-notation":
            nxt = ("read it with \"mechanism\" (how the chain enters the argument) and \"mechanism-method\" "
                   "(how to read causal claims); run argdown_check with source_root until ok and "
                   "verified, and read the CHAIN section of the census")
        elif document == "mechanism-method":
            nxt = ("then \"mechanism\" says what to mark and in what notation; run argdown_check "
                   "with source_root until ok and verified, and read the CHAIN section of the census")
        else:
            nxt = ("read \"mechanism-method\" and \"mechanism-notation\" too; the map "
                   "must already check ok and verified; mark the chain, then run argdown_check with "
                   "source_root until ok and verified, and read the CHAIN section of the census")
        return dict(ok=True, document=document, method_in_force=method, text=_doc(fname), next=nxt)
    if document in _CONDITIONAL:
        return dict(ok=True, document=document, text=_doc(fname),
                    next="read it with the reconstruction documents; it changes only what it says it changes")
    others = ", ".join(f'"{k}"' for k in METHOD_DOCS if k != document and k not in _ON_REQUEST | _CONDITIONAL)
    from ipsissima_mcp import mechanism
    with_mech = ("; under the parallel method, in force, read \"mechanism\" too: the mechanism is "
                 "read with every argument" if mechanism.mechanism_method() == "parallel" else "")
    with_mech += "; and \"tabulation\": the text's comparisons are read with every argument"
    return dict(ok=True, document=document, text=_doc(fname),
                next=(f"read it before writing any node; {others} are served here too, and "
                      "the extraction prompt says which to read and in what order" + with_mech))


# THE PDF TOOLS ARE UNPETRIFY'S, registered here under Ipsissima's own descriptions. The
# functions live in `unpetrify.tools` so that its standalone server and this one cannot drift; what
# differs is only what each tells a client, and these descriptions speak of maps.
server.tool(
    structured_output=True,
    title="Assess a PDF",
    description=(
        "How hard will this PDF be to convert, and by which route? Reports whether the text "
        "layer is usable, how damaged it looks, whether OCR will be needed, and — where the PDF "
        "has a DOI — whether a machine-readable version of the same article exists that should "
        "be used instead.\n\n"
        "Returns `difficulty`: `easy` (convert it, nothing else needed), `ocr` (the text layer "
        "is damaged; conversion will try OCR and report what it chose), or `hard` (neither "
        "route produces usable text — call `page_images` and read the pages yourself)."),
)(_unpetrify.assess_pdf)

server.tool(
    structured_output=False,
    title="Page images",
    description=(
        "Render pages of a PDF as PNG files so they can be read directly. For the `hard` case "
        "only — a scan whose text layer and OCR both fail.\n\n"
        "CROPS, NOT WHOLE PAGES, wherever you can manage it: proofreading five whole pages to "
        "check three damaged lines was measured at about ten thousand tokens and found nothing "
        "the converter had not already flagged. Give `pages` as narrowly as you can, and crop "
        "with `clip` -- [x0, y0, x1, y1] as FRACTIONS of the page, so [0, 0, 1, 0.15] is the "
        "top 15%.\n\n"
        "A crop small enough (under ~200 KB) comes back INSIDE this result as an image, so you "
        "can read it directly even when this server runs on another machine; larger renders "
        "are written to disk and returned as paths only, and the JSON says which happened."),
)(_unpetrify.page_images)

server.tool(
    structured_output=True,
    title="Repair extracted text",
    description=(
        "Replace damaged passages in an extracted Markdown file with text read off the page "
        "images. Each repair is `find` → `replace`; `find` must match exactly once, so a repair "
        "that would land in the wrong place fails instead of being applied.\n\n"
        "Line counts are preserved where the replacement has the same number of lines, because "
        "a claim's position in the manuscript is measured in lines."),
)(_unpetrify.repair_source)

server.tool(
    structured_output=False,
    title="Collation disputes",
    description=(
        "The places where the independent readings of a scan disagreed and no vote could settle "
        "it -- left by extract_text's collated route, which reads a damaged scan's page images "
        "again and votes that reading against the PDF's own text layer (and any witness "
        "given). Each dispute comes with every witness's reading (C: the fresh OCR; B: the "
        "PDF's text layer; A: the witness), the one that now stands in the text, and its "
        "neighbours; the printed lines they sit on come back as images, many to an image, the "
        "disputed words boxed in red and numbered.\n\n"
        "READ EACH LINE IN THE IMAGE and decide what the page prints, then call "
        "settle_disputes with the decisions. Work in batches (`count` of 8 to 12 keeps each "
        "image small enough to come back inline). A dispute already settled is not shown again."),
)(_unpetrify.collation_disputes)

server.tool(
    structured_output=True,
    title="Settle collation disputes",
    description=(
        "Apply what the page images say to the disputes collation_disputes showed. Each "
        "decision names a dispute by number and gives either a witness (\"A\", \"B\", \"C\") "
        "or the text the page prints. The extracted Markdown is edited where that dispute's "
        "reading stands -- found between its neighbours, so a decision never lands in the "
        "wrong place; one that cannot be found exactly once is refused with what to give "
        "repair_source instead. Decisions are also kept with the scan's collation, so a later "
        "extract_text of the same PDF applies them before anything else."),
)(_unpetrify.settle_disputes)

server.tool(
    structured_output=True,
    title="Add the PDF's page numbers",
    description=(
        "Put a PDF's page numbers onto text extracted from a better source. THE COMBINATION "
        "WORTH ASKING FOR when an article exists twice — the publisher's HTML snapshot has the "
        "structure (headings are headings because the document says so), and the PDF has the "
        "page numbers, which are what a reader cites.\n\n"
        "Inserts `<!-- p.N begins here -->` markers, which is what makes Ipsissima's Manuscript "
        "view show page numbers. The number is READ off each sheet, not counted from one: a "
        "paper starting at p. 511 by its own front matter can print 514 on its first sheet, and "
        "counting then puts every quotation three pages out.\n\n"
        "A page whose opening words cannot be found in the text gets no marker and is named in "
        "the report. That is deliberate — a marker placed by hope would pin a quotation to a "
        "page it is not on."),
)(_unpetrify.add_page_numbers)


@server.tool(
    structured_output=True,
    title="Check a reconstruction",
    description=(
        "Validate an .argdown file and check it against the text it cites. Returns FAULTS ONLY, "
        "each with where it is and — where one can be worked out — the fix itself. While any "
        "`!` fault remains, that is all it returns, with the census's EXPOSITION block as "
        "`exposition`: fix the faults first. Once none remains, the result "
        "also carries `census`: the shape of the map in prose, block by block (APEX, "
        "QUOTATIONS, EXPOSITION, CHAIN, QUESTIONS, FRAMES and the rest), which the method "
        "refers to by those names. `checked_file` names the file this run actually read (md5, bytes, "
        "mtime): on a client that syncs files to another machine, compare it with what you "
        "wrote before believing findings about an edit — a synced copy can lag one edit "
        "behind.\n\n"
        "Call this after writing a map and after every round of edits, until `ok` is true. "
        "APPLY THE FIXES; do not rewrite the map. A quotation reported as found verbatim in "
        "another chapter is a stale `chapter:` path, not a misquotation, and needs a one-line "
        "edit.\n\n"
        "TWO BOOLEANS COME BACK, AND THEY MEAN DIFFERENT THINGS. `ok` says no fault was found "
        "among what this run looked at. `verified` says whether the quotations were among them "
        "— true only when `source_root` was given. **`ok: true, verified: false` is not a "
        "finished reconstruction**: it is a map no line of which has been compared with any "
        "text, which is the one thing Ipsissima exists to check.\n\n"
        "Without `source_root` this checks what is true of the .argdown alone: that it parses, "
        "that nothing is wired to nothing, that departures from the text carry a warrant, and "
        "that every file a claim cites actually exists. With it, every quotation is verified "
        "against the source word for word."),
)
def argdown_check(path: str, source_root: str | None = None,
                         full_report: bool = False, with_census: bool = False,
                         with_shape: bool = False) -> dict[str, Any]:
    """
    Args:
        path: the .argdown file.
        source_root: the folder holding `source/`. Enables the quotation checks.
        full_report: add the SELECTION MODES node-count table, which costs six more process
            spawns. Everything else the prose report has — apex, tags, provenance, quotations,
            contribution, fidelity, interpretive load — is in `census` on EVERY call, so you
            almost never want this.
        with_census: return `census` even while a `!` fault remains.
        with_shape: add `shape`, the census as data, for a program reading the reply.

    ONE CALL, BOTH HALVES. This used to run the checker a second time in text mode to get the
    census, and callers duly called it twice: once for the faults, once for the shape. Measured
    across five reconstructions that was six to ten wasted round trips a run, the single largest
    piece of avoidable cost in the pipeline. The census now rides in the json, so there is nothing
    a second call can tell you about a file you have not changed.

    BUT NOT WHILE THERE ARE FAULTS TO FIX (the S6 trial, 28 Oct 2026). Over MCP the whole reply
    enters the model's context, and on Bates that was 35-40 KB, about 14.5k tokens a check. A
    round with a fault left is followed by another check, so its census is read again a round
    later; until then only the findings and the EXPOSITION block (which the first round's fixes
    use) are worth sending. Measured: 1.2-1.7k tokens a faulty round instead of 14.5k, and neither
    trial arm wanted what was withheld.

    AND THE CENSUS IN ONE FORM, PROSE (James, 28 Oct 2026). `--format json` carries the census
    twice: as prose and as `shape`, data built from the same objects. The reader of this reply is
    a model, which reads the prose as easily; the prose is the shorter (16 KB against 22 KB on
    Bates), the method names its blocks, and it alone holds the sentences the exposition step acts
    on. `shape` is for programs -- the app's tests, the trials' scripts -- which run the
    command line, whose output is unchanged. So it is left out here unless asked for.
    """
    p = Path(path).expanduser()
    if not p.exists():
        return dict(ok=False, error=f"no such file: {p}")
    # WHICH FILE THIS RUN ACTUALLY SAW. On a remote-bridge client the file the model just wrote
    # and the file on this machine can silently differ: measured on the Kant run, two commits in
    # a row delivered a snapshot one edit behind, and two checker results were read as anomalies
    # in edits they had never seen -- it took a forensic pass of checksums and rebuilds to
    # untangle which run saw what. The checksum turns that afternoon into one comparison: hash
    # what you wrote, and if `checked_file.md5` disagrees, the file did not arrive.
    import hashlib
    from datetime import datetime
    raw = p.read_bytes()
    checked = dict(md5=hashlib.md5(raw).hexdigest(), bytes=len(raw),
                   mtime=datetime.fromtimestamp(p.stat().st_mtime).isoformat(timespec="seconds"))
    extra = ["--no-fix"] + (["--selection-modes"] if full_report else [])
    r = _run_check(p, source_root, fmt="json", extra=extra)
    try:
        out = json.loads(r.stdout)
    except json.JSONDecodeError:
        return dict(ok=False, error="the checker did not return JSON",
                    stdout=r.stdout[:1500], stderr=r.stderr[:800])
    out["checked_file"] = checked
    # "NOTHING TO FIX" WAS SAID ABOUT FILES NOTHING HAD OPENED. `ok` reports that no fault was
    # found among the things the run looked at; `verified` reports whether the quotations were
    # among them, which is true only when a source_root was given. Both come back, and `next`
    # now distinguishes a map that passed from one that was never examined -- because the second
    # read exactly like the first, and a caller acting on it reports a finished reconstruction.
    if not out.get("verified"):
        out["note"] = ("no source_root given, so quotations were NOT verified against any text. "
                       "Pass the folder holding `source/` to check them.")
    # AND THE LOOP HAS TO BE TOLD ABOUT THE STAMPS. `formalized:` is not a fault when it is
    # missing -- every map written before it existed lacks one -- so it never appears among the
    # findings and `ok` stays true. But a run that stops at "nothing to fix" having stamped
    # nothing leaves every formula free to drift the moment somebody edits its claim, which is
    # the failure this whole feature exists to prevent. So the terminator says so.
    #
    # IT SAYS IT TO A PERSON, not to the model. A stamp records that somebody has read the
    # formalization against the claim and found it fair, and nothing here can do that reading --
    # so the instruction is to ASK, not to run the command.
    st = out.get("stamps") or {}
    stamp_note = ""
    if st.get("stale"):
        stamp_note = (f"  {st['stale']} formalization(s) were written against words the claim no "
                      "longer uses: re-read those, then have the user run "
                      "`check_argdown.py <file> --stamp`.")
    elif st.get("unstamped"):
        stamp_note = (f"  {st['unstamped']} formalization(s) carry no `formalized:` stamp, so "
                      "nothing will notice if a claim is later edited and its formula is not. "
                      "Once the user has satisfied themselves the formulas say what the claims "
                      "say, they can run `check_argdown.py <file> --stamp`. Do not write the "
                      "stamps yourself: the value is a hash, and inventing one would vouch for "
                      "an agreement nobody made.")

    # THE EXPOSITION STEP IS NAMED ONCE THE FAULTS ARE GONE (method, step 4): the places the
    # text announces what it argues, which the census lists. Things to look at, never faults --
    # so said here, where a loop that stops at "nothing to fix" will read it.
    ex = (out.get("shape") or {}).get("exposition") or {}
    expo_note = (f"  The census's EXPOSITION block lists {ex['step']} place(s) where the text "
                 "announces what it argues; take the exposition step once (method, step 4) "
                 "before you stop." if ex.get("step") else "")
    faulted = any(f.get("severity") == "!" for f in out.get("findings") or [])
    trim = faulted and not with_census
    out["next"] = ("apply the fixes above" + (" -- and, in the same edit, take the exposition "
                                              "step on the EXPOSITION block (`exposition`; "
                                              "method, step 4)" if ex.get("step") else "") +
                   " and call this again" if not out.get("ok") else
                   "nothing to fix" + expo_note + stamp_note if out.get("verified") else
                   "no faults among what was checked — but NOT verified against the source: no "
                   "quotation in this map has been compared with any text. Call this again with "
                   "`source_root` set to the folder holding `source/` before treating the "
                   "reconstruction as finished" + stamp_note)
    if trim:
        exposition = _census_block(out.get("census") or "", "EXPOSITION")
        out = {k: out[k] for k in ("file", "profile", "ok", "verified", "findings", "checked_file",
                                   "note", "next") if k in out}
        out["exposition"] = exposition
        out["withheld"] = ("`census` comes back once no `!` fault remains "
                           "(`with_census: true` to have it now)")
    elif not with_shape:
        out.pop("shape", None)
    return out


_AUDIT_HEAD = {"argument": "THE ARGUMENT", "mechanism": "THE MECHANISM", "comparison": "THE COMPARISONS",
               "note": "NOTE"}


@server.tool(
    structured_output=True,
    title="Where to look",
    description=(
        "What a checked map records no reply, reason or evidence for, or leaves open, computed from "
        "the map: concessions and objections with no reply; premises the reconstruction had to "
        "supply; sets the text marks as not all holding; causal steps that are only asserted, or put "
        "as possibilities; an outcome the chain never reaches; a causal move's critical questions the "
        "map records nothing on; declared rival accounts no reason bears on differently; and "
        "comparison tables' empty cells and pairs judged apart though alike. Within each group the "
        "items come in order of how much of the argument rests on what they point at; a group of more "
        "than three opens with a `summary` line and marks all but its three heaviest `more`. How much "
        "rests on a claim only ORDERS the list: a load-bearing claim is a linchpin, not a weakness, and "
        "Study's 'which would cost the most?' already answers it. The same list the app's Where to look "
        "panel shows (one implementation, run through the bundled parser).\n\n"
        "Each item is a FACT ABOUT THE MAP, not a verdict on the text: \"the map records no reply\", "
        "never \"the author fails\". The appraisal layer is left out: these are about the author's "
        "argument.\n\n"
        "USE IT as the first step of an appraisal (argdown_method(\"appraisal\")): the appraiser "
        "decides which of these are weaknesses, and why. Also useful alone, for \"where is this "
        "argument weakest?\". Given an appraisal report (`*.appraisal.md`), it audits the map "
        "beside it."),
)
def argdown_audit(path: str) -> dict[str, Any]:
    """
    Args:
        path: the .argdown map (or its `.appraisal.md` report, which audits the map beside it).
    """
    sys.path.insert(0, str(HERE))
    import check_argdown as ck
    from ipsissima_mcp import appraisal as ap
    p = Path(path).expanduser()
    if str(p).lower().endswith(".appraisal.md"):
        p = Path(ap.map_path_for_report(str(p)))
    if not p.exists():
        return {"ok": False, "error": f"no such map: {p}"}
    node = ck.find_node()
    if not node or not os.path.exists(ck.BUNDLED_CLI):
        return {"ok": False, "error": "the audit needs Node.js on the PATH (the same as the checker)"}
    r = subprocess.run([node, ck.BUNDLED_CLI, "audit", str(p)], capture_output=True, text=True,
                       timeout=120)
    if r.returncode != 0:
        return {"ok": False, "error": (r.stderr or r.stdout).strip()[:2000]}
    items = json.loads(r.stdout).get("items", [])
    lines = []
    for kind in ("argument", "mechanism", "comparison", "note"):
        mine = [x for x in items if x.get("kind") == kind]
        if mine:
            lines.append(_AUDIT_HEAD[kind])
            lines += [("  " if x.get("check") == "summary" else "  - ") +
                      (x.get("short") if x.get("summarised") and x.get("short") else x["says"])
                      for x in mine if not x.get("more")]
            more = len([x for x in mine if x.get("more")])
            if more:
                lines.append(f"  (and {more} more, ranked lower: see `items`)")
    return {"ok": True, "map": str(p), "count": len(items), "items": items,
            "prose": "\n".join(lines) if lines else "Nothing to point at: the map shows no thin place by these measures.",
            "next": ("These are where to look, not verdicts. For an appraisal, read argdown_method(\"appraisal\") "
                     "and write the report beside the map, its claims named as ‹titles›.")}


def _census_block(census: str, name: str) -> str:
    """One block of the prose census: its heading line and what is indented beneath it."""
    out: list[str] = []
    for line in census.splitlines():
        head = re.match(r"^   [A-Z][A-Z ]", line)
        if head and out:
            break
        if head and line.lstrip().startswith(name):
            out.append(line)
        elif out:
            out.append(line)
    return "\n".join(out)


@server.tool(
    structured_output=True,
    title="Split a manuscript",
    description=(
        "Split a one-file book manuscript into per-chapter Markdown files plus a project file "
        "recording the reading order. Use before reconstructing a book: a single map over "
        "separate chapter files is what lets Ipsissima lay claims out by where they fall in "
        "the text."),
)
def split_manuscript(path: str, out: str, title: str | None = None,
                     dry_run: bool = False) -> dict[str, Any]:
    """
    Args:
        path: the one-file manuscript (Markdown).
        out: the folder to write chapters into.
        title: title for the project file.
        dry_run: report the split and write nothing.
    """
    cmd = [sys.executable, str(HERE / "split_manuscript.py"), str(Path(path).expanduser()),
           "--out", str(out)]
    if title:
        cmd += ["--title", title]
    if dry_run:
        cmd += ["--dry-run"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    return dict(ok=r.returncode == 0, report=r.stdout, error=r.stderr[:800] or None)


@server.tool(
    structured_output=True,
    title="Check for a newer Ipsissima-MCP",
    description=(
        "Is there a newer release of Ipsissima-MCP than the one running? Asks GitHub and "
        "reports what it finds. **This is the only thing here that uses the network for its own "
        "purposes, and it runs only when called.** It downloads and installs nothing; updating "
        "is the reader's move, and the answer says how."),
)
def check_for_updates() -> dict[str, Any]:
    """Compare this server's version against the latest release on GitHub.

    ONLY WHEN ASKED, WHICH IS THE POINT. Nothing else in this server contacts the network on its
    own account -- conversions, checks and the Zotero reader all work against files on disk -- and
    that is worth keeping true for a tool people point at unpublished manuscripts. So there is no
    check on startup and none folded into `argdown_plan`, where it would run every time somebody
    began a reconstruction. A reader who wants to know asks, and a model can offer to ask.

    Nothing about the machine is sent. A version goes nowhere; what comes back is a version.
    """
    import json as _json
    import urllib.error
    import urllib.request

    current = VERSION
    url = "https://github.com/jgsw/ipsissima/releases"
    try:
        req = urllib.request.Request(
            "https://api.github.com/repos/jgsw/ipsissima/releases/latest",
            headers={"User-Agent": f"ipsissima-mcp/{current}",
                     "Accept": "application/vnd.github+json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            body = _json.load(r)
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        # Offline is ordinary here, not a fault. Say so plainly rather than raising.
        return dict(ok=False, current=current, url=url,
                    error=f"could not reach GitHub: {e}",
                    next="check the releases page yourself when you next have a connection")

    latest = (body.get("tag_name") or "").lstrip("v") or None
    newer = _is_newer(latest, current) if latest else False
    return dict(
        ok=True, current=current, latest=latest, newer=newer, url=url,
        how=_how_to_update(latest, url) if newer else None,
        next=(f"Ipsissima-MCP {latest} is available (this is {current}). Tell the user how to "
              f"update, using `how` — it depends on the way they installed it, and they may not "
              f"know which that was. Nothing needs uninstalling first and their reconstructions "
              f"are not involved." if newer
              else "nothing to do — this is the current release"))


def _how_to_update(latest, url):
    """Route-by-route instructions, because "there is an update" is not an answer to "what do I do".

    THE READER USUALLY DOES NOT KNOW WHICH ROUTE THEY TOOK. Somebody who double-clicked a file
    months ago does not think of themselves as having "installed the .mcpb bundle", so all the
    routes are given with the thing that identifies each one, rather than asking them to choose
    from names only the person who wrote them would recognise.
    """
    return {
        "if you double-clicked a file to install it (the .mcpb bundle)":
            f"Download ipsissima-mcp-{latest}.mcpb from {url} and open it. Claude Desktop "
            f"replaces the old one; there is nothing to remove first. Restart Claude Desktop.",
        "if you cloned the repository and used a terminal":
            "`git pull` in the repository. An editable install (`pip install -e`) needs nothing "
            "more; otherwise re-run the install command afterwards.",
        "either way":
            "Your reconstructions and extracted sources are ordinary files where you put them. "
            "Updating does not touch them, and no version of this has ever written to them.",
        "the application is separate":
            f"Ipsissima the viewer/editor is a different program in the same repository and "
            f"updates on its own schedule — check Help ▸ Check for Updates there. A new "
            f"Ipsissima-MCP does not mean a new Ipsissima, or the reverse. Both are at {url}."
    }


def _is_newer(a, b):
    """Is version `a` later than `b`? Numeric, component by component.

    NOT STRING COMPARISON. "0.10.0" sorts before "0.9.0" as text, so a tenth release would report
    itself as older than the ninth -- once, months from now, and silently. Unparseable parts count
    as zero and unparseable versions as "not newer": saying nothing beats sending somebody to a
    download page for a release that is not there.
    """
    def parts(v):
        return [int(n) if n.isdigit() else 0 for n in str(v).split("-")[0].split(".")]
    x, y = parts(a), parts(b)
    for i in range(max(len(x), len(y))):
        p, q = (x[i] if i < len(x) else 0), (y[i] if i < len(y) else 0)
        if p != q:
            return p > q
    return False


# ---------------------------------------------------------- Zotero, if present ---- #
# AN ENHANCEMENT, NEVER A DEPENDENCY. Everything above works with no Zotero installed. What a
# library adds is that an item usually holds BOTH a PDF and the publisher's HTML snapshot — the
# snapshot is machine-readable and the PDF has the page numbers, so the pair is better than
# either -- and when the two sit on different records of one work, the pair is still there to
# be found (`from_zotero.lookup`). The tool is registered only when there is a library to talk
# to, so a user without one is not offered a tool that can only fail.

def _zotero_available():
    # THE SAME RESOLUTION THE READER USES, not a second guess at it. This gates tool
    # REGISTRATION, so a hard-coded `~/Zotero` against a relocated data directory did not
    # produce an error -- it produced a server with no Zotero tool in it and nothing saying why.
    try:
        from ipsissima_mcp.from_zotero import data_dir
    except ImportError:
        from from_zotero import data_dir
    return (data_dir() / "zotero.sqlite").exists()


if _zotero_available():
    @server.tool(
        structured_output=True,
        title="Find a source in Zotero",
        description=(
            "Look an item up in the local Zotero library by DOI, item key (a record's, or one "
            "of its attachments') or title fragment, and report what is attached to it -- AND "
            "to the library's other records of the same work: a reprint, a duplicate import, "
            "a PDF dropped in on its own. Those are found by title (case, punctuation and a "
            "leading 'The' ignored) with the authors' surnames agreeing where both records "
            "name any, and, for a record with no title or no author, by an attachment's "
            "filename. A sibling of a different year or container is said to be a different "
            "printing, since its wording may differ.\n\n"
            "`ranked` orders every copy found: Markdown (gold), then EPUB/HTML/.docx "
            "(silver), then a PDF with a text layer (bronze), then an image-only PDF, named "
            "as such. Where a structured copy and a paginated PDF both exist, on one record "
            "or two, `next` says to extract from the first and run add_page_numbers with the "
            "second. Read-only — nothing is ever written into the Zotero storage tree."),
    )
    def zotero_lookup(doi: str | None = None, key: str | None = None,
                      title: str | None = None) -> dict[str, Any]:
        from ipsissima_mcp import from_zotero
        if not any((doi, key, title)):
            return dict(ok=False, error="give one of doi, key or title")
        try:
            return from_zotero.lookup(key=key, doi=doi, title=title)
        # SystemExit TOO: it is how `_check_schema` refuses a layout its queries cannot be
        # trusted on, and it is not an Exception -- uncaught, the refusal meant for the user
        # ended the tool call instead of being the answer to it.
        except (Exception, SystemExit) as e:
            return dict(ok=False, error=f"could not read the Zotero database: {e}")

    @server.tool(
        structured_output=True,
        title="Store the reconstruction in Zotero",
        description=(
            "Store a reconstruction in Zotero as ONE attachment under the same item as its "
            "source: the .argdown as a bundle, the converted source carried inside it (still "
            "a valid .argdown — it opens in Ipsissima text-and-map together from a "
            "double-click in Zotero). An appraisal report beside the map (`<map>.appraisal.md`) "
            "travels inside the bundle too, for the Appraisal pane, and is also stored as an "
            "attachment of its own. Optionally the exported one-file HTML too. The working "
            "folder stays the source of truth; Zotero knows each stored file's md5, so "
            "`check_only` reports current/stale/absent without writing anything, and a plain "
            "call refreshes.\n\n"
            "Writes go to the Zotero running ON THIS COMPUTER, and only with the user's "
            "consent given in Zotero's own dialog (Allow / Always Allow / Deny, naming "
            "Ipsissima; revocable in Zotero's Settings > Advanced). Nothing here contacts "
            "zotero.org — the copies travel only when the user's own Zotero syncs. Requires "
            "Zotero 10+ running, and a source whose front matter carries its `zotero:` key."),
    )
    def zotero_store(path: str, export: str | None = None,
                     check_only: bool = False) -> dict[str, Any]:
        try:
            from ipsissima_mcp import zotero_store as zs
        except ImportError:
            import zotero_store as zs
        try:
            lines = zs.store(path, export=export, check_only=check_only)
        except SystemExit as e:
            return dict(ok=False, error=str(e))
        return dict(ok=True, report=lines)


# ----------------------------------------------------------------- prompts ---- #
# THE INSTRUCTIONS ARE PROSE, LOADED FRESH. Improving a reconstruction should mean editing a
# document, not shipping a release — and the extraction prompt says so in its own first
# paragraph, having been written for this before there was a server to serve it.

def _doc(name):
    p = DOCS / name
    return p.read_text(encoding="utf-8") if p.exists() else f"(missing: {p})"


@server.prompt(
    title="Reconstruct an argument as Argdown",
    description="The full instructions for turning a source text into a checkable .argdown "
                "map -- its argument, the questions it works on, the causal chain and the "
                "comparisons read with it: how to find the form, what fidelity levels mean, how "
                "to record provenance, and the traps that do not announce themselves.",
)
def reconstruct_argument(source_path: str = "", out_path: str = "") -> str:
    tail = ""
    if source_path:
        tail = (f"\n\n---\n\n## This job\n\nThe source is `{source_path}`."
                + (f" Write the reconstruction to `{out_path}`." if out_path else "")
                + "\n\nWhen the map is written, call `argdown_check` on it with "
                  "`source_root` set to the folder containing `source/`, and apply the fixes it "
                  "reports until it comes back `ok`. Do not rewrite the map to fix one claim.")
    return _doc("extraction-prompt.md") + tail


@server.prompt(
    title="Extract text only",
    description="Get the structured Markdown out of a document, and stop there — no "
                "reconstruction.",
)
def extract_text_only(sources: str = "") -> str:
    return (
        "Extract the text of "
        + (f"`{sources}`" if sources else "the sources the user named")
        + " to structured Markdown, and stop there. Do NOT reconstruct an argument.\n\n"
        "1. `argdown_plan` with intent=\"extract\". If it returns questions, ask them.\n"
        "2. If any source is a PDF, `assess_pdf` first — a machine-readable version of the same "
        "article may exist, and a scan may need reading rather than converting.\n"
        "3. `extract_text`.\n"
        "4. Report where the files went, how many words came out, and anything the converter "
        "said it could not do. The converter's notes are the point: a conversion that "
        "mis-handled something quietly is worse than one that says what it did.")


# ---------------------------------------------------------------- resources ---- #
# ON DEMAND, NOT BY DEFAULT. These are reference documents totalling some 19,000 words. Loading
# them into every conversation would cost more than most reconstructions.

for _uri, _file, _desc in (
    # THE THREE THE PROMPT TELLS YOU TO READ FIRST. Together they are the language, the method
    # and the house conventions — about 8,000 words, against a reconstruction that costs far
    # more than that in retries when they have not been read.
    ("ipsissima://argdown/syntax", "argdown-cheatsheet.md",
     "THE WHOLE ARGDOWN LANGUAGE, checked against the parser rather than inferred. Read before "
     "writing any .argdown: there is very little Argdown in the world, so a confident guess at "
     "the syntax is usually wrong, and several of its failures are silent."),
    ("ipsissima://reconstruction/method", "reconstruction-cheatsheet.md",
     "How to reconstruct an argument: finding the conclusion, the Assertibility Question, "
     "linked vs convergent support, unstated premises, attack vs undercut, and where charity "
     "stops. Read before reconstructing any argument."),
    ("ipsissima://ipsissima/conventions", "ipsissima-conventions.md",
     "What Ipsissima records on a claim — provenance, fidelity levels, warrants, tags and front "
     "matter. Read when attaching metadata."),
    ("ipsissima://argdown/reference", "reference.md",
     "An older Argdown reference. Superseded by ipsissima://argdown/syntax, which was checked "
     "against the parser; kept for the sections on tooling."),
    ("ipsissima://ipsissima/map-semantics", "map-semantics.md",
     "What the map draws and why: fidelity borders, tags, sections, selection modes."),
    ("ipsissima://ipsissima/order-views", "order-views.md",
     "The two arrangements — order of reasons, order of exposition — and justificatory debt."),
    ("ipsissima://ipsissima/viewer", "viewer.md",
     "Using the Ipsissima viewer and editor: panes, provenance, comments, export."),
    ("ipsissima://ipsissima/integrations", "integrations.md",
     "Pandoc, Quarto and reveal.js routes for putting a map into a document."),
):
    def _make(f):
        def read() -> str:
            return _doc(f)
        return read
    server.resource(_uri, name=_file[:-3], description=_desc,
                    mime_type="text/markdown")(_make(_file))


def main():
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
