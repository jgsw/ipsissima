/* What the renderer actually PAINTS, checked in a real browser.
 *
 * WHY THIS EXISTS. Between 31 August and 1 September 2026 eighteen defects were introduced and
 * fixed in the renderer and this suite's other twenty three instruments caught none of them.
 * Eight reached the author, who found them by clicking around a map. They were not subtle:
 * arrows starting in mid-air, an edge drawn through the middle of a box, seven claims whose text
 * was cut off in the box and available nowhere, a control that could not be clicked.
 *
 * None of them were reachable from here before, because every other instrument stops at the DOM.
 * `reduceFold` is pure and exhausted; `layoutByText` is pure and adversarially fuzzed; `frameFor`
 * is pure and unit-tested. All three can be right while the picture is wrong, and on this project
 * they repeatedly were. `test_layout_geometry.mjs` says so in its own header: "Two things it does
 * not cover, honestly: real font metrics, and the visual result. Those still want a browser."
 *
 * This is that browser. It asserts about RENDERED geometry -- `getBoundingClientRect`, not the
 * layout's own numbers -- and about what a pointer would actually hit, which is the class of
 * fault that synthesised events are blind to.
 *
 *   node app/test_rendered_dom.mjs [--maps N] [--keep]
 *
 * See docs/QA-PLAN.md for the defect-by-defect case, and for what is deliberately not here.
 *
 * EVERY INVARIANT HERE HAS BEEN MUTATION-TESTED: break the thing it checks, watch it fail,
 * restore it. The note beside each one names the mutation. That rule exists because the first
 * `test_fold_camera.mjs` passed on the day it was written while asserting nothing at all.
 */
/* SKIPPED, NOT FAILED, where the browser is not installed. A checkout that has run `npm ci` but
 * not `npx playwright install chromium` should still get the other twenty three suites rather
 * than one red line it cannot act on. Anything else that goes wrong is a failure. */
let chromium;
try {
  ({ chromium } = await import("playwright"));
  await chromium.executablePath();
} catch (e) {
  const why = String((e && e.message) || e).split("\n")[0];
  if (process.env.IPS_REQUIRE_BROWSER) {
    console.log("FAIL — Playwright's Chromium is required here and is not installed.");
    console.log("  " + why);
    process.exit(1);
  }
  console.log("SKIPPED — Playwright's Chromium is not installed here.");
  console.log("  npx playwright install chromium     (once, ~150MB)");
  console.log("  " + why);
  process.exit(0);
}
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// `settleFor`, because `settle` here is already the wait for a page's first draw.
import { settle as settleFor } from "./browser_settle.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const BUILDER = path.join(HERE, "build_argdown_viewer.mjs");

const argv = process.argv.slice(2);
const LIMIT = Number((argv[argv.indexOf("--maps") + 1] || 0)) || 99;
const KEEP = argv.includes("--keep");
const CORPUS = argv.includes("--corpus") ? argv[argv.indexOf("--corpus") + 1] : null;
const SELFTEST = !argv.includes("--no-selftest");
let didSelftest = false, proved = 0;
/* `--part`: ONE SUITE, RUN AS FOUR PROCESSES SIDE BY SIDE (21 Nov 2026). In one process this was
 * the longest suite by far -- 270 s, on its own longer than everything else together once the
 * suites ran in parallel -- and its pieces share nothing but the browser binary. So run_all_tests
 * runs it as four parts; with no `--part` it runs everything, as before.
 *   light   the per-map pass in the light scheme, with the invariant self-test, and the card steps
 *   dark    the per-map pass in the dark scheme
 *   checks1, checks2   the feature checks after it, split roughly evenly by time
 * Every part builds the viewers (some 17 s), since the feature checks drive particular samples. */
const PART = argv.includes("--part") ? argv[argv.indexOf("--part") + 1] : "all";
const PARTS = ["all", "light", "dark", "checks1", "checks2"];
if (!PARTS.includes(PART)) {
  console.log(`--part must be one of ${PARTS.join(", ")}; got ${PART}`);
  process.exit(2);
}
const SCHEMES = PART === "all" ? ["light", "dark"] : PART === "light" || PART === "dark" ? [PART] : [];

let fails = 0, checks = 0;
const failures = [];
function check(ok, what, detail) {
  checks++;
  if (!ok) { fails++; failures.push(detail ? `${what}\n         ${detail}` : what); }
}

/* ------------------------------------------------------------------ the maps under test */

/** Every sample with a manuscript beside it, built fresh so the renderer under test is the one
 *  in the working tree rather than whatever was last committed to a `(map).html`.
 *
 *  `--corpus DIR` points this somewhere else. The public samples are seven careful maps and they
 *  are not a sample of what people write: the private corpus has book-length reconstructions,
 *  Argdown's own demo files, and maps made by other tools. Run against those before believing a
 *  green suite means much. Any directory holding `.argdown` files, at any depth, will do. */
function corpus() {
  const out = [];
  const base = CORPUS || path.join(REPO, "samples");
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".argdown"))
        out.push({ name: path.basename(e.name, ".argdown").slice(0, 24),
                   argdown: full, root: dir });
    }
  };
  walk(base);
  return out.slice(0, LIMIT);
}

/* ------------------------------------------------------------------ the invariants
 *
 * Written as one function evaluated in the page, returning a list of complaints. In the page
 * rather than out here because every one of them is a question about rendered geometry, and
 * shipping rectangles across the bridge one element at a time is both slower and easier to get
 * subtly wrong than asking the page.
 */
const INVARIANTS = function () {
  const bad = [];
  const say = (rule, detail) => bad.push({ rule, detail });
  const rect = el => el.getBoundingClientRect();
  const area = r => Math.max(0, r.width) * Math.max(0, r.height);

  const boxes = [...document.querySelectorAll(".alm-n")];

  /* NO TWO CLAIMS OVERLAP. Mutation: subtract 40 from the row gap in `layoutByText`.
   * Overlap is measured on the drawn rectangles, so it catches a box that grew after layout --
   * which is exactly what a font metric does and what the pure geometry suite cannot see. */
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = rect(boxes[i]), b = rect(boxes[j]);
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 1 && oy > 1 && area(a) && area(b)) {
        const nm = e => (e.querySelector(".alm-title") || {}).textContent || "?";
        say("no two claims overlap",
            `"${nm(boxes[i])}" and "${nm(boxes[j])}" overlap by ${Math.round(ox)}x${Math.round(oy)}px`);
        i = boxes.length; break;                 // one report per state is enough to act on
      }
    }
  }

  /* A CLAIM CUT OFF IN THE BOX CAN BE READ SOMEWHERE. Defect: `n.full` was read in three places
   * and set in none, so seven claims on the Miller map were clipped mid-sentence with the rest
   * available nowhere. Mutation: delete the `s.clipped` branch of the tooltip. */
  for (const b of boxes) {
    const more = b.querySelector(".alm-more");
    if (!more) continue;                        // not clipped, or a structure control
    const drawn = [...b.querySelectorAll(".alm-text")].map(t => t.textContent).join(" ").trim();
    if (!drawn) continue;
    const t = [...b.children].find(c => c.tagName === "title");
    const tip = t ? t.textContent : "";
    const openable = getComputedStyle(more).pointerEvents !== "none";
    // Clipped is: the tooltip's first block extends the drawn text. If it does not, the "more"
    // control must be there to open it, or the words are simply unreachable.
    const carried = tip && tip.split("\n\n")[0].startsWith(drawn.slice(0, 25));
    if (!carried && !openable)
      say("a clipped claim can be read",
          `"${(b.querySelector(".alm-title") || {}).textContent}" is cut off with no way to the rest`);
  }

  /* HOVER TEXT ADDS SOMETHING. The design rule, made executable: a tooltip that repeats the box
   * under the pointer teaches the reader that tooltips are not worth opening. Mutation: put
   * `n.detail` back at the front of the tooltip unconditionally. */
  for (const b of boxes) {
    const t = [...b.children].find(c => c.tagName === "title");
    if (!t) continue;
    const tip = (t.textContent || "").trim();
    if (!tip) continue;
    const drawn = [...b.querySelectorAll("text")].map(x => x.textContent).join(" ")
      .replace(/\s+/g, " ").replace(/…/g, "").trim().toLowerCase();
    const blocks = tip.split("\n\n").map(s => s.trim()).filter(Boolean);
    // WHOLE BLOCKS, not their first forty characters. A clipped claim's tooltip carries the FULL
    // sentence while the box draws a PREFIX of it, so comparing openings called every one of
    // those a repeat -- 78 failures across the private corpus, none of them real, and none
    // visible on the public one because those maps carry provenance that added a second block.
    // A block repeats the box only if the box already contains ALL of it.
    const adds = blocks.some(bl => !drawn.includes(bl.replace(/\s+/g, " ").trim().toLowerCase()));
    if (!adds && drawn)
      say("a tooltip says something the box does not",
          `"${(b.querySelector(".alm-title") || {}).textContent}" repeats itself: ${tip.slice(0, 60)}`);
  }

  /* A DRAWN CONTROL CAN BE PRESSED. Two defects: shrinking a band's hit rectangle to free the
   * drag silently took the right-click with it, and the ⊞ control did nothing when clicked.
   * `elementFromPoint` is the only honest test -- it asks what the pointer would actually land
   * on, through whatever is stacked above. Mutation: add `pointer-events:none` to `.alm-explode`. */
  const CONTROLS = [".alm-toggle", ".alm-explode", ".alm-verdict", ".alm-more", ".alm-gfold"];
  for (const sel of CONTROLS) {
    for (const c of document.querySelectorAll(sel)) {
      const r = rect(c);
      if (!area(r)) continue;
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) continue;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || hit === c || c.contains(hit) || hit.closest(sel) === c) continue;
      // THE APP'S OWN CHROME IS ALLOWED TO SIT OVER THE MAP. The bar, the footer and the panels
      // are fixed to the pane and the map slides under them; a control beneath one is not
      // unreachable, it is scrolled. Six findings on the first run were all this, and scoping it
      // out is the difference between an instrument and a thing everyone learns to ignore.
      if (hit.closest(".alm-bar, header, footer, #expl, #about, #ctx, #help, .panel, #walk"))
        continue;
      say("a drawn control is the thing under its own centre",
          `${sel} is covered by <${hit.tagName.toLowerCase()} class="${
            hit.getAttribute("class")}">`);
    }
  }

  /* NO LINE ENDS ON A BOX'S ROUNDED CORNER (21 Nov 2026). The layout clips a line to the box's
   * rectangle and the box is drawn with corners rounded at 7, so a line clipped at a corner stops
   * in the empty quarter-circle: 123 of 2,350 drawn ends on the samples did, and one was reported
   * from use as a hook ending short of its box. `offCorner` moves them along a face. Checked on
   * the PAINTED path, after every relay, against every box near its end. Mutation: draw a line's
   * first point at a box's top-left corner. */
  {
    const near = [...document.querySelectorAll(".alm-n:not(.mutant) rect.alm-box")].map(r => {
      const m = r.getScreenCTM(), b = r.getBBox();
      return { l: m.a * b.x + m.e, t: m.d * b.y + m.f, r: m.a * (b.x + b.width) + m.e,
               b: m.d * (b.y + b.height) + m.f, k: m.a };
    });
    let reported = 0;
    for (const p of document.querySelectorAll("#map path.alm-e")) {
      let L = 0; try { L = p.getTotalLength(); } catch (e) { continue; }
      const m = p.getScreenCTM(); if (!(L > 0) || !m) continue;
      for (const t of [0, L]) {
        const q = p.getPointAtLength(t), x = m.a * q.x + m.c * q.y + m.e, y = m.b * q.x + m.d * q.y + m.f;
        for (const B of near) {
          const tol = 3 * B.k;
          if (x < B.l - tol || x > B.r + tol || y < B.t - tol || y > B.b + tol) continue;
          const dx = Math.min(Math.abs(x - B.l), Math.abs(x - B.r)), dy = Math.min(Math.abs(y - B.t), Math.abs(y - B.b));
          if (dx < 8 * B.k && dy < 8 * B.k && reported++ < 3)
            say("no line ends on a box's rounded corner", `a line ends at (${Math.round(x)}, ${Math.round(y)}), ` +
                `${(dx / B.k).toFixed(1)} and ${(dy / B.k).toFixed(1)} from a corner`);
        }
      }
    }
  }

  /* THE MAIN CLAIM IS ON SCREEN. Already an invariant of the fold suite, but in LAYOUT
   * coordinates; a correct layout framed from the wrong place puts it off the pane anyway, which
   * is what the camera defects did. Mutation: add 2000 to the y of `frameFor`'s translation. */
  if (boxes.length) {
    const anyOn = boxes.some(b => {
      const r = rect(b);
      return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    });
    if (!anyOn) say("something is on screen", `${boxes.length} boxes, none within the pane`);
  }

  return bad;
};

/* ------------------------------------------------------------------ the explode panel */

const PANEL_INVARIANTS = function () {
  const bad = [];
  const say = (rule, detail) => bad.push({ rule, detail });
  const wrap = document.querySelector("#explbody .xwrap");
  if (!wrap) return bad;
  const wr = wrap.getBoundingClientRect();
  const boxes = [...wrap.querySelectorAll(".xstep,.xconcl")].map(b => {
    const r = b.getBoundingClientRect();
    return { t: r.top - wr.top, b: r.bottom - wr.top, l: r.left - wr.left, r: r.right - wr.left };
  });
  const segs = [];
  for (const p of wrap.querySelectorAll(".xedges path")) {
    if (p.closest("defs")) continue;
    const n = (p.getAttribute("d") || "").match(/-?[\d.]+/g);
    if (!n || n.length < 4) continue;
    const v = n.map(Number);
    for (let i = 0; i + 3 < v.length; i += 2) segs.push([v[i], v[i + 1], v[i + 2], v[i + 3]]);
  }

  /* EVERY EDGE STARTS AND ENDS ON A BOX. Defect: the compact view drew its edges from the ROW's
   * bounds while a conclusion box is centred in a row a taller step box sizes, so every downward
   * arrow began in mid-air. Mutation: add 12 to `r.leaves`. */
  const near = (v, xs) => Math.min(...xs.map(x => Math.abs(x - v)));
  const tops = boxes.map(b => b.t), bots = boxes.map(b => b.b),
        lefts = boxes.map(b => b.l), rights = boxes.map(b => b.r);
  if (boxes.length && segs.length) {
    const first = segs[0], last = segs[segs.length - 1];
    void first; void last;
    for (const p of wrap.querySelectorAll(".xedges path")) {
      if (p.closest("defs")) continue;
      const v = ((p.getAttribute("d") || "").match(/-?[\d.]+/g) || []).map(Number);
      if (v.length < 4) continue;
      const horiz = Math.abs(v[1] - v[v.length - 1]) < 0.5;
      const startGap = horiz ? near(v[0], rights) : near(v[1], bots);
      const endGap = horiz ? near(v[v.length - 2], lefts) : near(v[v.length - 1], tops);
      if (startGap > 1.5 || endGap > 1.5)
        say("an edge starts and ends on a box",
            `gaps ${startGap.toFixed(1)}px / ${endGap.toFixed(1)}px on ${p.getAttribute("d")}`);
    }
  }

  /* AND PASSES THROUGH NONE. Defect: the elbow's horizontal run defaulted to halfway between the
   * boxes, which in the compact view is INSIDE the step box beside it -- the edge was drawn
   * straight through "checked: the conclusion follows" as a strikethrough. The endpoint check
   * above was green while this was wrong, which is why both exist.
   * Mutation: restore the `via == null` default in `explElbow`. */
  for (const [x1, y1, x2, y2] of segs) {
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    for (const b of boxes)
      if (mx > b.l + 1 && mx < b.r - 1 && my > b.t + 1 && my < b.b - 1)
        say("no edge is drawn through a box", `segment (${x1},${y1})-(${x2},${y2})`);
  }

  /* A PANEL SCROLLS ONE WAY. Defect: the available width was computed as the body's clientWidth
   * minus a GUESSED 24px of padding when the padding is 32, so every box was 8px over.
   * Mutation: subtract 24 from the body's clientWidth again instead of measuring the wrap. */
  const body = document.getElementById("explbody");
  if (body.scrollWidth > body.clientWidth + 1)
    say("the panel does not scroll sideways",
        `scrollWidth ${body.scrollWidth} > clientWidth ${body.clientWidth}`);

  return bad;
};

/* ------------------------------------------------------------------ proving the instrument
 *
 * A HARNESS THAT HAS NEVER FAILED IS WORTH NOTHING, and this project has already paid for that
 * lesson once: the first `test_fold_camera.mjs` passed on the day it was written because it
 * looked its sections up in `vis.nodes`, where an open section is not, so every assertion was
 * about `undefined` and every one of them held.
 *
 * So the mutations are not a thing somebody did once and wrote down. `--selftest` injects each
 * defect into a real page and requires the matching invariant to report it. An invariant that
 * cannot be made to fail is a bug in this file, and says so in the same output as everything
 * else.
 */
const MUTATIONS = [
  /* A LINE ADDED, NOT ONE BENT: the self-test's page (the first map, sections open) has two
   * blocks and no line at all, so bending the first line found nothing to bend and left this rule
   * unproved, silently. A short line drawn from a box's own top-left corner, in the box's own
   * coordinates, is the fault in its plainest form. */
  { rule: "no line ends on a box's rounded corner", where: "map", how: () => {
      const r = document.querySelector(".alm-n rect.alm-box");
      if (!r) return false;
      const b = r.getBBox();
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("class", "alm-e mutant");
      p.setAttribute("d", `M${b.x},${b.y}L${b.x - 60},${b.y - 60}`);
      r.parentNode.appendChild(p);
      window.__undo.push(() => p.remove());
      return true; } },

  /* A CLONE IN THE SAME PLACE, rather than moving a box on top of another: appending a second
   * translate to an `.alm-n` changes the style string and moves nothing, so the first version of
   * this mutation reported the invariant as broken when the MUTATION was. Measured with a probe
   * before believing it -- which is the same rule as everything else here. */
  { rule: "no two claims overlap", where: "map", how: () => {
      const b = [...document.querySelectorAll(".alm-n")];
      if (!b.length) return false;
      const twin = b[0].cloneNode(true);
      twin.classList.add("mutant");
      b[0].parentNode.appendChild(twin);
      window.__undo.push(() => twin.remove());
      return true; } },

  { rule: "a clipped claim can be read", where: "map", how: () => {
      const b = [...document.querySelectorAll(".alm-n")].find(x => x.querySelector(".alm-more"));
      if (!b) return false;
      const t = [...b.children].find(c => c.tagName === "title");
      const was = t ? t.textContent : null;
      if (t) t.textContent = "";                       // the dead `n.full`, in one line
      const m = b.querySelector(".alm-more");
      m.style.pointerEvents = "none";
      window.__undo.push(() => { if (t) t.textContent = was; m.style.pointerEvents = ""; });
      return true; } },

  { rule: "a tooltip says something the box does not", where: "map", how: () => {
      const b = [...document.querySelectorAll(".alm-n")]
        .find(x => [...x.children].some(c => c.tagName === "title"));
      if (!b) return false;
      const t = [...b.children].find(c => c.tagName === "title");
      const was = t.textContent;
      t.textContent = [...b.querySelectorAll("text")].map(x => x.textContent).join(" ");
      window.__undo.push(() => { t.textContent = was; });
      return true; } },

  { rule: "a drawn control is the thing under its own centre", where: "map", how: () => {
      const c = document.querySelector(".alm-toggle, .alm-explode, .alm-more");
      if (!c) return false;
      const r = c.getBoundingClientRect();
      const d = document.createElement("div");
      d.className = "mutant";
      d.style.cssText = `position:fixed;left:${r.left - 4}px;top:${r.top - 4}px;` +
                        `width:${r.width + 8}px;height:${r.height + 8}px;z-index:99999`;
      document.body.appendChild(d);
      window.__undo.push(() => d.remove());
      return true; } },

  { rule: "an edge starts and ends on a box", where: "panel", how: () => {
      const p = document.querySelector("#explbody .xedges path:not(defs path)");
      if (!p) return false;
      const v = (p.getAttribute("d").match(/-?[\d.]+/g) || []).map(Number);
      if (v.length < 4) return false;
      const was = p.getAttribute("d");
      v[1] += 14;                                       // the arrow starts in mid-air again
      p.setAttribute("d", "M" + v[0] + "," + v[1] +
        v.slice(2).reduce((a, n, i) => a + (i % 2 ? "," + n : " L" + n), ""));
      window.__undo.push(() => p.setAttribute("d", was));
      return true; } },

  { rule: "no edge is drawn through a box", where: "panel", how: () => {
      const p = document.querySelector("#explbody .xedges path:not(defs path)");
      const b = document.querySelector("#explbody .xstep");
      if (!p || !b) return false;
      const w = document.querySelector("#explbody .xwrap").getBoundingClientRect();
      const r = b.getBoundingClientRect();
      const cx = r.left - w.left + r.width / 2, cy = r.top - w.top + r.height / 2;
      const was = p.getAttribute("d");
      p.setAttribute("d", `M${cx - 40},${cy} L${cx + 40},${cy}`);
      window.__undo.push(() => p.setAttribute("d", was));
      return true; } },

  { rule: "the panel does not scroll sideways", where: "panel", how: () => {
      const b = document.querySelector("#explbody .xstep");
      if (!b) return false;
      // WIDE ENOUGH TO BE SURE. +300px did not overflow the compact layout, whose boxes are half
      // the panel each, so the mutation passed and the invariant looked untested. Measured off
      // the wrap so it overflows whatever the layout is.
      const was = b.style.width;
      const w = document.querySelector("#explbody .xwrap").clientWidth;
      b.style.width = (w + 400) + "px";
      window.__undo.push(() => { b.style.width = was; });
      return true; } },
];

/* UNDONE IN PLACE, NOT RELOADED. The first version put the page back by reloading it and then
 * rebuilding the state each mutation needed -- correct, and it took 310 of the suite's 330
 * seconds [measured]. Every mutation here is a small, recorded DOM change, so each one carries
 * its own inverse and the page never has to be built twice. 310s -> under a second.
 *
 * The state rebuilding is what the reload was really for: after a reload the map is back at its
 * opening view, where most of these have nothing to break, and the first version silently ran
 * two of seven and reported itself satisfied. That is why `proved` is counted and printed. */
async function selftest(page, where, evaluator) {
  await page.evaluate(() => { window.__undo = []; });
  for (const m of MUTATIONS.filter(x => x.where === where)) {
    const applied = await page.evaluate(m.how);
    if (!applied) continue;                    // this page has nothing to break; try the next
    const found = await page.evaluate(evaluator);
    const caught = found.some(f => f.rule === m.rule);
    proved++;
    check(caught, `MUTATION caught: ${m.rule}`,
          caught ? "" : "the invariant held with the defect present, so it is not testing it");
    await page.evaluate(() => {
      while (window.__undo.length) window.__undo.pop()();
    });
    // A `tagged` mutation adds boxes the renderer did not draw; undoing removes them, and the
    // page is already in the state this pass needs, so nothing else has to be rebuilt.
  }
}

/* ------------------------------------------------------------------ driving a page */

async function settle(page) {
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  await settleFor(page, 400);
}

/** The walkthrough offers itself on a first visit and would sit over everything — and the key
 *  card would sit over a corner. Neither self-offers in the payload pages this harness builds,
 *  but a fresh headless profile is exactly the state in which they would if that ever changed,
 *  so both flags are seeded and both overlays hidden: the invariants below are about the map. */
async function dismissWalkthrough(page) {
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "declined"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
    try { localStorage.setItem("ipsissima.key.v1", "seen"); } catch (e) { void e; }
    const w = document.getElementById("walk");
    if (w && !w.hidden) w.hidden = true;
    const k = document.getElementById("keycard");
    if (k && !k.hidden) k.hidden = true;
  });
}

/** The untagged chip, which only exists on a map that uses hashtags at all. */
async function clickUntagged(page) {
  return page.evaluate(() => {
    const b = /** @type {HTMLButtonElement|null} */ (
      document.querySelector(".alm-bar button[data-untagged]"));
    if (!b) return false;
    b.click();
    return true;
  });
}

/** A bar button, by its label AS RENDERED ("Open", "Full", "Shape": sentence case since 27 Sep
 *  2026). A miss returns false, and the callers that guard on it skip a state -- which is how the
 *  sentence-case rename silently emptied "sections open" and the invariant self-test for a day.
 *  So a miss on a map whose bar HAS that group is loud, not quiet. */
async function clickBarButton(page, label) {
  const found = await page.evaluate(t => {
    const b = [...document.querySelectorAll(".alm-bar button")]
      .find(x => x.textContent.trim() === t);
    if (b) { b.click(); return true; }
    return false;
  }, label);
  if (!found) {
    const near = await page.evaluate(t => [...document.querySelectorAll(".alm-bar button")]
      .map(x => x.textContent.trim()).filter(x => x.toLowerCase() === t.toLowerCase()), label);
    if (near.length) check(false, `the bar's "${label}" button is found by its rendered label`,
                           `found ${JSON.stringify(near)} instead: the label changed; update the caller`);
  }
  return found;
}

async function runState(page, map, state, scheme) {
  const found = await page.evaluate(INVARIANTS);
  for (const f of found)
    check(false, `${f.rule} — ${map} [${state}, ${scheme}]`, f.detail);
  if (!found.length) check(true, `${map} [${state}, ${scheme}]`);
}

async function openPanel(page) {
  const ok = await page.evaluate(() => {
    const c = [...document.querySelectorAll(".alm-explode")][0];
    if (!c) return false;
    c.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return true;
  });
  if (ok) await page.waitForTimeout(250);
  return ok;
}

async function runPanel(page, map, scheme) {
  const opened = await openPanel(page);
  if (!opened) return 0;
  let n = 0;
  for (const mode of ["stair", "compact"]) {
    await page.evaluate(m => {
      document.getElementById(m === "compact" ? "xmcompact" : "xmstair").click();
    }, mode);
    await page.waitForTimeout(250);
    const found = await page.evaluate(PANEL_INVARIANTS);
    for (const f of found)
      check(false, `${f.rule} — ${map} [panel/${mode}, ${scheme}]`, f.detail);
    if (!found.length) check(true, `${map} [panel/${mode}, ${scheme}]`);
    n++;
  }
  await page.evaluate(() => { document.getElementById("explclose").click(); });
  return n;
}

/* ------------------------------------------------------------------ the facet filter
 *
 * NOTHING VARIED THE FACETS BEFORE THIS. The fold invariants pass `facets: null` throughout, so
 * the whole filter -- and the empty-map path it can reach -- had no coverage at all, which is how
 * `untagged` came to be built on top of a latent fault in `render`.
 *
 * ASSERTED AS A CHANGE, not as a property of one picture. The obvious form -- "with untagged off,
 * everything drawn carries a hashtag" -- cannot be written honestly: the contention stays on
 * screen deliberately, and the DOM cannot say which box is the contention, since nodes carry
 * `data-id` and edges carry no identity at all. A first attempt guessed "at most one untagged box
 * survives" and failed on Akhlaghi, which has two contentions. Guessing a threshold would have
 * made an instrument nobody could trust.
 *
 * What IS exact: every claim it removes must be untagged, no untagged claim may appear, the
 * untagged count never grows, and something must still be drawn. Those hold on any map. The one
 * conditional -- that a map drawing three or more untagged claims must lose some -- is explained
 * where it is written.
 *
 * PROVED AGAINST THE REAL DEFECT, not a synthetic one: replace the `S.untagged` term in
 * `facetOk` with `true` -- which is the bug this control exists to fix, an untagged claim passing
 * whatever is switched off -- and this reports "switching untagged off removes something" on
 * every map that uses hashtags, in both colour schemes.
 */
async function facetFilter(page, map, scheme) {
  /* ITS OWN STATE, established here rather than inherited. The first version measured whatever
   * the map happened to be left in, which differed between the two colour passes -- the
   * self-test reloads, and after a reload the sections are folded again -- so it compared five
   * folded blocks in one pass and open claims in the other and disagreed with itself. A check
   * that depends on what ran before it is a check that will report the order of the suite. */
  await page.reload();
  await settle(page);
  await dismissWalkthrough(page);
  if (!(await clickBarButton(page, "Open"))) return;
  await settleFor(page, 1200);
  /* FULL DEPTH, DELIBERATELY, before the invariant is measured. "open" expands the sections and
   * — by its own design — leaves the "how much" depth limit alone. Under a depth limit the
   * invariant below is not exact: removing the untagged claims re-routes distances, and a
   * tagged claim whose only short route ran THROUGH untagged tissue can fall past the horizon.
   * Eight maps never showed it because none had the shape; the Swift satire does — its
   * #reported persona reaches the contentions only through the untagged interpretive layer —
   * and n17 dropped out the first time the suite met it. At full depth the invariant is exact
   * and stays proved able to fail. */
  await page.evaluate(() => {
    const r = document.querySelector("input.alm-range");
    if (r) {
      r.value = r.max;   // the last rung is "everything"
      r.dispatchEvent(new Event("input", { bubbles: true }));
      r.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await settleFor(page, 800);

  const drawn = () => page.evaluate(() => {
    const kinds = b => (b.getAttribute("class") || "").match(/alm-k-[a-z-]+/g) || [];
    return [...document.querySelectorAll(".alm-n")].map(b => ({
      id: b.getAttribute("data-id"), tagged: kinds(b).length > 1 }));
  });

  const before = await drawn();
  if (!(await clickUntagged(page))) return;      // this map uses no hashtags at all
  await settleFor(page, 1000);
  const after = await drawn();

  const wasThere = new Set(before.map(x => x.id));
  const stillThere = new Set(after.map(x => x.id));
  const appeared = after.filter(x => !wasThere.has(x.id));
  const gone = before.filter(x => !stillThere.has(x.id));

  /* CLAIMS MAY APPEAR, and the first version of this check was wrong to forbid it. Removing the
   * untagged claims shortens chains and unstrands components, so the walk seeds TAGGED claims
   * that were buried below the depth limit -- nine of them on Akhlaghi. That is the control
   * doing what it is for: showing the tagged claims, including the ones you could not see.
   * What must never appear is an UNTAGGED claim, which would mean the filter let one back in. */
  const bareAppeared = appeared.filter(x => !x.tagged);
  check(bareAppeared.length === 0,
        `no untagged claim appears when untagged is switched off — ${map} [${scheme}]`,
        `${bareAppeared.length} untagged claim(s) appeared, e.g. ${
          bareAppeared.length ? bareAppeared[0].id : ""}`);
  /* IT REMOVES SOMETHING ONLY IF THERE WAS SOMETHING TO REMOVE, which the private corpus had to
   * teach this check. Williams tags heavily -- 55 tagged claims across eight hashtags, seven
   * untagged in the whole file and none of them drawn at this state -- so the switch correctly
   * did nothing, and an unconditional assertion called that a defect on two maps.
   *
   * THE ONE THRESHOLD IN THIS FILE, and it is here because the contention is exempt and the DOM
   * cannot say which box is the contention. Two untagged boxes surviving may be two contentions,
   * which is the case on Miller and on Akhlaghi. More than that and the switch has plainly not
   * done its work. A map drawing three or more untagged claims must lose some of them. */
  const bareBefore = before.filter(x => !x.tagged).length;
  const bareAfter = after.filter(x => !x.tagged).length;
  check(bareAfter <= bareBefore, `the untagged count never grows — ${map} [${scheme}]`,
        `${bareBefore} untagged drawn before, ${bareAfter} after`);
  if (bareBefore > 2)
    check(bareAfter < bareBefore, `switching untagged off removes something — ${map} [${scheme}]`,
          `${bareBefore} untagged claims drawn, and the switch removed none of them`);
  const taggedGone = gone.filter(x => x.tagged);
  check(taggedGone.length === 0, `it removes only untagged claims — ${map} [${scheme}]`,
        `${taggedGone.length} tagged claim(s) went too, e.g. ${
          taggedGone.length ? taggedGone[0].id : ""}`);

  /* AND THE APEX STAYS. Asked for after the first cut let it go: on Miller, whose contention
   * carries no tag, that left twenty-two claims and nothing at their head, which reads as a
   * fault rather than as a filter. A map that drew claims before must still draw some. */
  check(after.length > 0, `the map is not emptied by the switch alone — ${map} [${scheme}]`,
        "nothing is drawn with untagged off, so the contention did not survive");

  await clickUntagged(page);
  await settleFor(page, 800);
}

/* ------------------------------------------------------------------ one real gesture
 *
 * `elementFromPoint` asks what the pointer WOULD hit. This asks the browser to actually send the
 * events, which is a different question and the one that four of the fortnight's defects turned
 * on: a dispatched `contextmenu` never passes through `pointerdown`, and a dispatched `click`
 * never passes through a drag.
 *
 * Deliberately one check, on the gesture that has broken twice. The rest of instrument B is in
 * docs/QA-PLAN.md and can wait until a gesture defect escapes again.
 */
async function foldByHeader(page, map, scheme) {
  /* WHICH BOXES, NOT HOW MANY. A section holding one drawn claim folds into a block of one, so
   * the count stays put while the fold worked -- the case since a large map opens a rung down,
   * at a size that can be read (27 Sep 2026): Akhlaghi's sections then show one claim each. */
  const drawn = () => page.evaluate(() =>
    [...document.querySelectorAll(".alm-n")].map(n => n.getAttribute("data-id")).sort().join(" "));
  const before = await drawn();
  const strip = await page.evaluate(() => {
    const f = [...document.querySelectorAll(".alm-gfold")]
      .find(x => { const r = x.getBoundingClientRect();
                   return r.width > 40 && r.top > 60 && r.bottom < innerHeight - 120; });
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (!strip) return;
  await page.mouse.click(strip.x, strip.y);          // a real press and release
  await settleFor(page, 900);
  const after = await drawn();
  check(after !== before,
        `a real click on a section header folds it — ${map} [${scheme}]`,
        `the boxes on screen are unchanged (${before.split(" ").length}); the click reached something else`);
}

/* ------------------------------------------------------------------ the key card
 *
 * The key self-offers only in the WORKBENCH (the payload pages above never show it), so it is
 * checked in a standalone build with a qualifying map dropped in — Miller, whose fidelity
 * borders, undercuts and tags clear the three-encodings gate without a manuscript. The three
 * promises come straight from its design (ipsissima-mcp docs/viewer.md): it appears once,
 * dismissing it moves nothing and is remembered, and the assembled key lives on under How to
 * use. The drop is dispatched as a real DataTransfer through the page's own drop handler —
 * the data path, which is what these checks are about; the drop gesture itself is the OS's.
 *
 * SHOWN ABLE TO FAIL, 3 Sep 2026: raising the encodings gate to `< 9` fails the first check
 * (the card never appears); stubbing `keyRemember` to a no-op fails the remembered-dismissal
 * check and the never-again check after it; stubbing `keyKept` to false fails the
 * kept-card-returns-folded check; stubbing `openKeyCard` to a bare return fails both doorbell
 * checks — and on its first run crashed the harness instead, which is why those two clicks
 * are guarded. A harness that has never failed is worth nothing.
 */
async function keyChecks(browser) {
  const miller = built.find(m => /miller/i.test(m.name));
  if (!miller) { check(false, "the key: a qualifying map exists", "no Miller sample built"); return; }
  const out = path.join(tmp, "key-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "the key: the standalone builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ad = fs.readFileSync(miller.argdown, "utf8");
  const srcDir = path.join(miller.root, "source");
  const srcName = fs.readdirSync(srcDir).find(f => f.endsWith(".md"));
  const src = srcName ? fs.readFileSync(path.join(srcDir, srcName), "utf8") : "";

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  // The workbench session is held to the same no-network promise as the built maps above.
  const leaks = [];
  page.on("request", r => { if (!r.url().startsWith("file:")) leaks.push(r.url()); });
  await page.goto("file://" + out);
  // A RETURNING READER, in every check that is not about the tour itself: each fresh context
  // is a first-time reader, and 450ms after any render the walkthrough greets one by taking
  // the panes over — mid-drag, on a slow runner mid-anything. That auto-start is designed
  // behaviour; these checks are about other things, so they arrive as someone who has seen
  // it. (The 5 Sep CI failures were exactly this: the tour closing the Manuscript pane
  // under the paraphrase drag, later on the runner than locally.)
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  // The walkthrough is settled and the key unseen — the exact state the offer waits for.
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
    try { localStorage.removeItem("ipsissima.key.v1"); } catch (e) { void e; }
  });
  const drop = () => page.evaluate(({ a, aName, s, sName }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([a], aName));
    if (s) dt.items.add(new File([s], sName));
    document.dispatchEvent(new DragEvent("drop",
      { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { a: ad, aName: path.basename(miller.argdown), s: src, sName: srcName || "" });

  await drop();
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  let appeared = true;
  try { await page.waitForSelector("#keycard:not([hidden])", { timeout: 4000 }); }
  catch { appeared = false; }
  check(appeared, "the key offers itself on a qualifying map, once the walkthrough is settled");

  if (appeared) {
    const rectOf = () => page.evaluate(() => {
      const n = document.querySelector(".alm-n");
      const r = n ? n.getBoundingClientRect() : null;
      return r ? [r.left, r.top, r.width, r.height].join(",") : "none";
    });
    const stored = () => page.evaluate(() => {
      try { return localStorage.getItem("ipsissima.key.v1"); } catch (e) { return null; }
    });

    // THE FOLD IS A STANDING CHOICE. Minimise folds the card to its header and records
    // "kept"; a kept card returns, folded, on the next map opened; its header opens it back
    // out; and the × retires the whole arrangement to "seen".
    await page.click("#keymin");
    const min = await page.evaluate(() => ({
      hidden: document.getElementById("keycard").hidden,
      folded: document.getElementById("keycard").classList.contains("min"),
      body: document.getElementById("keybody").hidden,
    }));
    check(!min.hidden && min.folded && min.body && await stored() === "kept",
          "minimise folds the card to its header and records the choice",
          JSON.stringify(min) + " store=" + await stored());
    await page.reload();
    await drop();
    await page.waitForSelector(".alm-n", { timeout: 20000 });
    await page.waitForSelector("#keycard:not([hidden])", { timeout: 4000 })
      .catch(() => {});
    const kept = await page.evaluate(() => ({
      hidden: document.getElementById("keycard").hidden,
      folded: document.getElementById("keycard").classList.contains("min"),
    }));
    check(!kept.hidden && kept.folded, "a kept card returns folded on the next map",
          JSON.stringify(kept));
    await page.click("#keycard header b");
    const opened = await page.evaluate(() =>
      !document.getElementById("keycard").classList.contains("min"));
    check(opened, "and its header opens it back out");

    const withCard = await rectOf();
    // FLOATS BY ITS DOCK since 27 Sep 2026: the key and study cards share one column over the
    // map's corner (#dockr), which is what is positioned; the cards stack inside it.
    const pos = await page.evaluate(() => {
      const k = document.getElementById("keycard");
      return getComputedStyle(k.closest("#dockr") || k).position;
    });
    await page.click("#keyclose");
    const dismissed = await page.evaluate(() => document.getElementById("keycard").hidden);
    check(pos === "absolute" && dismissed && await rectOf() === withCard,
          "the key floats, and one click removes it without moving anything",
          `position=${pos}`);
    check(await stored() === "seen", "the dismissal is remembered — kept retired too",
          String(await stored()));

    await page.reload();
    await drop();
    await page.waitForSelector(".alm-n", { timeout: 20000 });
    await settleFor(page, 1400);
    const again = await page.evaluate(() => document.getElementById("keycard").hidden);
    check(again === true, "and it never offers itself again");
    const inHelp = await page.evaluate(() => {
      const k = document.getElementById("helpkeypane");
      return !!(k && k.innerHTML.length > 80);
    });
    check(inHelp, "while the assembled key lives on under How to use");

    // THE PAGE'S OWN DOORBELLS (docs/PARITY-PLAN.md): a dismissed key can be refloated from
    // its help topic, and from the map's right-click menu — so the card's reopenable form is
    // not a desktop privilege. Both are driven as the reader would drive them.
    await page.click("#helpbtn");
    await page.evaluate(() => {
      const b = [...document.querySelectorAll("#helptoc button")]
        .find(x => x.textContent.trim() === "The key");
      if (b) b.click();
    });
    // Short timeouts and a guarded dismissal, so a broken doorbell is REPORTED as the two
    // failures it is rather than crashing the harness on the follow-up click — which is what
    // the openKeyCard-stub mutation did on its first run.
    await page.click("#keyfloat", { timeout: 4000 }).catch(() => {});
    let floated = await page.evaluate(() => ({
      card: !document.getElementById("keycard").hidden,
      help: document.getElementById("help").classList.contains("show"),
    }));
    check(floated.card && !floated.help,
          "the help topic's button floats a dismissed key, and closes the panel",
          JSON.stringify(floated));
    if (floated.card) await page.click("#keyclose");
    else await page.evaluate(() => {
      const h = document.getElementById("help");
      if (h) h.classList.remove("show");
    });

    await page.click(".alm-n", { button: "right" });
    await page.waitForSelector("#ctx:not([hidden])", { timeout: 4000 }).catch(() => {});
    await page.evaluate(() => {
      const b = [...document.querySelectorAll("#ctx button")]
        .find(x => x.textContent.trim() === "Show the key");
      if (b) b.click();
    });
    const viaCtx = await page.evaluate(() => !document.getElementById("keycard").hidden);
    check(viaCtx, "and so does the map's right-click menu");
  }
  check(leaks.length === 0, "the workbench session makes no network request",
        leaks.slice(0, 3).join(" | "));
  await ctx.close();
}

/* ------------------------------------------------------------------ export without a manuscript
 *
 * A reconstruction that cites no manuscript at all still draws a map, and a self-contained copy
 * of that map is still the thing somebody wants to send — but until 4 Sep 2026 the Export button
 * answered only to `msAvailable()`, so File ▸ Export did nothing on such a map, silently (found
 * on Betz's censorship example, whose `source:` fields are the Argdown guide's labels, not
 * files). The fixture is synthetic for the same reason the private corpus is private. What is
 * promised: the button shows, the page export is live, the bundle entry is disabled with its
 * remedy rather than absent, and the exported page renders on its own.
 *
 * SHOWN ABLE TO FAIL, 4 Sep 2026: reverting the gate to its old `msAvailable()`-only form fails
 * the button check (and the two after it, guardedly); hard-coding the menu's `bundleable` to
 * true fails the disabled-entry check. The download is driven with `showSaveFilePicker` removed,
 * so `saveBlob` takes the <a download> route a headless browser can witness.
 */
const NO_MS_FIXTURE = [
  "===", "title: A map with no manuscript", "===", "",
  "[Alpha]: The first claim, standing on its own without any manuscript behind it.", "",
  "<One>: An argument for Alpha.", "",
  "(1) The first premise of the only argument here.",
  "(2) If the first premise holds, Alpha holds.",
  "----",
  "(3) [Alpha]", "",
].join("\n");

async function exportChecks(browser) {
  const out = path.join(tmp, "export-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "export: the standalone builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(String(e.message || e)));
  await page.goto("file://" + out);
  // A RETURNING READER, in every check that is not about the tour itself: each fresh context
  // is a first-time reader, and 450ms after any render the walkthrough greets one by taking
  // the panes over — mid-drag, on a slow runner mid-anything. That auto-start is designed
  // behaviour; these checks are about other things, so they arrive as someone who has seen
  // it. (The 5 Sep CI failures were exactly this: the tour closing the Manuscript pane
  // under the paraphrase drag, later on the runner than locally.)
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
    try { localStorage.setItem("ipsissima.key.v1", JSON.stringify({ state: "seen" })); } catch (e) { void e; }
    delete window.showSaveFilePicker;
  });
  await page.evaluate(text => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], "no-manuscript.argdown"));
    document.dispatchEvent(new DragEvent("drop",
      { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, NO_MS_FIXTURE);
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  const nodesHere = await page.evaluate(() => document.querySelectorAll(".alm-n").length);

  const offered = await page.evaluate(() => !document.getElementById("expbtn").hidden);
  check(offered, "a map with no manuscript still offers Export");

  if (offered) {
    // The desktop menu's own gesture: a JS click on the button, seen or not.
    await page.evaluate(() => document.getElementById("expbtn").click());
    await page.waitForSelector("#ctx:not([hidden])", { timeout: 4000 }).catch(() => {});
    const entries = await page.evaluate(() =>
      [...document.querySelectorAll("#ctx button")].map(b =>
        ({ text: b.textContent, disabled: b.disabled })));
    const pageEntry = entries.find(e => /web page/i.test(e.text));
    const bundleEntry = entries.find(e => /\.argdown/i.test(e.text));
    check(!!pageEntry && !pageEntry.disabled, "its menu offers the page export, live",
          JSON.stringify(entries).slice(0, 200));
    check(!!bundleEntry && bundleEntry.disabled && /open the folder/i.test(bundleEntry.text),
          "while the bundle entry is disabled with its remedy, not absent",
          JSON.stringify(bundleEntry));

    if (pageEntry && !pageEntry.disabled) {
      const dl = page.waitForEvent("download", { timeout: 15000 }).catch(() => null);
      await page.click("#ctx button:not([disabled])");
      const got = await dl;
      check(!!got, "clicking it produces the file", "no download arrived");
      if (got) {
        const saved = path.join(tmp, "no-manuscript-export.html");
        await got.saveAs(saved);
        const p2 = await ctx.newPage();
        const errs2 = [];
        p2.on("pageerror", e => errs2.push(String(e.message || e)));
        await p2.goto("file://" + saved);
        let nodesThere = 0;
        try {
          await p2.waitForSelector(".alm-n", { timeout: 20000 });
          nodesThere = await p2.evaluate(() => document.querySelectorAll(".alm-n").length);
        } catch (e) { void e; }
        check(nodesThere === nodesHere && errs2.length === 0,
              "and the exported page renders the same map on its own",
              `nodes ${nodesThere}/${nodesHere} errors=${errs2.join(" | ")}`);
      }
    }

    // THE MAP'S OWN DOOR (4 Sep 2026): the Notes tab hides on a map with no marks, so the
    // browser page reaches Export from the right-click menu instead — and the export menu
    // stays where the reader right-clicked rather than leaping to the hidden button's corner.
    // SHOWN ABLE TO FAIL: dropping the entry's `$("expbtn").click()` fails the opens-check
    // (and the stays-put check after it, guardedly); dropping its `ctxPlace(...)` re-place
    // sends the menu to the clamped corner and fails the stays-put check alone.
    await page.click(".alm-n", { button: "right" });
    await page.waitForSelector("#ctx:not([hidden])", { timeout: 4000 }).catch(() => {});
    const before = await page.evaluate(() => {
      const c = document.getElementById("ctx");
      const b = [...c.querySelectorAll("button")].find(x => /^Export…$/.test(x.textContent));
      const pos = { left: c.style.left, top: c.style.top, entry: !!b };
      if (b) b.click();
      return pos;
    });
    const after = await page.evaluate(() => {
      const c = document.getElementById("ctx");
      return { open: !c.hidden,
               title: (c.querySelector(".ctxhead") || {}).textContent || "",
               page: [...c.querySelectorAll("button")].some(x => /web page/i.test(x.textContent)),
               left: c.style.left, top: c.style.top };
    });
    check(before.entry && after.open && after.title === "Export" && after.page,
          "the map's right-click menu opens the export menu",
          JSON.stringify({ before, after }).slice(0, 200));
    if (before.entry && after.open)
      check(after.left === before.left && after.top === before.top,
            "which stays where the reader right-clicked",
            `${before.left},${before.top} -> ${after.left},${after.top}`);
    await page.keyboard.press("Escape").catch(() => {});
  }
  check(pageErrors.length === 0, "the export session raises no error", pageErrors.join(" | "));
  await ctx.close();
}

/* ------------------------------------------------------------------ a phone's screen
 *
 * Reported from Android (Chrome and Firefox both, 4 Sep 2026): pinch-to-zoom did nothing —
 * touch-action:none suppressed the browser's zoom and the map had only written the wheel's —
 * and the footer plus the map bar spent a tenth of a small screen on chrome. What is promised
 * now: a pinch zooms the map both ways, driven here as the REAL gesture through CDP's touch
 * synthesis rather than as dispatched events; the footer yields its rows at phone width, its
 * facts recallable in the Help statistics; and the bar folds to a chip whose choice is
 * remembered. SHOWN ABLE TO FAIL, 4 Sep 2026: stubbing the pinch pointermove fails both zoom
 * checks; dropping the footer's media rule fails the footer check; dropping the template's
 * barFolded wiring fails the remembered-fold check.
 */
async function mobileChecks(browser) {
  const miller = built.find(m => /miller/i.test(m.name));
  if (!miller) { check(false, "mobile: a manuscript map exists", "no Miller sample built"); return; }
  const ctx = await browser.newContext({
    viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(String(e.message || e)));
  await page.goto("file://" + miller.html);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
    try { localStorage.setItem("ipsissima.key.v1", JSON.stringify({ state: "seen" })); } catch (e) { void e; }
    try { localStorage.removeItem("ipsissima.mapbar.v1"); } catch (e) { void e; }
  });
  await page.reload();
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  await settleFor(page, 600);

  check(await page.evaluate(() =>
          getComputedStyle(document.getElementById("stats").closest("footer")).display === "none"),
        "the footer yields its rows at phone width");
  check(await page.evaluate(() =>
          /exposition: /.test(document.getElementById("helpstats").textContent)),
        "while its exposition verdict is recallable in the Help statistics");

  const scaleOf = () => page.evaluate(() => {
    const m = /scale\(([\d.]+)\)/.exec(
      document.querySelector(".alm-viewport").style.transform || "");
    return m ? +m[1] : null;
  });
  const k0 = await scaleOf();
  const cdp = await ctx.newCDPSession(page);
  // gestureSourceType is forced to "touch": left to the platform default, headless Chromium
  // synthesizes ctrl+wheel instead, and the check then exercises the WHEEL handler — which is
  // exactly what its first mutation run proved, by passing with the pinch handler stubbed.
  await cdp.send("Input.synthesizePinchGesture",
    { x: 187, y: 380, scaleFactor: 2.0, relativeSpeed: 300, gestureSourceType: "touch" });
  await settleFor(page, 300);
  const k1 = await scaleOf();
  await cdp.send("Input.synthesizePinchGesture",
    { x: 187, y: 380, scaleFactor: 0.5, relativeSpeed: 300, gestureSourceType: "touch" });
  await settleFor(page, 300);
  const k2 = await scaleOf();
  check(k0 != null && k1 != null && k1 > k0 * 1.15, "a pinch spread zooms the map in",
        `k ${k0} -> ${k1}`);
  check(k2 != null && k1 != null && k2 < k1 * 0.85, "and a pinch closed zooms it back out",
        `k ${k1} -> ${k2}`);

  const barState = () => page.evaluate(() => ({
    bar: !document.querySelector(".alm-bar").hidden,
    chip: !document.querySelector(".alm-barchip").hidden,
    store: (() => { try { return localStorage.getItem("ipsissima.mapbar.v1"); }
                    catch (e) { return null; } })(),
  }));
  await page.tap(".alm-barfold").catch(() => {});
  const folded = await barState();
  check(!folded.bar && folded.chip && folded.store === "folded",
        "the bar folds to a chip and the choice is recorded", JSON.stringify(folded));
  await page.reload();
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  await settleFor(page, 400);
  const kept = await barState();
  check(!kept.bar && kept.chip, "a folded bar stays folded on the next load",
        JSON.stringify(kept));
  await page.tap(".alm-barchip").catch(() => {});
  const back = await barState();
  check(back.bar && !back.chip && back.store === "open",
        "and the chip brings it back, recorded too", JSON.stringify(back));

  check(pageErrors.length === 0, "the phone session raises no error", pageErrors.join(" | "));
  await ctx.close();
}

/* AN ARGUMENT'S STEPS ON A PHONE (27 Nov 2026). Three faults, all found at 375px on every sample:
 * the card was bounded at 95vw inside a scrim padded 2rem a side, so it ran off the right edge
 * with "Deny the conclusion" and the close button; the header set the title a word to a line
 * beside buttons that did not fit; and the compact view divided its two columns out of whatever
 * width there was -- 139px boxes for one step, 79px for Miller's route to the order -- so names
 * spilled out of their boxes and the panel scrolled sideways. Every argument drawn on the opening
 * map is opened, in both views. Mutations: put back the 95vw bounds, the auto grid track and the
 * 2rem phone margin together (the card and the close button leave the screen -- any one of the
 * three alone is enough to hold the card on a phone); drop the EXPL_COLMIN fallback in `explCompact` (text
 * leaves its box, the panel scrolls sideways); drop the phone header rules (the title is squeezed).
 * A phone opens a map a rung lower to keep it readable, and draws few arguments; so each sample
 * is opened at desktop width with its sections open, each argument's steps are put up there, and
 * the window is then narrowed to a phone's before the views are drawn and measured -- the reader
 * who turns a tablet or narrows a window, and the same panel a phone gets. */
async function phonePanelChecks(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const bad = [];
  let seen = 0;
  for (const m of built) {
    await page.goto("file://" + m.html);
    await page.evaluate(() => {
      try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
      try { localStorage.setItem("ipsissima.key.v1", JSON.stringify({ state: "seen" })); } catch (e) { void e; }
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    await page.waitForSelector(".alm-n", { timeout: 20000 });
    await settleFor(page, 300);
    if (await clickBarButton(page, "Open")) await settleFor(page, 900);
    seen += await phonePanelsOf(page, bad);
  }
  check(seen >= 10 && bad.length === 0,
        `phone: every argument's steps fit the screen, in both views`,
        `${seen} panels; ` + bad.slice(0, 6).join(" | "));
  console.log(`  phone panels: ${seen} opened`);
  await ctx.close();
}

async function phonePanelsOf(page, bad) {
  const n = Math.min(12, await page.evaluate(() => document.querySelectorAll(".alm-explode").length));
  let seen = 0;
  for (let i = 0; i < n; i++) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await settleFor(page, 150);
    const up = await page.evaluate(i => {
      const c = document.querySelectorAll(".alm-explode")[i];
      if (!c) return false;
      c.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return !document.getElementById("expl").hidden;
    }, i);
    if (!up) continue;
    await page.setViewportSize({ width: 375, height: 812 });
    for (const mode of ["stair", "compact"]) {
      const found = await page.evaluate(async ([i, mode]) => {
        const out = [];
        document.getElementById(mode === "compact" ? "xmcompact" : "xmstair").click();
        await new Promise(r => setTimeout(r, 120));
        const W = innerWidth;
        const card = document.querySelector("#expl .card").getBoundingClientRect();
        if (card.left < 0 || card.right > W + 0.5)
          out.push(`the card lies off the screen (${Math.round(card.left)}–${Math.round(card.right)})`);
        for (const id of ["explclose", "xdeny"]) {
          const r = document.getElementById(id).getBoundingClientRect();
          if (r.left < 0 || r.right > W + 0.5) out.push(`#${id} is off the screen`);
        }
        const hdr = document.querySelector("#expl header");
        if (hdr.scrollWidth > hdr.clientWidth + 1) out.push("the header overflows");
        // The title keeps a line of its own: squeezed beside the buttons it was set a word a line.
        const tw = document.getElementById("explhead").getBoundingClientRect().width;
        if (tw < hdr.clientWidth * 0.6) out.push(`the title is squeezed to ${Math.round(tw)}px`);
        const body = document.getElementById("explbody");
        if (body.scrollWidth > body.clientWidth + 1) out.push("the panel scrolls sideways");
        const boxes = [...body.querySelectorAll(".xstep,.xconcl")];
        const rs = boxes.map(b => b.getBoundingClientRect());
        boxes.forEach((b, k) => {
          for (const t of b.querySelectorAll("h4, .xline > span, .xrule")) {
            const r = t.getBoundingClientRect();
            if (r.right > rs[k].right + 1 || r.left < rs[k].left - 1) {
              out.push(`text leaves its box: "${t.textContent.slice(0, 40)}"`); break;
            }
          }
          for (let j = k + 1; j < rs.length; j++) {
            const a = rs[k], c = rs[j];
            if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 1 &&
                Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 1)
              out.push("two boxes overlap");
          }
        });
        return { head: document.getElementById("explhead").textContent, out };
      }, [i, mode]);
      if (!found) continue;
      seen++;
      const inv = await page.evaluate(PANEL_INVARIANTS);
      for (const f of found.out) bad.push(`${found.head} [${mode}]: ${f}`);
      for (const f of inv) bad.push(`${found.head} [${mode}]: ${f.rule} (${f.detail})`);
    }
    await page.evaluate(() => document.getElementById("explclose").click());
  }
  return seen;
}

/* ------------------------------------------------------------------ main */

// Built in every part: the feature checks look for particular samples among them (Miller, Tooming).
const maps = corpus();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ips-qa-"));
const t0 = Date.now();

console.log(`building ${maps.length} viewers`);
const built = [];
for (const m of maps) {
  const out = path.join(tmp, m.name + ".html");
  try {
    execFileSync("node", [BUILDER, m.argdown, "-o", out, "--source-root", m.root], { stdio: "pipe" });
    built.push({ ...m, html: out });
  } catch (e) {
    check(false, `${m.name}: the viewer builds`, String(e.message || e).slice(0, 200));
  }
}
const tBuild = Date.now() - t0;

const browser = await chromium.launch();
let panels = 0;
for (const scheme of SCHEMES) {
  const ctx = await browser.newContext({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message || e)));
  // THE FLATTEST PROMISE IN THE README, asserted at runtime rather than by grep: the page
  // "makes no network request of any kind, ever, under any circumstances". A real browser
  // records every request a session attempts, so a whole driven session — folds, panels,
  // filters, exports — is held to leaving nothing but file: requests. This is the promises
  // lint's first row (docs/values/AUTOMATION.md 4.1), living here because it needs the
  // browser. SHOWN ABLE TO FAIL, 3 Sep 2026: an in-page fetch("https://example.com/x")
  // lands in `leaks` and fails the map it ran on.
  const leaks = [];
  page.on("request", r => { if (!r.url().startsWith("file:")) leaks.push(r.url()); });
  for (const m of built) {
    errors.length = 0;
    leaks.length = 0;
    await page.goto("file://" + m.html);
    await settle(page);
    await dismissWalkthrough(page);

    // THREE STATES, all of them things a reader does with the bar. Deliberately not the whole
    // fold space: that is `test_fold_invariants.mjs`'s job and it does it far more cheaply
    // without a browser. What is wanted here is a few real pictures, painted.
    await runState(page, m.name, "opening", scheme);

    if (await clickBarButton(page, "Open")) {
      await settleFor(page, 900);
      await runState(page, m.name, "sections open", scheme);
      panels += await runPanel(page, m.name, scheme);

      // ONCE, on the first map that can host it: prove every invariant can fail.
      // Once per run: in the light part when the suite is split, never again in the dark one.
      if (SELFTEST && !didSelftest && PART !== "dark") {
        didSelftest = true;
        await selftest(page, "map", INVARIANTS);
        if (await openPanel(page)) await selftest(page, "panel", PANEL_INVARIANTS);
        await page.evaluate(() => {
          const x = document.getElementById("explclose"); if (x) x.click();
        });
        await page.reload(); await settle(page); await dismissWalkthrough(page);
      }
    }
    await foldByHeader(page, m.name, scheme);

    await facetFilter(page, m.name, scheme);

    if (await clickBarButton(page, "Full")) {
      await settleFor(page, 900);
      await runState(page, m.name, "claims full", scheme);
    }

    // A PAGE THAT THREW IS NOT A PAGE THAT PASSED, however green its geometry.
    check(errors.length === 0, `${m.name} raises no error [${scheme}]`, errors.join(" | "));
    check(leaks.length === 0, `${m.name} makes no network request [${scheme}]`,
          leaks.slice(0, 3).join(" | "));
  }
  await ctx.close();
}
/* ---------------------------------------------------------- the text's provenance chip */
/* A map may declare that the text it reads was machine-generated (front matter
 * `text-provenance: generated`), and the reader must meet that declaration beside the
 * title — a checked-quotation border otherwise lends the manuscript the look of an
 * authored source (docs/values/SECOND-THOUGHTS.md). Driven as a reader would drive it:
 * two real drops, one declaring and one not, because a chip that never hides is as wrong
 * as one that never shows. */
async function genTextChecks(browser) {
  const out = path.join(tmp, "gentext-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "text-provenance: the standalone builds", String(e.message || e).slice(0, 200));
    return;
  }
  const declared = [
    "===",
    "title: A generated-text reading",
    "text-provenance: generated",
    "===",
    "",
    "[a]: A claim.",
    "    + [b]: Its reason.",
    ""
  ].join("\n");
  const plain = declared.split("\n").filter(l => !/^text-provenance/.test(l)).join("\n");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  // A RETURNING READER, in every check that is not about the tour itself: each fresh context
  // is a first-time reader, and 450ms after any render the walkthrough greets one by taking
  // the panes over — mid-drag, on a slow runner mid-anything. That auto-start is designed
  // behaviour; these checks are about other things, so they arrive as someone who has seen
  // it. (The 5 Sep CI failures were exactly this: the tour closing the Manuscript pane
  // under the paraphrase drag, later on the runner than locally.)
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  const drop = (text, name) => page.evaluate(({ t, n }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([t], n));
    document.dispatchEvent(new DragEvent("drop",
      { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { t: text, n: name });
  await drop(declared, "gen.argdown");
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "gen.argdown", { timeout: 20000 });
  const shown = await page.evaluate(() => {
    const c = document.getElementById("gentext");
    return { hidden: c.hidden, text: c.textContent };
  });
  check(!shown.hidden && shown.text === "AI-written text",
        "a declared text-provenance shows beside the title", JSON.stringify(shown));
  await drop(plain, "plain.argdown");
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "plain.argdown", { timeout: 20000 });
  const gone = await page.evaluate(() => document.getElementById("gentext").hidden);
  check(gone === true, "and an undeclared one shows nothing", String(gone));

  /* THE MAP'S OWN PROVENANCE, beside the text's (Formation T3, ruled 14 Sep 2026): a
   * machine-written map with no recorded pass says so; a recorded pass says a person looked
   * — and no more than that, because the ruling bounds the reassurance a pass may claim. And
   * the one-reading chip (Formation T4): declared cruxes are counted, a map declaring none
   * shows nothing. Driven by the same real drops. */
  const generated = [
    "===",
    "title: A machine-written reading",
    "reconstruction:",
    "    generated: true",
    "===",
    "",
    "[a]: A claim.",
    "    + [b]: Its reason.",
    ""
  ].join("\n");
  await drop(generated, "machine.argdown");
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "machine.argdown", { timeout: 20000 });
  const machine = await page.evaluate(() => {
    const c = document.getElementById("mapprov");
    return { hidden: c.hidden, text: c.textContent,
             crux: document.getElementById("cruxchip").hidden };
  });
  check(!machine.hidden && machine.text === "machine-written map",
        "a generated map without a pass declares itself", JSON.stringify(machine));
  check(machine.crux === true, "and no declared crux shows no reading chip",
        String(machine.crux));

  const reviewed = [
    "===",
    "title: A read map",
    "defaults:",
    "    reviewed: \"2026-09-14\"",
    "===",
    "",
    "[a]: A claim. #crux {note: \"Follows one live reading; another is named here.\"}",
    "    + [b]: Its reason.",
    ""
  ].join("\n");
  await drop(reviewed, "reviewed.argdown");
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "reviewed.argdown", { timeout: 20000 });
  const read = await page.evaluate(() => ({
    prov: document.getElementById("mapprov").textContent,
    provTitle: document.getElementById("mapprov").title,
    crux: document.getElementById("cruxchip").textContent,
    cruxHidden: document.getElementById("cruxchip").hidden
  }));
  check(read.prov === "map read by a person",
        "a recorded pass declares that a person looked", JSON.stringify(read));
  check(/limited reassurance/.test(read.provTitle),
        "and its hover claims no more than the ruling allows", read.provTitle.slice(0, 80));
  check(!read.cruxHidden && read.crux === "one reading · 1 crux",
        "one declared crux shows the one-reading chip", JSON.stringify(read));

  await drop(plain, "plain2.argdown");
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "plain2.argdown", { timeout: 20000 });
  const silent = await page.evaluate(() => ({
    prov: document.getElementById("mapprov").hidden,
    crux: document.getElementById("cruxchip").hidden
  }));
  check(silent.prov === true && silent.crux === true,
        "a map declaring neither says nothing", JSON.stringify(silent));

  /* THE CORNER IN THE MECHANISM VIEW (19 Nov 2026, Wilson 2023): the provenance chip (and the question
   * chip and Abstract) are pinned over the pane's top-left corner, and covered the drawing's top line,
   * "in sequence, left to right" and what the levels are. The drawing must start below them. */
  const chainText = fs.readFileSync(path.join(HERE, "..", "ipsissima-mcp", "tests", "mechanism", "chain.argdown"), "utf8")
    .replace(/^===\n/, "===\nreconstruction:\n    generated: true\n");
  await drop(chainText, "chainmw.argdown");
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "chainmw.argdown", { timeout: 20000 });
  await page.click("#mechbtn");
  await settleFor(page, 800);
  const corner = await page.evaluate(() => {
    const o = document.getElementById("abs");
    const tops = [...document.querySelectorAll("#mech svg text")].map(t => t.getBoundingClientRect())
      .filter(r => r.width > 0 && r.left < (o.hidden ? 0 : o.getBoundingClientRect().right));
    return { shown: !o.hidden, bottom: o.hidden ? 0 : o.getBoundingClientRect().bottom,
             first: tops.length ? Math.min(...tops.map(r => r.top)) : null };
  });
  check(corner.shown && corner.first != null && corner.first >= corner.bottom,
        "mechanism view: the drawing's top line starts below the corner's chips", JSON.stringify(corner));
  await ctx.close();
}

/* ------------------------------------------------------------ the go-to-source gesture */
/* The two-promises doctrine (docs/NAVIGATION.md): the go-to gesture opens the Manuscript
 * where there is one, and on a map that reads no text it says so instead of demanding a
 * folder that never existed. Driven by real double-clicks on the painted node, because a
 * synthetic event would skip the path under test. */
async function navChecks(browser) {
  const miller = built.find(m => /miller/i.test(m.name));
  const out = path.join(tmp, "nav-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "nav: the standalone builds", String(e.message || e).slice(0, 200));
    return;
  }
  const sourceless = [
    "[a]: A claim of a debate map.",
    "    + [b]: Its reason.",
    ""
  ].join("\n");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  // A RETURNING READER, in every check that is not about the tour itself: each fresh context
  // is a first-time reader, and 450ms after any render the walkthrough greets one by taking
  // the panes over — mid-drag, on a slow runner mid-anything. That auto-start is designed
  // behaviour; these checks are about other things, so they arrive as someone who has seen
  // it. (The 5 Sep CI failures were exactly this: the tour closing the Manuscript pane
  // under the paraphrase drag, later on the runner than locally.)
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  const drop = (files) => page.evaluate((fl) => {
    const dt = new DataTransfer();
    for (const f of fl) dt.items.add(new File([f.t], f.n));
    document.dispatchEvent(new DragEvent("drop",
      { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, files);

  await drop([{ t: sourceless, n: "debate.argdown" }]);
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "debate.argdown", { timeout: 20000 });
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  const box = await page.locator(".alm-n").first().boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const said = await page.evaluate(() => ({
    shown: document.getElementById("err").classList.contains("show"),
    text: document.getElementById("errmsg").textContent,
    ms: document.getElementById("ms").hidden
  }));
  check(said.shown && /reads no text/.test(said.text) && said.ms,
        "on a sourceless map the go-to gesture says so, and summons nothing",
        JSON.stringify(said));

  if (miller) {
    const ad = fs.readFileSync(miller.argdown, "utf8");
    const srcDir = path.join(miller.root, "source");
    const srcName = fs.readdirSync(srcDir).find(f => f.endsWith(".md"));
    const src = fs.readFileSync(path.join(srcDir, srcName), "utf8");
    await drop([{ t: ad, n: path.basename(miller.argdown) }, { t: src, n: srcName }]);
    await page.waitForFunction((want) =>
      document.getElementById("fname").dataset.file === want,
      path.basename(miller.argdown), { timeout: 20000 });
    await page.waitForSelector(".alm-n", { timeout: 20000 });
    const before = await page.evaluate(() => document.getElementById("ms").hidden);
    const b2 = await page.locator(".alm-n").first().boundingBox();
    await page.mouse.dblclick(b2.x + b2.width / 2, b2.y + b2.height / 2);
    const after = await page.evaluate(() => document.getElementById("ms").hidden);
    check(before === true && after === false,
          "on a reading it opens the Manuscript, which is the thing asked for",
          `before=${before} after=${after}`);

    /* OPENING ANOTHER FILE PUTS AWAY WHAT WAS UP OVER THE OLD ONE (27 Nov 2026): an argument's
     * steps were left on screen over the new file's map. Mutation: drop the explHide() line
     * from render(). */
    const up = await openPanel(page);
    const shown = await page.evaluate(() => !document.getElementById("expl").hidden);
    await drop([{ t: sourceless, n: "debate.argdown" }]);
    await page.waitForFunction(() =>
      document.getElementById("fname").dataset.file === "debate.argdown", { timeout: 20000 });
    await page.waitForSelector(".alm-n", { timeout: 20000 });
    const still = await page.evaluate(() => !document.getElementById("expl").hidden);
    check(up && shown && !still,
          "opening another file puts away the argument's steps that were up over the last one",
          `opened=${up} shown=${shown} still up after=${still}`);
  } else {
    check(false, "nav: a qualifying reading exists", "no Miller sample built");
  }
  await ctx.close();
}

/* ------------------------------------------------------------------ title completion */
/* Reuse of a defined title is how Argdown expresses structure, and the editor now offers the
 * titles the last good parse knows when `[` is typed. Driven as a writer would drive it:
 * start a reconstruction from the cold panel, click into the editor, type — and the list
 * that appears must contain a title the skeleton defines. */
async function editorChecks(browser) {
  const out = path.join(tmp, "editor-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "--editor", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "completion: the editor build builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  // A RETURNING READER, in every check that is not about the tour itself: each fresh context
  // is a first-time reader, and 450ms after any render the walkthrough greets one by taking
  // the panes over — mid-drag, on a slow runner mid-anything. That auto-start is designed
  // behaviour; these checks are about other things, so they arrive as someone who has seen
  // it. (The 5 Sep CI failures were exactly this: the tour closing the Manuscript pane
  // under the paraphrase drag, later on the runner than locally.)
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.click("#picknew");
  await page.waitForSelector(".cm-content", { timeout: 20000 });
  // SETUP BY API, BEHAVIOUR BY KEYBOARD: the caret is placed at the document's end through
  // the editor's own published handle (Ctrl+End is not a macOS binding, and a click lands
  // wherever the skeleton happens to wrap), and everything under test — the typing, the
  // auto-close, the completion — is real keys.
  await page.evaluate(() => {
    const ed = window.__ARGDOWN_EDITOR__;
    ed.view.dispatch({ selection: { anchor: ed.view.state.doc.length },
                       scrollIntoView: true });
    ed.view.contentDOM.focus();
  });
  await page.keyboard.press("Enter");
  await page.keyboard.type("+ [", { delay: 40 });
  let offered = [];
  try {
    await page.waitForSelector(".cm-tooltip-autocomplete", { timeout: 4000 });
    offered = await page.evaluate(() =>
      [...document.querySelectorAll(".cm-tooltip-autocomplete .cm-completionLabel")]
        .map(e => e.textContent));
  } catch { /* asserted below */ }
  check(offered.includes("main-claim"),
        "typing [ offers the titles the map defines",
        "offered: " + (offered.join(", ") || "nothing"));
  // And the bracket auto-closed around the caret while the list was up.
  const around = await page.evaluate(() => {
    const s = window.__ARGDOWN_EDITOR__.view.state;
    const p = s.selection.main.head;
    return s.doc.sliceString(Math.max(0, p - 1), p + 1);
  });
  check(around === "[]", "and the [ closed itself behind the caret", JSON.stringify(around));
  await ctx.close();
}

/* THE MECHANISM VOCABULARY WHERE IT IS WRITTEN (NOTES-integration.md §3, 10 Oct 2026). Driven as a
 * writer meets it, with real keys: a step's key misspelt by one keystroke is marked on the key with
 * what it may have meant; typing a state id after `to:` offers the declared states with their
 * labels; under each step a line says in words what it means, and the "↳ steps" button takes it
 * away and brings it back. Setup (loading the planted chain) is by API; the behaviour is keys. */
async function mechanismEditorChecks(browser) {
  const out = path.join(tmp, "editor-standalone.html");
  if (!fs.existsSync(out)) { check(false, "mechanism editor: the editor build exists", out); return; }
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  await page.evaluate(() => { try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; } });
  await page.click("#picknew");
  await page.waitForSelector(".cm-content", { timeout: 20000 });
  const chain = fs.readFileSync(path.join(HERE, "..", "ipsissima-mcp", "tests", "mechanism", "chain.argdown"), "utf8");
  await page.evaluate(t => window.__ARGDOWN_EDITOR__.loadText(t), chain);
  await page.waitForFunction(() => window.__ARGDOWN_EDITOR__.readbackCount() > 0, null, { timeout: 8000 }).catch(() => {});
  const said = await page.evaluate(() => [...document.querySelectorAll(".cm-ad-readback")].map(e => e.textContent));
  // "argued for": the claim stating it has support in the map; the next step's claim has none.
  check(/“Community order given” raises “Stays in work” · argued for/.test(said.join(" | ")) && /“Stays in work” raises “Reintegrates” · asserted/.test(said.join(" | ")),
        "mechanism editor: under a step, what it says in words", said.slice(0, 2).join(" | ") || "no readback");
  // One keystroke: `sign` becomes `sgn` (Delete after the s).
  await page.evaluate(() => {
    const ed = window.__ARGDOWN_EDITOR__, t = ed.getText();
    const p = t.indexOf("to: work, sign") + "to: work, s".length;
    ed.view.dispatch({ selection: { anchor: p }, scrollIntoView: true });
    ed.view.contentDOM.focus();
  });
  await page.keyboard.press("Delete");
  let marked = [];
  try {
    await page.waitForFunction(() => [...document.querySelectorAll(".cm-lintRange-warning")].some(e => e.textContent === "sgn"), null, { timeout: 5000 });
    marked = await page.evaluate(() => [...document.querySelectorAll(".cm-lintRange-warning")].map(e => e.textContent));
  } catch { /* asserted below */ }
  check(marked.includes("sgn"), "mechanism editor: a misspelt key is marked where it was typed", "marked: " + (marked.join(", ") || "nothing"));
  const linkSaid = await page.evaluate(() => [...document.querySelectorAll(".cm-ad-readback")].map(e => e.textContent).join(" | "));
  check(/“Community order given” → “Stays in work”: link/.test(linkSaid),
        "mechanism editor: and the readback says what the step now means (a link with no sign)", linkSaid.slice(0, 200));
  // Typing a state id: replace `reint` after `to:` with `re`, and the declared states are offered.
  await page.evaluate(() => {
    const ed = window.__ARGDOWN_EDITOR__, t = ed.getText();
    const p = t.indexOf("from: work, to: reint") + "from: work, to: ".length;
    ed.view.dispatch({ selection: { anchor: p, head: p + 5 } });
    ed.view.contentDOM.focus();
  });
  const typedOver = await page.evaluate(() => {
    const t = window.__ARGDOWN_EDITOR__.getText(), p = t.indexOf("from: work, to: reint") + "from: work, to: ".length;
    return t.slice(0, p) + "re" + t.slice(p + 5);
  });
  await page.keyboard.type("re", { delay: 40 });
  /* TYPING ON A STEP LINE CHANGES ONLY WHAT WAS TYPED (2 Dec 2026). With the readback hung off the
   * line's end, @codemirror/view 6.44 took the newline after it as well, joining the step to the
   * next line. Mutation: anchor the readback at `line.to`, side 1, again. */
  const typedNow = await page.evaluate(() => window.__ARGDOWN_EDITOR__.getText());
  check(typedNow === typedOver, "mechanism editor: typing on a step line under its readback changes only what was typed",
        typedNow.split("\n").length + " lines, expected " + typedOver.split("\n").length);
  let offered = [];
  try {
    await page.waitForSelector(".cm-tooltip-autocomplete", { timeout: 4000 });
    offered = await page.evaluate(() => [...document.querySelectorAll(".cm-tooltip-autocomplete li")].map(e => e.textContent));
  } catch { /* asserted below */ }
  check(offered.some(x => /reint/.test(x) && /Reintegrates/.test(x)) && offered.some(x => /reoff/.test(x)),
        "mechanism editor: after to:, the declared states with their labels", "offered: " + (offered.join(" | ") || "nothing"));
  await page.keyboard.press("Escape");
  const btn = page.locator("#adsaid");
  check(await btn.isVisible(), "mechanism editor: the steps-in-words button shows on a map with steps");
  await btn.click();
  const off = await page.evaluate(() => window.__ARGDOWN_EDITOR__.readbackCount());
  await btn.click();
  await settleFor(page, 300);
  const on = await page.evaluate(() => window.__ARGDOWN_EDITOR__.readbackCount());
  check(off === 0 && on > 0, "mechanism editor: the button takes the readback away and brings it back", JSON.stringify({ off, on }));
  await ctx.close();
}

/* A BRIDGE'S NAME OPENS ITS STEPS (10 Oct 2026; NOTES-integration.md, Proposal A). On the planted
 * bridges map, a real click on "cause → effect" in the Reasons map opens a panel with the two steps
 * its premises state, drawn by the Mechanism view's own renderer (two arrows, the T-bar for
 * "lowers"), and the scheme's questions with what the map records; "Open in the Mechanism view"
 * switches arrangement with the bridge's first step selected. */
async function bridgePanelChecks(browser) {
  const out = path.join(tmp, "editor-standalone.html");
  if (!fs.existsSync(out)) { check(false, "bridge panel: the editor build exists", out); return; }
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  await page.evaluate(() => { try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; } });
  await page.click("#picknew");
  await page.waitForSelector(".cm-content", { timeout: 20000 });
  const text = fs.readFileSync(path.join(HERE, "..", "ipsissima-mcp", "tests", "mechanism", "bridges.argdown"), "utf8");
  await page.evaluate(t => window.__ARGDOWN_EDITOR__.loadText(t), text);
  await page.waitForFunction(() => document.querySelectorAll("#map .alm-bridge-hit").length >= 3, null, { timeout: 10000 }).catch(() => {});
  // The map alone, as a reader would look at it: beside the Argdown pane the bridge sat under it.
  await page.click('button[data-close="argdown"]');
  await settleFor(page, 600);
  const hit = page.locator("#map .alm-bridge-hit", { hasText: "cause → effect" }).first();
  let opened = false;
  try { await hit.scrollIntoViewIfNeeded(); await hit.click({ timeout: 5000 }); opened = await page.locator("#brf").isVisible(); } catch { /* asserted below */ }
  check(opened, "bridge panel: clicking a bridge's scheme name opens its steps");
  if (!opened) { await ctx.close(); return; }
  const got = await page.evaluate(() => ({
    head: document.getElementById("brfhead").textContent,
    arrows: document.querySelectorAll("#brffig svg g[data-edge]:not(.chip)").length,
    tbar: !!document.querySelector('#brffig svg path[marker-end*="tbar"]'),
    qs: [...document.querySelectorAll("#brfqs > li")].map(li => li.dataset.status)
  }));
  check(/From cause to effect/.test(got.head) && /The curfew costs trust/.test(got.head), "bridge panel: it names the scheme and the argument", got.head);
  check(got.arrows === 2 && got.tbar, "bridge panel: the premises' two steps, drawn as the Mechanism view draws them", JSON.stringify(got));
  check(JSON.stringify(got.qs) === JSON.stringify(["recorded", "none"]),
        "bridge panel: what the map records on each question, and where it records nothing", JSON.stringify(got.qs));
  await page.click("#brffoot button");
  await settleFor(page, 400);
  const there = await page.evaluate(() => ({ mech: !document.getElementById("mech").hidden, brf: document.getElementById("brf").hidden,
    side: (document.querySelector("#mech .amech-side") || {}).textContent || "" }));
  check(there.mech && there.brf && /The curfew breeds resentment/.test(there.side),
        "bridge panel: Open in the Mechanism view lands on the bridge's first step", JSON.stringify(there).slice(0, 200));
  // A FIGURE'S MARKERS ARE ITS OWN. Open the panel again with the Mechanism view drawn: arrowheads
  // that shared ids with the view's would be looked up in whichever came first, hidden or not.
  await page.click('#view button[data-v="reasons"]');
  await page.locator("#map .alm-bridge-hit", { hasText: "cause → effect" }).first().click({ timeout: 5000 }).catch(() => {});
  const ids = await page.evaluate(() => [...document.querySelectorAll("marker[id]")].map(m => m.id));
  check(ids.length > 0 && new Set(ids).size === ids.length && ids.some(i => /-f\d+$/.test(i)),
        "bridge panel: a figure's arrowheads have ids of their own", ids.length + " markers, " + new Set(ids).size + " distinct");
  await page.keyboard.press("Escape");
  await ctx.close();
}

/* A PARAGRAPH THAT SETS OUT A MECHANISM SAYS SO (10 Oct 2026). On the Wilson 2023 sample in
 * Exposition, with every claim shown, a card whose claims state steps carries "↝ n steps"; a real
 * click on one opens the figure of those steps and each step in words, and "Open in the Mechanism
 * view" goes there. Setup (the arrangement and the slider) by API; the click is a click. */
async function cardStepsChecks(browser, built) {
  const m = built.find(b => /^wilson-2023/.test(b.name));
  if (!m) { check(false, "card steps: the Wilson 2023 sample is built"); return; }
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("file://" + m.html);
  await page.evaluate(() => { try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; } });
  await page.reload();
  await page.waitForSelector("#map svg", { timeout: 15000 });
  await page.click('#view button[data-v="exposition"]');
  await page.evaluate(() => { const r = document.querySelector("#map .alm-range"); if (r) { r.value = r.max; r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true })); } });
  await settleFor(page, 1500);
  const marks = await page.evaluate(() => [...document.querySelectorAll("#map .alm-card-steps")].map(e => e.textContent));
  check(marks.length >= 10 && marks.every(x => /^↝ \d+ steps?/.test(x)),
        "card steps: a card whose claims state steps says how many", marks.length + " marks: " + marks.slice(0, 3).join(" | "));
  // One the map shows: the map pans its own drawing, so a mark off the stage is not one to click.
  const at = await page.evaluate(() => {
    const st = document.getElementById("map").getBoundingClientRect();
    return [...document.querySelectorAll("#map .alm-card-steps")].findIndex(e => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.left > st.left && r.right < st.right && r.top > st.top + 40 && r.bottom < st.bottom - 160;
    });
  });
  let opened = false;
  if (at >= 0) try { await page.locator("#map .alm-card-steps").nth(at).click({ timeout: 5000 }); opened = await page.locator("#brf").isVisible(); } catch { /* asserted below */ }
  check(opened, "card steps: a click on the mark opens the steps");
  if (opened) {
    const got = await page.evaluate(() => ({ head: document.getElementById("brfhead").textContent,
      arrows: document.querySelectorAll("#brffig svg g[data-edge]:not(.chip)").length,
      lines: [...document.querySelectorAll("#brfqs > li")].map(li => li.textContent) }));
    check(/sets out/.test(got.head) && got.arrows >= 1 && got.lines.length >= 1 && got.lines.every(l => /“.+” .+ “.+”|→/.test(l)),
          "card steps: the figure of them, and each in words", JSON.stringify(got).slice(0, 300));
    // FULL, AND NOT SHRUNK (James, 10 Oct 2026): a figure has no bar to open a box from, so every
    // state is written whole; and it is drawn at 80% or more, its box scrolling where it is wider.
    const size = await page.evaluate(() => {
      const f = document.getElementById("brffig"), sv = f.querySelector("svg");
      return { k: parseFloat(sv.style.width) / sv.viewBox.baseVal.width, more: f.querySelectorAll("g[data-more]").length,
               cut: [...f.querySelectorAll("g[data-state] text")].filter(t => /…/.test(t.textContent)).length,
               fits: f.scrollWidth <= f.clientWidth + 1 || getComputedStyle(f).overflowX === "auto" };
    });
    check(size.k >= 0.799 && size.more === 0 && size.cut === 0 && size.fits,
          "card steps: the figure writes every state whole, at 80% or more, and scrolls", JSON.stringify(size));
    // A panel narrower than the drawing at 80%: fitting would shrink it below; it scrolls instead.
    await page.setViewportSize({ width: 560, height: 900 });
    await settleFor(page, 500);
    const narrow = await page.evaluate(() => {
      const f = document.getElementById("brffig"), sv = f.querySelector("svg"), w = sv.viewBox.baseVal.width;
      return { k: parseFloat(sv.style.width) / w, fitWould: (f.clientWidth - 4) / w, scrolls: f.scrollWidth > f.clientWidth };
    });
    check(narrow.fitWould < 0.8 && narrow.k >= 0.799 && narrow.scrolls,
          "card steps: in a narrow panel the figure keeps 80% and scrolls, not shrinks", JSON.stringify(narrow));
    await page.setViewportSize({ width: 1400, height: 900 });
    await settleFor(page, 300);
    await page.click("#brffoot button");
    await settleFor(page, 400);
    check(await page.evaluate(() => !document.getElementById("mech").hidden && document.getElementById("brf").hidden),
          "card steps: Open in the Mechanism view goes there");
  }
  await ctx.close();
}

/* A CHAIN AS ONE NODE (profile 1.20), and A DRAFT TOLD HOW WELL (10 Oct 2026). On the planted
 * chain-node map, the claim that stands for the price route carries "↝ 2"; a real click opens the
 * chain drawn, how its steps are backed and each in words, and "Open in the Mechanism view" opens that
 * chain with the claim named above it. Then the bridges map marked as a draft: its bridge panel says
 * how well each question is answered. */
async function chainNodeChecks(browser) {
  const out = path.join(tmp, "editor-standalone.html");
  if (!fs.existsSync(out)) { check(false, "chain node: the editor build exists", out); return; }
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  await page.evaluate(() => { try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; } });
  await page.click("#picknew");
  await page.waitForSelector(".cm-content", { timeout: 20000 });
  const fx = n => fs.readFileSync(path.join(HERE, "..", "ipsissima-mcp", "tests", "mechanism", n), "utf8");
  await page.evaluate(t => window.__ARGDOWN_EDITOR__.loadText(t), fx("chain-node.argdown"));
  await page.waitForFunction(() => document.querySelectorAll("#map .alm-chainpill").length >= 2, null, { timeout: 10000 }).catch(() => {});
  await page.click('button[data-close="argdown"]');
  await settleFor(page, 600);
  const pills = await page.evaluate(() => [...document.querySelectorAll("#map .alm-chainpill text")].map(e => e.textContent));
  check(JSON.stringify(pills.sort()) === JSON.stringify(["↝ 1", "↝ 2"]), "chain node: each account is marked with its chain's steps", JSON.stringify(pills));
  let opened = false;
  try { await page.locator("#map .alm-chainpill", { hasText: "↝ 2" }).first().click({ timeout: 5000 }); opened = await page.locator("#brf").isVisible(); } catch { /* asserted below */ }
  check(opened, "chain node: clicking the mark opens the chain");
  if (opened) {
    const got = await page.evaluate(() => ({ head: document.getElementById("brfhead").textContent, move: document.getElementById("brfmove").textContent,
      arrows: document.querySelectorAll("#brffig svg g[data-edge]:not(.chip)").length, lines: document.querySelectorAll("#brfqs > li").length }));
    check(/stands for “The price route”/.test(got.head) && /1 tested, 1 asserted/.test(got.move) && got.arrows === 2 && got.lines === 2,
          "chain node: the chain drawn, how it is backed, each step in words", JSON.stringify(got));
    await page.click("#brffoot button");
    await settleFor(page, 500);
    const there = await page.evaluate(() => ({ mech: !document.getElementById("mech").hidden,
      chain: (document.querySelector("#mech select[data-chain]") || {}).value, account: (document.querySelector("#mech .amech-account") || {}).textContent || "" }));
    check(there.mech && there.chain === "price" && /The levy works by price/.test(there.account),
          "chain node: the Mechanism view opens at the chain, naming the claim that stands for it", JSON.stringify(there));
  }
  // A draft: the same bridges map, with the reading policy's draft:, tells how well. A page of its own.
  const p2 = await ctx.newPage();
  await p2.goto("file://" + out);
  await p2.click("#picknew");
  await p2.waitForSelector(".cm-content", { timeout: 20000 });
  await p2.evaluate(t => window.__ARGDOWN_EDITOR__.loadText(t),
    fx("bridges.argdown").replace(/^title: (.*)$/m, "title: $1\nreconstruction:\n    draft: true"));
  await p2.waitForFunction(() => document.querySelectorAll("#map .alm-bridge-hit").length >= 3, null, { timeout: 10000 }).catch(() => {});
  await p2.click('button[data-close="argdown"]');
  await settleFor(p2, 600);
  let verdicts = [];
  try {
    await p2.locator("#map .alm-bridge-hit", { hasText: "cause → effect" }).first().click({ timeout: 5000 });
    verdicts = await p2.evaluate(() => [...document.querySelectorAll("#brfqs .verdict")].map(e => e.textContent));
  } catch { /* asserted below */ }
  check(JSON.stringify(verdicts) === JSON.stringify(["○ Not answered: every step is only asserted", "○ Not answered: the draft does not take this up"]),
        "a draft: the bridge panel says how well each question is answered", JSON.stringify(verdicts));
  await ctx.close();
}

/* A CLAIM LINK STILL FOLLOWS WHILE FIND IS OPEN (reported by the author, 30 Sep 2026). Find's
 * highlight on part of a title splits the link's mark into pieces, and the click used to read
 * the name off the piece it landed on: "-claim]" names nothing, so the map stayed where it was.
 * Driven as the author met it: open Find, search for "main", then click with the mouse on the
 * part of `[main-claim]` the search did NOT highlight. The first check proves the link really
 * was split, so a pass means the bug's path was exercised, not avoided. */
/* A MAP LAID OUT IN A HIDDEN PANE, THEN SHOWN. A file that opens straight into Mechanism lays its
 * Reasons view out while that pane is display:none, where every text measures 0 wide. Moore 1939
 * (17 Oct 2026): the single-line widths were cached at 0, so back in Reasons no premise row was cut
 * -- it ran out past its box -- and the inference bar ran on through the rule's name.
 * Mutation: cache the zero in `textWidth` AND leave `widthCache` out of `remeasureIfBlind` -> the
 * row overflows and the bar meets the rule. Either half alone suffices, since `measure` goes blind
 * in the same pass and so the clear always runs. */
async function hiddenFirstLayoutChecks(browser) {
  const src = path.join(REPO, "fixtures", "display", "pcs-hidden-first-layout.argdown");
  const html = path.join(tmp, "pcs-hidden-first-layout.html");
  execFileSync("node", [BUILDER, src, "-o", html], { stdio: "pipe" });
  const hidden = path.join(tmp, "pcs-hidden-first-layout.hidden.html");
  const page0 = fs.readFileSync(html, "utf8");
  const at = page0.indexOf("</head>");
  fs.writeFileSync(hidden, page0.slice(0, at) + "<style id=hideMap>#map{display:none!important}</style>" + page0.slice(at));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("file://" + hidden);
  await settleFor(page, 800);
  await page.evaluate(() => document.getElementById("hideMap").remove());
  await settleFor(page, 1200);
  const g = await page.evaluate(() => {
    const box = [...document.querySelectorAll("#map g.alm-n")].find(n => n.querySelector(".alm-pcs-bar"));
    if (!box) return null;
    const r = box.querySelector("rect").getBBox();
    const rows = [...box.querySelectorAll(".alm-pcs-text")].map(t => ({ text: t.textContent, right: t.getBBox().x + t.getBBox().width }));
    const bars = [...box.querySelectorAll(".alm-pcs-bar")].map(b => b.getBBox().x + b.getBBox().width);
    const rules = [...box.querySelectorAll(".alm-pcs-rule")].map(t => ({ text: t.textContent, left: t.getBBox().x }));
    return { right: r.x + r.width, rows, bars, rules };
  });
  check(!!g && g.rows.length >= 4 && g.rows.every(x => x.right <= g.right + 0.5) && g.rows.some(x => x.text.endsWith("…")),
        "hidden first layout: premise rows are cut to their box once the pane is shown", JSON.stringify(g));
  check(!!g && g.rules.length === 2 && g.rules.every((rl, i) => g.bars[i] != null && g.bars[i] < rl.left),
        "hidden first layout: each inference bar stops before its rule's name", JSON.stringify(g && { bars: g.bars, rules: g.rules }));
  await ctx.close();
}

async function refClickChecks(browser) {
  const out = path.join(tmp, "editor-standalone.html");
  if (!fs.existsSync(out)) { check(false, "find + link: the editor build exists", out); return; }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.click("#picknew");
  await page.waitForSelector(".cm-content", { timeout: 20000 });
  await page.waitForSelector("#adfind:not([hidden])", { timeout: 10000 });
  await page.click("#adfind");
  await page.waitForSelector(".cm-search input[name=search]", { timeout: 5000 });
  await page.fill(".cm-search input[name=search]", "");
  await page.type(".cm-search input[name=search]", "main", { delay: 30 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  // The reference `(3) [main-claim]`, not the definition: its last piece, outside the match.
  const target = await page.evaluate(() => {
    const pieces = [...document.querySelectorAll(".cm-ad-ref")]
      .filter(e => e.textContent === "-claim]" && e.getBoundingClientRect().width > 0);
    const e = pieces[pieces.length - 1];
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    // A piece reading "-claim]" exists only because the highlight on "main" cut the link.
    return { x: r.x + r.width / 2, y: r.y + r.height / 2,
             split: [...document.querySelectorAll(".cm-searchMatch .cm-ad-ref, .cm-searchMatch")]
                      .some(m => m.textContent === "main") };
  });
  check(!!target && target.split, "find + link: Find's highlight splits the claim link into pieces",
        JSON.stringify(target));
  if (!target) { await ctx.close(); return; }
  const litBefore = await page.evaluate(() => document.querySelectorAll(".is-lit").length);
  await page.mouse.click(target.x, target.y);
  await settleFor(page, 400);
  const lit = await page.evaluate(() =>
    [...document.querySelectorAll(".is-lit")].map(e => e.textContent.replace(/\s+/g, " ").trim()));
  check(litBefore === 0 && lit.length > 0 && lit.some(t => /main-claim|finally arguing/.test(t)),
        "  and a click on the part the search did not highlight still lights the claim on the map",
        JSON.stringify({ litBefore, lit: lit.map(t => t.slice(0, 160)) }));
  await ctx.close();
}

/* A REAL DRAG, made stubborn. A claim landing opens the Argdown pane and schedules the
 * preview's own redraw, and for a beat afterwards the Manuscript pane is still re-settling —
 * a bounding box read in that beat sends the drag somewhere stale, and the selection comes
 * up empty. Locally the beat is too short to hit; the CI runner hit it every time (5 Sep:
 * three runs, all one TimeoutError at the paraphrase drag, which aborted the suite before
 * the guided checks ever ran). So the box must hold still across a beat before the drag,
 * the selection is verified to have actually appeared, and the whole gesture retries —
 * which is what a person does too, without noticing. */
async function dragSelect(page, nth, w, doors = true) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let box = null;
    for (let i = 0; i < 12; i++) {
      const a = await page.locator("#mstext [data-l]").nth(nth).boundingBox();
      await page.waitForTimeout(250);
      const b = await page.locator("#mstext [data-l]").nth(nth).boundingBox();
      if (a && b && a.x === b.x && a.y === b.y &&
          a.width === b.width && a.height === b.height) { box = b; break; }
    }
    if (box) {
      const y = box.y + Math.min(10, box.height / 2);
      await page.mouse.move(box.x + 4, y);
      await page.mouse.down();
      await page.mouse.move(box.x + Math.min(w, box.width * 0.6), y, { steps: 8 });
      await page.mouse.up();
      // What a successful drag leaves: the doors, where they are owed — or, where they
      // are not (a machine-written map nobody has touched), the selection itself.
      const ok = await page.waitForFunction(
        (d) => d ? !document.getElementById("msquote").hidden
                 : String(getSelection()).length > 3,
        doors, { timeout: 2000 }
      ).then(() => true, () => false);
      if (ok) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ selection-to-claim */
/* The provenance is written by the machine that can see it (docs/EDITOR-PLAN.md §2): select
 * words in the Manuscript, click once, and a claim arrives with fidelity: quotation, the
 * source recorded verbatim behind its escapes, and the title selected for renaming. Driven
 * by a real mouse drag, which also holds the guard the measurement demanded: a drag that
 * selects must not light claims or move the camera. */
async function quoteChecks(browser) {
  const miller = built.find(m => /miller/i.test(m.name));
  if (!miller) { check(false, "quote: a qualifying reading exists", "no Miller sample built"); return; }
  const out = path.join(tmp, "quote-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "--editor", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "quote: the editor build builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ad = fs.readFileSync(miller.argdown, "utf8");
  const srcDir = path.join(miller.root, "source");
  const srcName = fs.readdirSync(srcDir).find(f => f.endsWith(".md"));
  const src = fs.readFileSync(path.join(srcDir, srcName), "utf8");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  // A RETURNING READER, in every check that is not about the tour itself: each fresh context
  // is a first-time reader, and 450ms after any render the walkthrough greets one by taking
  // the panes over — mid-drag, on a slow runner mid-anything. That auto-start is designed
  // behaviour; these checks are about other things, so they arrive as someone who has seen
  // it. (The 5 Sep CI failures were exactly this: the tour closing the Manuscript pane
  // under the paraphrase drag, later on the runner than locally.)
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.evaluate(({ a, aName, s, sName }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([a], aName));
    dt.items.add(new File([s], sName));
    document.dispatchEvent(new DragEvent("drop",
      { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { a: ad, aName: path.basename(miller.argdown), s: src, sName: srcName });
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  await page.click('button[data-p="text"]');
  await page.waitForSelector("#mstext [data-l]", { timeout: 20000 });

  /* TWO WORKFLOWS (15 Sep): the Miller map is machine-written (`reconstruction: generated`)
   * and nobody has edited it here, so a reader selecting its text is reading, and reading
   * offers no writing doors. The first edit is how the reader says they mean to write —
   * made here with real keystrokes in the editor, not a dispatched change — and from then
   * on the same drag offers both doors. */
  const gen = await page.evaluate(() => {
    const g = window.__ARGDOWN_PARSE__(window.__ARGDOWN_EDITOR__.view.state.doc.toString());
    return !!(g.reconstruction && g.reconstruction.generated);
  });
  check(gen, "quote: the fixture is a machine-written map", String(gen));
  const untouched = await dragSelect(page, 0, 260, false);
  const beforeEdit = await page.evaluate(() => ({
    sel: String(getSelection()).length,
    quote: document.getElementById("msquote").hidden,
    para: document.getElementById("mspara").hidden
  }));
  check(untouched && beforeEdit.sel > 3 && beforeEdit.quote && beforeEdit.para,
        "on an untouched machine-written map, selecting offers no writing doors",
        JSON.stringify(beforeEdit));
  await page.click('button[data-p="argdown"]');
  await page.waitForSelector("#adhost .cm-content", { timeout: 10000 });
  await page.click("#adhost .cm-content");
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
  await page.keyboard.press("Backspace");
  const touched = await page.evaluate(() => document.getElementById("adstate").textContent);
  check(/edited/.test(touched), "  a real keystroke in the editor counts as an edit", touched);

  const dragged = await dragSelect(page, 0, 260);
  const afterDrag = await page.evaluate(() => ({
    sel: String(getSelection()).length,
    btn: document.getElementById("msquote").hidden,
    note: document.getElementById("msnote").textContent
  }));
  check(dragged && afterDrag.sel > 3 && afterDrag.btn === false,
        "  and once the map is touched, dragging over the text offers Quote this passage",
        JSON.stringify(afterDrag));
  check(afterDrag.note === "",
        "  and the selecting drag lit nothing — a drag that selects is not a click that asks",
        JSON.stringify(afterDrag.note));
  const before = await page.evaluate(() =>
    window.__ARGDOWN_EDITOR__.view.state.doc.length);
  await page.click("#msquote");
  const got = await page.evaluate(() => {
    const v = window.__ARGDOWN_EDITOR__.view;
    return { tail: v.state.doc.sliceString(Math.max(0, v.state.doc.length - 400)),
             grew: v.state.doc.length,
             renaming: v.state.doc.sliceString(v.state.selection.main.from,
                                               v.state.selection.main.to) };
  });
  check(got.grew > before && /fidelity: "quotation"/.test(got.tail) &&
        /source: "\\"/.test(got.tail),
        "one click writes the claim with its provenance filled in",
        got.tail.slice(-160));
  check(got.renaming.length > 0 && got.tail.includes("[" + got.renaming + "]"),
        "  and the title arrives selected, ready to be renamed",
        JSON.stringify(got.renaming));

  // THE OTHER DOOR: a paraphrase's text is the reader's judgement, so the machine writes
  // only the provenance and hands the caret to the placeholder — what arrives selected is
  // the human's half, not the title.
  const dragged2 = await dragSelect(page, 1, 220);
  check(dragged2, "a second drag selects again, once the pane has settled", String(dragged2));
  if (dragged2) await page.click("#mspara");
  const p = await page.evaluate(() => {
    const v = window.__ARGDOWN_EDITOR__.view;
    return { tail: v.state.doc.sliceString(Math.max(0, v.state.doc.length - 400)),
             selected: v.state.doc.sliceString(v.state.selection.main.from,
                                               v.state.selection.main.to) };
  });
  check(/fidelity: "paraphrase"/.test(p.tail) && /source: "\\"/.test(p.tail),
        "Paraphrase it writes the provenance and not the reader's words",
        p.tail.slice(-160));
  check(p.selected === "The passage, said in your own words.",
        "  and the placeholder text arrives selected — the human's half, not the title",
        JSON.stringify(p.selected));
  await ctx.close();
}

/* ------------------------------------------------------------------ the guided mode */
/* Start from a text (docs/EDITOR-PLAN.md §3): the paste door, then five steps with
 * selection-to-claim as the only gesture. Driven as a reader would drive it — the door
 * filled and clicked, the selections made with a real mouse drag — and the file the steps
 * produce must carry what the design promises: the policy block written first, the premise
 * wired to the conclusion the reader chose, the imputation with its warrant. */
async function guidedChecks(browser) {
  const out = path.join(tmp, "guided-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "--editor", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "guided: the editor build builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  // A RETURNING READER, in every check that is not about the tour itself: each fresh context
  // is a first-time reader, and 450ms after any render the walkthrough greets one by taking
  // the panes over — mid-drag, on a slow runner mid-anything. That auto-start is designed
  // behaviour; these checks are about other things, so they arrive as someone who has seen
  // it. (The 5 Sep CI failures were exactly this: the tour closing the Manuscript pane
  // under the paraphrase drag, later on the runner than locally.)
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.click("#picknewtext");
  await page.fill("#pastetext",
    "Every citizen deserves a vote at sixteen. Young people already work and pay taxes.\n\n" +
    "Those who bear the burdens of law ought to have a say in making it.");
  await page.fill("#pastewho", "A. Sample, The Franchise Question, 2020");
  await page.click("#pastebegin");
  await page.waitForSelector("#mstext [data-l]", { timeout: 20000 });
  const opened = await page.evaluate(() => ({
    step: document.getElementById("guidecard").dataset.step,
    ms: !document.getElementById("ms").hidden,
    bundle: !document.getElementById("adbundle").hidden,
    abs: !document.getElementById("abs").hidden,
    doc: window.__ARGDOWN_EDITOR__.view.state.doc.sliceString(0, 220)
  }));
  check(opened.step === "1" && opened.ms && opened.bundle,
        "the paste door opens the text, the bundle, and the guide's first step",
        JSON.stringify({ step: opened.step, ms: opened.ms, bundle: opened.bundle }));
  check(opened.abs, "  and whose-text-this-is is offered as orientation", String(opened.abs));
  check(/reconstruction:/.test(opened.doc) && /defaults:/.test(opened.doc),
        "  and the reading-policy block was written first", opened.doc.slice(0, 90));

  const dragOver = async (idx, w) => {
    const ok = await dragSelect(page, idx, w);
    if (ok) await page.click("#msquote");
    return ok;
  };
  const d1 = await dragOver(0, 240);
  check(d1, "guided: the conclusion drag selects", String(d1));
  const s2 = await page.evaluate(() => ({
    step: document.getElementById("guidecard").dataset.step,
    tail: window.__ARGDOWN_EDITOR__.view.state.doc.sliceString(
      Math.max(0, window.__ARGDOWN_EDITOR__.view.state.doc.length - 200))
  }));
  check(s2.step === "2" && /fidelity: "quotation"/.test(s2.tail),
        "the conclusion advances the guide", JSON.stringify(s2.step));
  await dragOver(1, 220);
  const wired = await page.evaluate(() =>
    /\+> \[/.test(window.__ARGDOWN_EDITOR__.view.state.doc.toString()));
  check(wired, "  and a premise arrives already connected to it", String(wired));

  await page.click("#guidebtns button.primary");   // -> 3, the evidence
  await page.click("#guidebtns button.primary");   // -> 4, the unspoken
  await page.click("#guidebtns button.primary");   // Yes — add one
  const imp = await page.evaluate(() => {
    const v = window.__ARGDOWN_EDITOR__.view;
    return { doc: v.state.doc.toString(),
             sel: v.state.doc.sliceString(v.state.selection.main.from,
                                          v.state.selection.main.to) };
  });
  check(/warrant: "enthymeme"/.test(imp.doc) &&
        imp.sel === "The premise the argument needs and the text never states.",
        "the unspoken assumption arrives as an imputation, its text handed to the reader",
        JSON.stringify(imp.sel));
  await page.click("#guidebtns button.primary");   // Finish -> 5
  const five = await page.evaluate(() =>
    document.getElementById("guidecard").dataset.step);
  check(five === "5", "  and the last step turns to the policy block", five);
  await page.click("#guidebtns button:not(.primary)");   // Done
  const gone = await page.evaluate(() => document.getElementById("guidecard").hidden);
  check(gone === true, "  Done puts the guide away", String(gone));

  // THE DOOR AFTER THE COLD START: Open… brings the panel back, and with a pasted text open
  // the door offers both intents — replace keeps the map, fresh begins again — guessing at
  // neither (EDITOR-PLAN §4).
  await page.click("#openbtn");
  await page.waitForSelector("#picknewtext:not([hidden])", { timeout: 4000 });
  await page.click("#picknewtext");
  const both = await page.evaluate(() => ({
    begin: document.getElementById("pastebegin").textContent,
    fresh: !document.getElementById("pastefresh").hidden
  }));
  check(/Replace the text/.test(both.begin) && both.fresh,
        "reopened over a pasted text, the door offers both intents", JSON.stringify(both));
  await page.fill("#pastetext",
    "Every citizen deserves a vote at sixteen. A corrected paste.\n\n" +
    "Those who bear the burdens of law ought to have a say in making it.");
  await page.click("#pastebegin");    // replace, keep the map
  const kept = await page.evaluate(() => ({
    claims: /every-citizen-deserves/.test(window.__ARGDOWN_EDITOR__.view.state.doc.toString()),
    ms: document.getElementById("mstext").textContent.includes("A corrected paste")
  }));
  check(kept.claims && kept.ms,
        "  replace swaps the text and keeps the map", JSON.stringify(kept));
  await page.click("#openbtn");
  await page.waitForSelector("#picknewtext:not([hidden])", { timeout: 4000 });
  await page.click("#picknewtext");
  await page.fill("#pastetext", "A different passage entirely, for a different map.");
  await page.click("#pastefresh");    // begin again
  const fresh = await page.evaluate(() => ({
    step: document.getElementById("guidecard").dataset.step,
    old: /every-citizen-deserves/.test(window.__ARGDOWN_EDITOR__.view.state.doc.toString())
  }));
  check(fresh.step === "1" && !fresh.old,
        "  and fresh begins again at the first question", JSON.stringify(fresh));
  await ctx.close();
}

/* ---------------------------------------------------------------------- study mode */
/* Predict before unfolding (docs/STUDY-PLAN.md §1, ruled 14 Sep 2026). Driven as a reader
 * would drive it: the bar's study button, a real click on the frontier claim's fold badge,
 * Esc to leave. What is checked is the mode's contract — the map folds to the contention on
 * entry, the card follows the reader's own unfolds, the crux moment fires on a #crux claim,
 * and an exit before any unfold puts the fold state back while an exit after one keeps it. */
async function studyChecks(browser) {
  const out = path.join(tmp, "study-standalone.html");
  try {
    execFileSync("node", [BUILDER, "--standalone", "-o", out], { stdio: "pipe" });
  } catch (e) {
    check(false, "study: the standalone builds", String(e.message || e).slice(0, 200));
    return;
  }
  const map = [
    "[A]: The conclusion of the essay.",
    "    + [B]: The first reason.",
    "        + [D]: A contested deep reason. #crux {note: \"Follows one reading; another is live.\"}",
    "            + [F]: The deepest support.",
    "        + [E]: A second deep reason.",
    "    + [C]: The second reason.",
    ""
  ].join("\n");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.evaluate(({ t, n }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([t], n));
    document.dispatchEvent(new DragEvent("drop",
      { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { t: map, n: "study.argdown" });
  await page.waitForFunction(() =>
    document.getElementById("fname").dataset.file === "study.argdown", { timeout: 20000 });
  await page.waitForSelector("#map .alm-n", { timeout: 20000 });
  // A beat for the editor's debounced preview to settle: a drop renders once, and the editor
  // path re-draws a moment later. A reader cannot reach the bar inside that window, and a
  // check that does races the rebuild and reads a half-torn-down map.
  await settleFor(page, 1200);

  const before = await page.evaluate(() =>
    document.querySelectorAll("#map .alm-n").length);
  check(before >= 6, "study: the map opens whole (six claims drawn)", String(before));

  // In by the reader's route: the bar's own button.
  await page.click('#map [data-act="study"]');
  await page.waitForSelector("#studycard:not([hidden])", { timeout: 10000 });
  // The card opens by asking what the reader already thinks, and how they will study (18 Oct 2026).
  await page.click('#studybody button[data-study="others"]');
  await settleFor(page, 400);
  const entered = await page.evaluate(() => ({
    drawn: document.querySelectorAll("#map .alm-n").length,
    body: document.getElementById("studybody").textContent
  }));
  check(entered.drawn < before,
        "entering folds the map toward the contention", `${before} -> ${entered.drawn}`);
  check(/what do you think holds it up/i.test(entered.body),
        "and the card asks before it shows", entered.body.slice(0, 90));
  check(/A|conclusion/.test(entered.body),
        "the question names the frontier claim", entered.body.slice(0, 90));

  // Leaving before any unfold puts the fold state back: the wrong button costs nothing.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#studycard[hidden]", { state: "attached", timeout: 10000 });
  await page.waitForTimeout(400);
  const restored = await page.evaluate(() =>
    document.querySelectorAll("#map .alm-n").length);
  check(restored === before,
        "an exit before any unfold restores the map", `${before} vs ${restored}`);

  // Back in, and this time the argument is walked: each frontier badge pressed with a real
  // click until the card reaches the contested claim, whose crux line must be on the card.
  await page.click('#map [data-act="study"]');
  await page.waitForSelector("#studycard:not([hidden])", { timeout: 10000 });
  // The card opens by asking what the reader already thinks, and how they will study (18 Oct 2026).
  await page.click('#studybody button[data-study="others"]');
  let sawCrux = false, steps = 0;
  for (; steps < 8; steps++) {
    const done = await page.evaluate(() =>
      !document.querySelector("#map .alm-n .alm-toggle.is-closed"));
    if (done) break;
    if (await page.evaluate(() =>
        /one among live alternatives/.test(
          document.getElementById("studybody").textContent))) sawCrux = true;
    const box = await page.evaluate(() => {
      let best = null, bestY = Infinity;
      document.querySelectorAll("#map .alm-n").forEach(e => {
        const b = e.querySelector(".alm-toggle.is-closed");
        if (!b) return;
        const r = e.getBoundingClientRect();
        if (r.height && r.top < bestY) {
          bestY = r.top;
          const br = b.getBoundingClientRect();
          best = { x: br.left + br.width / 2, y: br.top + br.height / 2 };
        }
      });
      return best;
    });
    if (!box) break;
    await page.mouse.click(box.x, box.y);
    await settleFor(page, 700);
    if (await page.evaluate(() =>
        /one among live alternatives/.test(
          document.getElementById("studybody").textContent))) sawCrux = true;
  }
  check(sawCrux, "the crux moment fires on the contested claim", `after ${steps} unfolds`);
  const walked = await page.evaluate(() => ({
    body: document.getElementById("studybody").textContent,
    hint: document.getElementById("studyhint").textContent
  }));
  check(/whole argument/.test(walked.body) && /end/.test(walked.hint),
        "walking every fold reaches the card's end state", JSON.stringify(walked).slice(0, 120));

  // An exit after unfolding keeps the map as the reader left it.
  const open = await page.evaluate(() =>
    document.querySelectorAll("#map .alm-n").length);
  await page.click("#studyclose");
  const kept = await page.evaluate(() =>
    document.querySelectorAll("#map .alm-n").length);
  check(kept === open, "an exit after unfolding keeps the reader's folds",
        `${open} vs ${kept}`);
  await ctx.close();
}

/* -------------------------------------------------- the manuscript as common ground */
/* Comparing two readings of one text (docs/PLURALITY-PLAN.md §2, ruled 14 Sep 2026): the
 * margin shows where each reading covers the text and where the two read the same words
 * differently. Driven as a reader would: the Manuscript pane's Compare… control, a real
 * file handed to its input, × to end. The refusal is checked too: a map of a different
 * text is told so, not painted as an empty layer. */
async function compareChecks(browser) {
  const root = fs.mkdtempSync(path.join(tmp, "cmp-"));
  fs.mkdirSync(path.join(root, "source"));
  fs.writeFileSync(path.join(root, "source", "essay.md"), [
    "The argument of this essay is that memory functions as a promise made to the future self.",
    "",
    "Each act of recollection carries an obligation forward, binding the rememberer to what",
    "they once witnessed.",
    "",
    "Some will say that recollection is merely causal, a trace with no normative force at all.",
    "",
    "There is much else to say about the phenomenology of remembering, none of it at issue.",
    "",
    "A promise unkept corrodes the keeper, and an unkept memory corrodes no less.",
    "",
    "The sceptic replies that traces fade whether or not anyone is bound by them.",
    ""
  ].join("\n"));
  const fm = (title, mode) => [
    "===", "title: " + title, "reconstruction:", "    aim: fit", "    unit: meaning",
    "    mode: " + mode, "    strength: ordinary",
    "defaults:", "    chapter: \"source/essay.md\"", "===", "", ""
  ].join("\n");
  fs.writeFileSync(path.join(root, "reading-a.argdown"), fm("Reading A", "coherence") + [
    "[Memory is promissory]: Memory binds as \"a promise made to the future self\". {fidelity: \"compression\"}",
    "",
    "[Recollection binds]: Recollection \"carries an obligation forward, binding the rememberer\" to the witnessed. {fidelity: \"paraphrase\"}",
    "    +> [Memory is promissory]",
    "",
    "[Causal trace reading]: Recollection may be \"merely causal, a trace with no normative force\" at all. #crux {fidelity: \"compression\", note: \"The causal reading is live.\"}",
    "    -> [Memory is promissory]",
    "",
    "[Corrosion]: \"A promise unkept corrodes the keeper\", and an unkept memory no less. {fidelity: \"compression\"}",
    "    +> [Memory is promissory]",
    ""
  ].join("\n"));
  const readingB = fm("Reading B", "truth") + [
    "[Memory as mere trace]: The essay concedes that \"traces fade whether or not anyone is bound\" by them. {fidelity: \"compression\"}",
    "",
    "[Obligation passage]: The binding view — \"carries an obligation forward, binding the rememberer\" — is set out to be undermined. #reported {fidelity: \"interpretation\", warrant: \"coherence\"}",
    "    +> [Memory as mere trace]",
    "",
    "[Causal passage]: Recollection is \"merely causal, a trace with no normative force\" at all. {fidelity: \"compression\"}",
    "    +> [Memory as mere trace]",
    ""
  ].join("\n");
  fs.writeFileSync(path.join(root, "reading-b.argdown"), readingB);
  fs.writeFileSync(path.join(root, "other.argdown"), [
    "===", "defaults:", "    chapter: \"source/other.md\"", "===", "",
    "[Elsewhere]: A claim about some other text entirely.", ""
  ].join("\n"));

  const out = path.join(root, "viewer.html");
  try {
    // --editor, because the Compare control needs the in-page parser to read the second
    // file, and a baked per-map viewer without one (rightly) never offers the control.
    execFileSync("node", [BUILDER, path.join(root, "reading-a.argdown"),
                          "-o", out, "--source-root", root, "--editor"], { stdio: "pipe" });
  } catch (e) {
    check(false, "compare: the fixture viewer builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("dialog", d => d.accept());
  await page.goto("file://" + out);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.waitForSelector("#map .alm-n", { timeout: 20000 });
  await page.click('#panes [data-p="text"]');
  await page.waitForSelector("#mscompare:not([hidden])", { timeout: 10000 });
  check(true, "compare: the control appears with the manuscript", "");
  const glyph = await page.evaluate(() => {
    const b = document.getElementById("mscompare");
    return { label: b.querySelector("span") ? b.querySelector("span").textContent : null,
             name: b.getAttribute("aria-label") || "", title: b.title };
  });
  check(glyph.label === null && /compare/i.test(glyph.name) && /compare/i.test(glyph.title),
        "  as an unlabelled glyph that still says its name to a screen reader and on hover",
        JSON.stringify(glyph));

  /* Shift-click a passage reframes the map on its claims (the author's ask, 14 Sep): the
   * plain click moves the camera only when the lit claims fit at the current zoom, so on a
   * crowded screen the lit claim can be anywhere. Driven with a real modifier click, from a
   * camera deliberately zoomed away first. */
  const mapBox = await page.locator("#map").boundingBox();
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
  await page.mouse.wheel(0, -900);           // zoom in hard, so the frame no longer fits
  await page.waitForTimeout(400);
  const zoomed = await page.evaluate(() => {
    const v = document.querySelector("#map .alm-viewport");
    return v ? v.style.transform : "";
  });
  const passage = page.locator("#mstext .mline", { hasText: "merely causal" }).first();
  await passage.click({ modifiers: ["Shift"] });
  await settleFor(page, 900);
  const reframed = await page.evaluate(() => {
    const v = document.querySelector("#map .alm-viewport");
    return { transform: v ? v.style.transform : "",
             note: document.getElementById("msnote").textContent };
  });
  check(reframed.transform !== zoomed && /claim/.test(reframed.note),
        "shift-clicking a passage reframes the map on its claims",
        JSON.stringify({ zoomed, after: reframed }).slice(0, 160));

  await page.setInputFiles("#cmpfile", path.join(root, "reading-b.argdown"));
  await page.waitForSelector("#cmpnote:not([hidden])", { timeout: 10000 });
  const painted = await page.evaluate(() => {
    const at = q => {
      const el = [...document.querySelectorAll("#mstext .mline")]
        .find(e => (e.textContent || "").includes(q));
      return el ? { cls: el.className, title: el.title || "" } : null;
    };
    return {
      note: document.getElementById("cmpnote").textContent,
      both: at("carries an obligation forward"),
      crux: at("merely causal"),
      mine: at("promise unkept corrodes"),
      other: at("traces fade")
    };
  });
  check(painted.both && /cmp-both/.test(painted.both.cls),
        "a passage both maps read is striped as shared", JSON.stringify(painted.both));
  check(painted.crux && /cmp-div/.test(painted.crux.cls) &&
        /contested/.test(painted.crux.title),
        "the crux divergence is flagged where only one map declares it",
        JSON.stringify(painted.crux));
  check(painted.both && /who is speaking/.test(painted.both.title),
        "the voice divergence is named on the shared passage", painted.both && painted.both.title);
  check(painted.mine && /cmp-mine/.test(painted.mine.cls),
        "a passage only this map reads is striped as its own", JSON.stringify(painted.mine));
  check(painted.other && /cmp-other/.test(painted.other.cls),
        "a passage only the other map reads is striped as theirs", JSON.stringify(painted.other));
  check(/read differently/.test(painted.note),
        "the header counts the disagreements", painted.note);

  await page.click("#cmpend");
  const cleared = await page.evaluate(() => ({
    stripes: document.querySelectorAll("#mstext .cmp-both, #mstext .cmp-mine, " +
                                       "#mstext .cmp-other, #mstext .cmp-div").length,
    note: document.getElementById("cmpnote").hidden,
    again: document.getElementById("mscompare").hidden
  }));
  check(cleared.stripes === 0 && cleared.note && !cleared.again,
        "ending the comparison clears every stripe and offers the control again",
        JSON.stringify(cleared));

  await page.setInputFiles("#cmpfile", path.join(root, "other.argdown"));
  await page.waitForSelector("#err.show", { timeout: 10000 });
  const refused = await page.evaluate(() => ({
    msg: document.getElementById("errmsg").textContent,
    note: document.getElementById("cmpnote").hidden
  }));
  check(/not readings of the same source/.test(refused.msg) && refused.note,
        "a map of a different text is refused with a sentence, not painted",
        refused.msg.slice(0, 120));
  await ctx.close();
}

/* ------------------------------------------------------------- the Zotero highlights */
/* Display-only v1 (docs/ANNOTATIONS-PLAN.md, ruled 14 Sep 2026): the reader's marks live
 * in Zotero and the page displays them — no second store. Driven through the REAL host
 * adapter over a faked __TAURI__ bridge, because the adapter's availability logic and the
 * invoke plumbing are part of what must hold. The web case is checked first: no host, no
 * button, however loudly the chapter declares its key. */
async function zoteroChecks(browser) {
  const root = fs.mkdtempSync(path.join(tmp, "zot-"));
  fs.mkdirSync(path.join(root, "source"));
  fs.writeFileSync(path.join(root, "source", "essay.md"), [
    "---",
    'title: "An essay"',
    'zotero: "AB12CD34"',
    "---",
    "",
    "The argument of this essay is that memory functions as a promise made to the future self.",
    "",
    "It binds because we hold ourselves to it.",
    "",
    "<!-- p.2 begins here -->",
    "",
    "Some will say that recollection is merely causal, a trace with no normative force at all.",
    "",
    "<!-- p.3 begins here -->",
    "",
    "The essay closes by refusing the distinction it began with.",
    ""
  ].join("\n"));
  fs.writeFileSync(path.join(root, "reading.argdown"), [
    "===",
    "defaults:",
    '    chapter: "source/essay.md"',
    "===",
    "",
    "[Memory is promissory]: Memory binds as \"a promise made to the future self\". {fidelity: \"compression\"}",
    "    <- [Causal doubt]: Recollection may be merely causal. {fidelity: \"compression\"}",
    ""
  ].join("\n"));
  const out = path.join(root, "viewer.html");
  try {
    // --editor: the write-back gesture rides the selection machinery, which is the
    // editor build's; the web case below still proves the plain page shows no button.
    execFileSync("node", [BUILDER, path.join(root, "reading.argdown"),
                          "-o", out, "--source-root", root, "--editor"], { stdio: "pipe" });
  } catch (e) {
    check(false, "zotero: the fixture viewer builds", String(e.message || e).slice(0, 200));
    return;
  }

  // THE WEB CASE FIRST: no host, so the button must not exist for this reader at all.
  const webCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const webPage = await webCtx.newPage();
  await webPage.goto("file://" + out);
  await webPage.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await webPage.waitForSelector("#map .alm-n", { timeout: 20000 });
  await webPage.click('#panes [data-p="text"]');
  await webPage.waitForSelector("#mstext .mline", { timeout: 10000 });
  const webBtn = await webPage.evaluate(() => document.getElementById("mszotero").hidden);
  check(webBtn === true, "zotero: without a desktop host the button never appears",
        String(webBtn));
  await webCtx.close();

  // THE DESKTOP CASE, over a faked bridge serving three annotations: one placeable, one
  // whose words no conversion holds, one area mark with no words at all.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.__TAURI__ = {
      core: { invoke: (cmd, arg) => {
        if (cmd === "take_pending_open") return Promise.resolve([]);
        if (cmd === "zotero_annotations") return Promise.resolve([
          { data: { itemType: "annotation", annotationType: "highlight",
                    annotationText: "merely causal, a trace with no normative force",
                    annotationComment: "the passage to press on",
                    annotationColor: "#5fb236", annotationPageLabel: "3" } },
          { data: { itemType: "annotation", annotationType: "underline",
                    annotationText: "functions as a promise made to the future",
                    annotationColor: "#2ea8e5", annotationPageLabel: "1" } },
          { data: { itemType: "annotation", annotationType: "note",
                    annotationComment: "a thought pinned to the page",
                    annotationColor: "#ffd400", annotationPageLabel: "3" } },
          { data: { itemType: "annotation", annotationType: "highlight",
                    annotationText: "a promise made to the future self. It binds " +
                                    "because we hold ourselves" } },
          { data: { itemType: "annotation", annotationType: "highlight",
                    annotationText: "no normative force at all. The essay closes " +
                                    "by refusing" } },
          { data: { itemType: "annotation", annotationType: "highlight",
                    annotationText: "words that appear in no conversion anywhere" } },
          { data: { itemType: "annotation", annotationType: "image" } }
        ]);
        if (cmd === "zotero_create_highlight") {
          window.__hl = arg;
          return Promise.resolve("Highlighted in Zotero, on p. " + arg.pageLabel +
                                 " of the PDF itself");
        }
        if (cmd === "zotero_store_bundle") {
          window.__storeArgs = arg;
          return Promise.resolve("Stored test.argdown under the item its source belongs to.");
        }
        return Promise.resolve(null);
      } },
      fs: { readTextFile: (p) => {
        if (/essay\.md\.geometry\.json$/.test(p)) {
          const words = ("Some will say that recollection is merely causal, a trace with " +
                         "no normative force at all.").split(" ");
          let x = 43;
          const rows = words.map(w => {
            const r = [w, x, 700, x + 6 * w.length, 711];
            x += 6 * w.length + 4;
            return r;
          });
          return Promise.resolve(JSON.stringify(
            { version: 1, pages: { "2": { h: 800, words: rows } } }));
        }
        return Promise.reject(new Error("no such file"));
      } }, dialog: {},
      event: { listen: (name, cb) => {
        if (name === "ipsissima://menu") window.__menu = cb;
      } }
    };
  });
  await page.goto("file://" + out);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.waitForSelector("#map .alm-n", { timeout: 20000 });
  await page.click('#panes [data-p="text"]');
  await page.waitForSelector("#mszotero:not([hidden])", { timeout: 10000 });
  check(true, "with a host and a declared key the button appears", "");

  await page.click("#mszotero");
  // data-zot-title marks every touched block, exactly painted or barred; the note (which
  // has no words) is the one mark that must still carry the block BAR.
  await page.waitForSelector("#mstext [data-zot-title]", { timeout: 10000 });
  const marked = await page.evaluate(() => {
    const ex = window.__ZOT_MATCH__.exact();
    const hl = ex.find(e => /merely causal/.test(e.text));
    const els = [...document.querySelectorAll("#mstext [data-zot-title]")];
    const el = els.find(e => /merely causal/.test(e.textContent || ""));
    return { exact: hl ? hl.text : "", color: hl ? hl.color : "", kind: hl ? hl.kind : "",
             title: el ? el.title : "",
             bars: [...document.querySelectorAll("#mstext .zot-mark")]
               .map(e => e.title).join(" || "),
             painted: ex.map(e => e.kind + ": " + e.text).join(" || "),
             note: document.getElementById("msnote").textContent };
  });
  check(marked.exact === "merely causal, a trace with no normative force",
        "the mark covers the reader's words and ENDS where the reader stopped",
        marked.exact);
  check(marked.color === "#5fb236" && marked.kind === "highlight",
        "and carries its Zotero colour and kind", marked.color + "/" + marked.kind);
  check(/the passage to press on/.test(marked.title) && /p\. 3/.test(marked.title),
        "the hover carries the comment and the printed page", marked.title.slice(0, 120));
  check(/underline: functions as a promise made to the future/.test(marked.painted),
        "an underline paints its own words, as an underline", marked.painted.slice(0, 160));
  check(/note — a thought pinned to the page/.test(marked.bars) &&
        !/underlined:|merely causal/.test(marked.bars),
        "a note, having no words, keeps the block bar at its page's beginning — alone",
        marked.bars.slice(0, 200));
  check(/5 marks/.test(marked.note) && /1 could not be placed/.test(marked.note) &&
        /1 carry no text/.test(marked.note),
        "unplaceable and wordless marks are counted, never dropped", marked.note);
  const span = await page.evaluate(() => {
    const ex = window.__ZOT_MATCH__.exact();
    const both = ex.find(e => /future self/.test(e.text) && /It binds/.test(e.text));
    const cross = ex.find(e => /essay closes/.test(e.text));
    return { both: both ? both.text : "", cross: cross ? cross.text : "" };
  });
  check(/^a promise made to the future self\./.test(span.both) &&
        /It binds because we hold ourselves$/.test(span.both) && !/to it/.test(span.both),
        "a mark crossing a paragraph break paints into the next paragraph — and stops",
        span.both);
  check(/^no normative force at all\./.test(span.cross) &&
        /The essay closes by refusing$/.test(span.cross.replace(/\s+/g, " ")) &&
        !/distinction/.test(span.cross),
        "a mark crossing a PRINTED page recovers its head from the page before",
        span.cross);

  await page.click("#mszotero");
  const off = await page.evaluate(() => ({
    marks: document.querySelectorAll("#mstext [data-zot-title]").length,
    exact: window.__ZOT_MATCH__.exact().length,
    note: document.getElementById("msnote").textContent
  }));
  check(off.marks === 0 && off.exact === 0 && off.note === "",
        "pressing again puts the marks away", JSON.stringify(off));

  // STORE IN ZOTERO, driven the way the menu drives it: the captured menu callback rings
  // the doorbell, the page assembles the bundle from what it holds, and the fake bridge
  // records what Rust would have been asked to store.
  await page.evaluate(() => window.__menu({ payload: "store-zotero" }));
  await page.waitForFunction(() => window.__storeArgs, { timeout: 5000 });
  const stored = await page.evaluate(() => {
    const a = window.__storeArgs;
    const b = window.ArgdownBundle.detach(a.bundle);
    return { key: a.key, filename: a.filename,
             files: b.files.map(f => f.path),
             sourceCarried: /merely causal, a trace/.test(b.files[0].text),
             mapCarried: /Memory is promissory/.test(b.argdown),
             note: document.getElementById("err").textContent };
  });
  check(stored.key === "AB12CD34" && /\.argdown$/.test(stored.filename),
        "the menu stores under the source's own key, as one .argdown",
        JSON.stringify({ key: stored.key, filename: stored.filename }));
  check(stored.files.length === 1 && stored.files[0] === "source/essay.md"
        && stored.sourceCarried && stored.mapCarried,
        "  and the bundle carries map and source together",
        JSON.stringify(stored.files));
  check(/Stored test\.argdown/.test(stored.note),
        "  and Zotero's answer is shown to the reader", stored.note.slice(0, 80));

  // WRITE-BACK, driven as a reader would: a real drag over the passage, then the button.
  // The matcher's edges are proven directly first — they are pure functions in the page.
  const edges = await page.evaluate(() => {
    const broken = [["estab-", 10, 700, 40, 711], ["lished", 42, 700, 70, 711],
                    ["practice", 74, 700, 120, 711]];
    const plain = [["The", 10, 700, 28, 711], ["established", 30, 700, 90, 711],
                   ["practice", 94, 700, 140, 711]];
    const joined = window.__ZOT_MATCH__.findWords("established practice", broken);
    const partial = window.__ZOT_MATCH__.findWords("stablished prac", plain);
    const absent = window.__ZOT_MATCH__.findWords("entirely different words", plain);
    return { joined: joined && joined.length, partial: partial && partial.length,
             absent: absent };
  });
  check(edges.joined === 3 && edges.partial === 2 && edges.absent === null,
        "the matcher joins printer-broken words and takes partial edge words, nothing else",
        JSON.stringify(edges));

  await page.evaluate(() => { window.__ZOT_MATCH__.absFor("source/essay.md",
                                                          "/fake/essay.md"); });
  const dragged = await dragSelect(page, 2, 180);
  check(dragged, "write-back: the drag selects and the offer appears", String(dragged));
  const offered = await page.evaluate(() => document.getElementById("mszothl").hidden);
  check(offered === false, "  Highlight in Zotero is offered beside Quote and Paraphrase",
        String(offered));
  await page.click("#mszothl");
  await page.waitForFunction(() => window.__hl, { timeout: 5000 });
  const hl = await page.evaluate(() => {
    const a = window.__hl;
    return { key: a.key, label: a.pageLabel, index: a.pageIndex,
             rects: a.rects, top: a.sortTop, text: a.text,
             note: document.getElementById("err").textContent };
  });
  check(hl.key === "AB12CD34" && hl.label === "2" && hl.index === 0,
        "the highlight lands on the right attachment and page",
        JSON.stringify({ key: hl.key, label: hl.label, index: hl.index }));
  check(/^Some will say/.test(hl.text),
        "  carrying the selected words themselves", hl.text.slice(0, 40));
  check(hl.rects.length === 1 && hl.rects[0][1] === 700 && hl.rects[0][3] === 711
        && hl.rects[0][0] === 43 && hl.top === 89,
        "  at the sidecar's exact rectangles, sorted from the page top",
        JSON.stringify({ rects: hl.rects, top: hl.top }));
  check(/Highlighted in Zotero, on p\. 2/.test(hl.note),
        "  and Zotero's answer is shown", hl.note.slice(0, 60));
  await ctx.close();
}

/* ------------------------------------------------------------- the voice declaration */
/* A wholly dramatised text declares itself once, whole (conventions §2): `voice:` in the
 * source's front matter, drawn on the orientation panel. The fixture carries an abstract
 * TOO, because the point worth proving is precedence — the declaration that stops a
 * misreading must win the panel over the courtesy summary. */
async function voiceChecks(browser) {
  const root = fs.mkdtempSync(path.join(tmp, "voice-"));
  fs.mkdirSync(path.join(root, "source"));
  fs.writeFileSync(path.join(root, "source", "satire.md"), [
    "---",
    'title: "A satire"',
    "abstract: >-",
    "  The proposer sets out his scheme and answers the objections to it.",
    "voice: >-",
    "  The argument mapped here is the proposer's, a persona the author does not hold.",
    "---",
    "",
    "I shall now humbly propose my own thoughts, which cannot be liable to the least objection.",
    ""
  ].join("\n"));
  fs.writeFileSync(path.join(root, "reading.argdown"), [
    "===",
    "defaults:",
    '    chapter: "source/satire.md"',
    "===",
    "",
    "[The scheme should be adopted]: The scheme \"cannot be liable to the least objection\". #reported {fidelity: \"compression\"}",
    "    <- [The scheme is monstrous]: The scheme is monstrous by design. {fidelity: \"imputation\"}",
    ""
  ].join("\n"));
  const out = path.join(root, "viewer.html");
  try {
    execFileSync("node", [BUILDER, path.join(root, "reading.argdown"),
                          "-o", out, "--source-root", root], { stdio: "pipe" });
  } catch (e) {
    check(false, "voice: the fixture viewer builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("file://" + out);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.waitForSelector("#map .alm-n", { timeout: 20000 });
  const offered = await page.evaluate(() => document.getElementById("abs").hidden);
  check(offered === false, "voice: the declaration is offered as orientation", String(offered));
  await page.click("#absbtn");
  const panel = await page.evaluate(() => ({
    label: document.getElementById("abslabel").textContent,
    body: document.getElementById("absbody").textContent,
    where: document.getElementById("abswhere").textContent
  }));
  check(panel.label === "The voice",
        "  and it wins the panel over the abstract beside it", panel.label);
  check(/persona the author does not hold/.test(panel.body),
        "  carrying the reconstructor's sentence", panel.body.slice(0, 90));
  check(/as the reconstructor read it/.test(panel.where),
        "  and saying whose reading it is", panel.where);
  await ctx.close();
}

/* ------------------------------------------------------------ the contents, floating */
/* The Manuscript pane's floating table of contents: the file's own headings behind one
 * header button, any section one click away, the current section marked as the reader
 * scrolls. Driven as a reader would — the button clicked, an entry clicked, the text
 * wheeled back up — and the counter-case proves the button absent on a file whose two
 * headings do not exist. */
async function tocChecks(browser) {
  const root = fs.mkdtempSync(path.join(tmp, "toc-"));
  fs.mkdirSync(path.join(root, "source"));
  const para = ("The argument advances by a distinction that the previous paragraph did " +
                "not yet need, and the reader is asked to hold both halves in mind. ");
  const sect = (n) => Array(8).fill(para + `(§${n})`).join("\n\n");
  fs.writeFileSync(path.join(root, "source", "long-essay.md"), [
    "---",
    'title: "A long essay"',
    "---",
    "",
    "<!-- CONVERTED TEXT - a converter comment the contents must skip. -->",
    "",
    "# The whole argument {#whole .unnumbered}",
    "",
    "[]{#a-bare-anchor.xhtml}",
    "",
    "::: chapter",
    "",
    sect(1),
    "",
    "## The first movement",
    "",
    sect(2),
    "",
    "## The second movement",
    "",
    sect(3),
    "",
    "<!-- p.7 begins here -->",
    "",
    "### A refinement of the second {#refine}",
    "",
    "The refinement is that memory binds as \"a promise made to the future self\".",
    "",
    sect(4),
    ""
  ].join("\n"));
  fs.writeFileSync(path.join(root, "reading.argdown"), [
    "===",
    "defaults:",
    '    chapter: "source/long-essay.md"',
    "===",
    "",
    "[Memory is promissory]: Memory binds as \"a promise made to the future self\". {fidelity: \"compression\"}",
    "    <- [Causal doubt]: Recollection may be merely causal. {fidelity: \"compression\"}",
    ""
  ].join("\n"));
  const out = path.join(root, "viewer.html");
  try {
    execFileSync("node", [BUILDER, path.join(root, "reading.argdown"),
                          "-o", out, "--source-root", root], { stdio: "pipe" });
  } catch (e) {
    check(false, "contents: the fixture viewer builds", String(e.message || e).slice(0, 200));
    return;
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("file://" + out);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.waitForSelector("#map .alm-n", { timeout: 20000 });
  await page.click('#panes [data-p="text"]');
  await page.waitForSelector("#mstoc[hidden]", { state: "attached", timeout: 10000 });
  const btn = await page.evaluate(() => document.getElementById("mstocbtn").hidden);
  check(btn === false, "contents: a file with headings offers the button", String(btn));

  // The pane reads as prose, not as pandoc notation: heading attributes are stripped
  // within their line, fences and bare anchors blanked -- and the line numbers hold,
  // which the claim placed AFTER all of it proves.
  const prose = await page.evaluate(() => {
    const h1 = document.querySelector("#mstext h1");
    return { h1: h1 ? h1.textContent : "(none)",
             scaffold: /::: chapter|\{#a-bare-anchor/.test(
               document.getElementById("mstext").textContent),
             placed: document.querySelectorAll("#mstext [data-l]").length > 0 };
  });
  check(/^The whole argument\s*$/.test(prose.h1) && !prose.scaffold && prose.placed,
        "  and the pane prints the text, never pandoc's scaffolding",
        JSON.stringify(prose));

  await page.click("#mstocbtn");
  await page.waitForSelector("#mstoc:not([hidden])", { timeout: 5000 });
  const list = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("#mstoc .toc-e")];
    return rows.map(r => ({
      text: r.querySelector(".toc-t").textContent,
      indent: r.querySelector(".toc-t").style.marginLeft,
      page: (r.querySelector(".toc-p") || {}).textContent || ""
    }));
  });
  check(list.length === 4, "  every heading is an entry, comments and front matter are not",
        String(list.length));
  check(list[0] && list[0].text === "The whole argument",
        "  the pandoc attributes are stripped from the entry", JSON.stringify(list[0]));
  check(list[3] && list[3].indent !== "" && list[3].indent !== list[1].indent,
        "  a deeper heading sits deeper in the list",
        JSON.stringify({ h2: list[1] && list[1].indent, h3: list[3] && list[3].indent }));
  check(list[3] && list[3].page === "p.7",
        "  and carries the printed page it falls on", JSON.stringify(list[3]));

  await page.click("#mstoc .toc-e:nth-child(4)");
  const gone = await page.evaluate(() => {
    const host = document.getElementById("mstext");
    const rows = document.querySelectorAll("#mstoc .toc-e");
    return { top: host.scrollTop, here: rows[3].classList.contains("is-here"),
             open: !document.getElementById("mstoc").hidden };
  });
  check(gone.top > 500 && gone.here && gone.open,
        "clicking an entry goes to its section, marks it, and keeps the list up",
        JSON.stringify(gone));

  const box = await page.locator("#mstext").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -1000000);
  await page.waitForTimeout(300);
  const spy = await page.evaluate(() => {
    const rows = document.querySelectorAll("#mstoc .toc-e");
    return { top: document.getElementById("mstext").scrollTop,
             first: rows[0].classList.contains("is-here"),
             last: rows[3].classList.contains("is-here") };
  });
  check(spy.top === 0 && spy.first && !spy.last,
        "wheeling back up moves the mark to the section under the reader's eyes",
        JSON.stringify(spy));

  await page.keyboard.press("Escape");
  const shut = await page.evaluate(() => ({
    hidden: document.getElementById("mstoc").hidden,
    aria: document.getElementById("mstocbtn").getAttribute("aria-expanded")
  }));
  check(shut.hidden && shut.aria === "false",
        "one Escape folds the list away, before it touches anything larger",
        JSON.stringify(shut));

  // THE LIST'S OWN × (15 Sep), and the button at the corner the list drops from: a button at
  // one edge opening a panel at the other read as two unrelated things.
  await page.click("#mstocbtn");
  await page.waitForSelector("#mstoc:not([hidden])", { timeout: 5000 });
  const corner = await page.evaluate(() => {
    const b = document.getElementById("mstocbtn").getBoundingClientRect();
    const h = document.querySelector("#ms > header").getBoundingClientRect();
    const t = document.getElementById("mstoc").getBoundingClientRect();
    const sel = document.getElementById("mschapter").getBoundingClientRect();
    return { btnLeft: b.left, mid: h.left + h.width / 2, selRight: sel.right,
             tocRight: t.right, headerRight: h.right };
  });
  check(corner.btnLeft > corner.mid && corner.btnLeft > corner.selRight &&
        corner.tocRight > corner.mid,
        "the Contents button sits at the right, where its list drops from",
        JSON.stringify(corner));
  await page.click("#mstocx");
  const byX = await page.evaluate(() => ({
    hidden: document.getElementById("mstoc").hidden,
    aria: document.getElementById("mstocbtn").getAttribute("aria-expanded")
  }));
  check(byX.hidden && byX.aria === "false",
        "  and the list's own × folds it away, the same fold as the button",
        JSON.stringify(byX));

  // THE COUNTER-CASE: one heading navigates nothing, so the button must not exist for
  // this reader at all.
  fs.writeFileSync(path.join(root, "source", "flat.md"),
    "# Only a title\n\nA text of plain paragraphs with nothing to list.\n\n" +
    "Recollection may be merely causal after all.\n");
  fs.writeFileSync(path.join(root, "flat.argdown"), [
    "===",
    "defaults:",
    '    chapter: "source/flat.md"',
    "===",
    "",
    "[Flat claim]: Recollection may be \"merely causal\" after all. {fidelity: \"compression\"}",
    "    <- [A doubt]: Or it may not. {fidelity: \"compression\"}",
    ""
  ].join("\n"));
  const out2 = path.join(root, "flat.html");
  try {
    execFileSync("node", [BUILDER, path.join(root, "flat.argdown"),
                          "-o", out2, "--source-root", root], { stdio: "pipe" });
    const p2 = await ctx.newPage();
    await p2.goto("file://" + out2);
    await p2.evaluate(() => {
      try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
    });
    await p2.waitForSelector("#map .alm-n", { timeout: 20000 });
    await p2.click('#panes [data-p="text"]');
    await p2.waitForSelector("#mstext .mline, #mstext [data-l]", { timeout: 10000 });
    const none = await p2.evaluate(() => document.getElementById("mstocbtn").hidden);
    check(none === true, "a file with one heading offers no Contents at all", String(none));
    await p2.close();
  } catch (e) {
    check(false, "contents: the counter-case builds", String(e.message || e).slice(0, 200));
  }
  await ctx.close();
}

/* ------------------------------------------------------------------ the bar stays home */
/* The map's control bar is absolutely positioned and sized to its content, and its hashtags
 * group is one non-wrapping row: on a file with several tags, beside a wide manuscript, the
 * bar grew past the map pane's edge and its last chips were drawn under the text next door
 * (15 Sep, a 358px map pane). Measured here on the Miller map — four hashtags plus
 * untagged — with the manuscript widened until the map is that narrow. */
async function barChecks(browser) {
  const miller = built.find(m => /miller/i.test(m.name));
  if (!miller) { check(false, "bar: the Miller sample built", "no Miller sample"); return; }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("file://" + miller.html);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.waitForSelector("#map .alm-bar [data-act='display']", { timeout: 20000 });
  await page.click('#panes [data-p="text"]');
  await page.waitForSelector("#mstext .mline, #mstext [data-l]", { timeout: 10000 });
  // The hashtags live under Display since 20 Oct 2026 (the Purpose episode). The promise is the
  // same and now covers the menu too: opened in a squeezed pane, it stays inside the pane.
  await page.click("#map .alm-bar [data-act='display']");
  const squeeze = async (w) => {
    // On the column, where the divider itself writes it.
    await page.evaluate((px) => {
      document.getElementById("side").style.setProperty("--ms-w", px + "px");
    }, w);
    await page.waitForTimeout(250);
    return page.evaluate(() => {
      const m = document.getElementById("map").getBoundingClientRect();
      const b = document.querySelector("#map .alm-bar").getBoundingClientRect();
      const f = document.querySelector("#map .alm-bar [data-role='facets']")
                        .getBoundingClientRect();
      const pop = document.querySelector("#map .alm-bar .alm-dpop").getBoundingClientRect();
      const chips = [...document.querySelectorAll("#map .alm-bar [data-role='facets'] button")]
        .map(c => c.getBoundingClientRect().right);
      return { map: Math.round(m.width), barRight: Math.round(b.right),
               popLeft: Math.round(pop.left), popRight: Math.round(pop.right), mapLeft: Math.round(m.left),
               mapRight: Math.round(m.right), tags: chips.length,
               lastChip: Math.round(Math.max(...chips)), rows: Math.round(f.height) };
    });
  };
  const narrow = await squeeze(920);
  check(narrow.map < 400 && narrow.tags >= 4,
        "bar: the map pane is squeezed to the reported width with several hashtags showing",
        JSON.stringify(narrow));
  check(narrow.barRight <= narrow.mapRight && narrow.lastChip <= narrow.mapRight &&
        narrow.popRight <= narrow.mapRight && narrow.popLeft >= narrow.mapLeft,
        "  and the control bar, and its Display menu with the chips, stay inside the map pane",
        JSON.stringify(narrow));
  check(narrow.rows > 30,
        "  because the hashtags wrap onto a second row rather than widening the bar",
        JSON.stringify(narrow));
  await ctx.close();
}

/* ------------------------------------------------------------------ exposition's three switches
 *
 * The précis, the shape layer and following the reading, each driven as a reader would drive it:
 * the arrangement chosen from its button, the switch clicked on the bar, the manuscript scrolled.
 * What is asserted is what each promises — Exposition opens at its first rung and Reasons gets
 * its own depth back; the shape layer is off until asked for and then draws; and a paused scroll
 * lights the claims of the passage being read. */
async function expositionChecks(browser) {
  const miller = built.find(m => /miller/i.test(m.name));
  if (!miller) { check(false, "exposition: the Miller sample built", "no Miller sample"); return; }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  /* HOW MANY CLICK HANDLERS EACH CLAIM'S BOX CARRIES, counted as they are added. A box outlives
   * renders, and its handlers used to be added on every paint: after R renders a click ran R of
   * them, and go-to-passage — which re-renders from inside the handler — doubled them each time.
   * The tenth jump on Miller took nine seconds. SHOWN ABLE TO FAIL, 26 Sep 2026: wiring the box
   * on every paint again reports "the busiest box carries 4 click handlers". */
  await ctx.addInitScript(() => {
    const orig = EventTarget.prototype.addEventListener;
    const clicks = new WeakMap();
    /** @type {any} */ (window).__boxClicks = 0;
    EventTarget.prototype.addEventListener = function (type, fn, o) {
      if (type === "click" && this instanceof Element && this.classList.contains("alm-n")) {
        const c = (clicks.get(this) || 0) + 1;
        clicks.set(this, c);
        /** @type {any} */ (window).__boxClicks = Math.max(/** @type {any} */ (window).__boxClicks, c);
      }
      return orig.call(this, type, fn, o);
    };
  });
  const page = await ctx.newPage();
  await page.goto("file://" + miller.html);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.waitForSelector("#map .alm-n", { timeout: 20000 });
  await page.click('#panes [data-p="text"]');
  await page.waitForSelector("#mstext [data-l]", { timeout: 10000 });
  const rung = () => page.evaluate(() => {
    const r = /** @type {HTMLInputElement|null} */ (document.querySelector("#map input.alm-range"));
    return r ? +r.value : null;
  });
  const reasonsDepth = await rung();
  check(!(await page.isVisible("#msfollow")),
        "exposition: follow is not offered in Reasons", "");

  await page.click('#view [data-v="exposition"]');
  await settleFor(page, 700);
  const first = await page.evaluate(() => ({
    boxes: document.querySelectorAll("#map .alm-n").length,
    shapeClass: document.querySelector("#map svg").classList.contains("alm-shape"),
    sparks: document.querySelectorAll("#map .alm-spark *").length,
    footer: /** @type {HTMLElement} */ (document.getElementById("shape")).hidden,
    button: !!document.querySelector("#map .alm-bar [data-role='shape']:not([hidden]) button")
  }));
  check(await rung() === 0, "exposition: the first entry opens at the précis rung",
        String(await rung()));
  check(!first.shapeClass && first.sparks === 0 && first.footer && first.button,
        "  with the shape layer off, and its switch on the bar", JSON.stringify(first));
  // Left at the précis, Reasons gets its own depth back; and the précis is a first visit's
  // opening, so coming back to Exposition leaves the depth where the reader has it.
  await page.click('#view [data-v="reasons"]');
  await settleFor(page, 600);
  check(await rung() === reasonsDepth, "  and going back to Reasons gives Reasons its depth back",
        JSON.stringify({ reasonsDepth, now: await rung() }));
  await page.click('#view [data-v="exposition"]');
  await settleFor(page, 600);
  check(await rung() === reasonsDepth, "  and a second visit does not impose the précis again",
        String(await rung()));

  await clickBarButton(page, "Shape");
  await settleFor(page, 500);
  const on = await page.evaluate(() => ({
    shapeClass: document.querySelector("#map svg").classList.contains("alm-shape"),
    sparks: document.querySelectorAll("#map .alm-spark *").length,
    footer: /** @type {HTMLElement} */ (document.getElementById("shape")).hidden,
    pressed: document.querySelector("#map .alm-bar [data-act='shape']").getAttribute("aria-pressed")
  }));
  check(on.shapeClass && on.sparks > 0 && !on.footer && on.pressed === "true",
        "  and switching shape on draws the sparklines and the footer line", JSON.stringify(on));
  await clickBarButton(page, "Shape");
  await settleFor(page, 300);
  const off = await page.evaluate(() => document.querySelectorAll("#map .alm-spark *").length);
  check(off === 0, "  and off again takes them away", String(off));

  // FOLLOWING needs claims on screen to light, so the map is taken to its last rung first:
  // at the précis only each section's head is drawn, and the passage in view may not hold one.
  await page.evaluate(() => {
    const r = /** @type {HTMLInputElement} */ (document.querySelector("#map input.alm-range"));
    r.value = r.max;
    r.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settleFor(page, 500);
  check(await page.isVisible("#msfollow"), "exposition: follow is offered beside the text", "");
  await page.click("#msfollow");
  /* SCROLLED WITH THE WHEEL, a stop at a time, and every distinct set of lit claims counted.
   * Miller's judgment is one long numbered list, which is what this needs: a paragraph inside a
   * list item measured its `offsetTop` from the item, and following stalled at the first one —
   * two sets lit over the whole text. SHOWN ABLE TO FAIL, 26 Sep 2026: with `topWithin` put back
   * to `offsetTop - host.offsetTop` this reports two sets, not dozens. */
  const lit = async () => page.evaluate(() =>
    [...document.querySelectorAll("#map .alm-n.is-lit")].map(b => b.dataset.id).sort().join(","));
  const text = await page.locator("#mstext").boundingBox();
  await page.mouse.move(text.x + text.width / 2, text.y + text.height / 2);
  const seen = new Set();
  for (let stop = 0; stop < 40; stop++) {
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(260);
    const now = await lit();
    if (now) seen.add(now);
  }
  check(seen.size >= 8, "  and scrolling the manuscript lights each passage's claims in turn",
        `${seen.size} distinct sets lit`);

  /* GOING TO A CLAIM'S PASSAGE, for every claim on screen, from a pane scrolled to the top: the
   * passage it lands on must be in view. The same measurement as following, and the same fault
   * under it — shift-clicking a claim from Miller's numbered paragraphs said "the paragraph it
   * came from" and left the pane 13,000px short. Shift+Enter on the focused claim is the
   * keyboard's form of the shift-click and takes the same path, without panning the map to
   * reach each box. SHOWN ABLE TO FAIL with the same reversion as above. */
  await page.click("#msfollow");     // off: this scrolls the pane itself
  // Checked BEFORE the jumps below, which the defect makes exponential: with it back, the loop
  // never finishes. A dozen renders have happened by now (arrangements, shape, the rung).
  const most = await page.evaluate(() => /** @type {any} */ (window).__boxClicks);
  check(most === 1, "exposition: after a dozen renders each claim still answers a click once",
        `the busiest box carries ${most} click handlers`);
  if (most !== 1) { await ctx.close(); return; }
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll("#map .alm-n[data-id]")].map(b => b.dataset.id));
  let tried = 0, nested = 0;
  const missed = [];
  for (const id of ids) {
    await page.evaluate(i => {
      document.getElementById("mstext").scrollTop = 0;
      document.querySelectorAll("#mstext .hit").forEach(e => e.classList.remove("hit"));
      /** @type {HTMLElement} */ (document.querySelector(`#map .alm-n[data-id="${i}"]`))
        .focus({ preventScroll: true });
    }, id);
    await page.keyboard.press("Shift+Enter");
    await page.waitForTimeout(60);
    const r = await page.evaluate(() => {
      const h = document.getElementById("mstext");
      const hit = h.querySelector(".hit");
      if (!hit) return null;
      const a = h.getBoundingClientRect(), b = hit.getBoundingClientRect();
      return { inView: b.bottom > a.top && b.top < a.bottom,
               nested: !!(hit.parentElement && hit.parentElement.closest("#mstext [data-l]")) };
    });
    if (!r) continue;
    tried++;
    if (r.nested) nested++;
    if (!r.inView) missed.push(id + (r.nested ? " (inside a list)" : ""));
  }
  check(tried >= 20 && nested > 0 && !missed.length,
        "exposition: going to a claim's passage lands it in view, inside a list too",
        JSON.stringify({ tried, nested, missed: missed.slice(0, 8) }));

  await page.click('#view [data-v="reasons"]');
  await settleFor(page, 600);
  check(!(await page.isVisible("#msfollow")), "exposition: follow leaves with Exposition", "");
  await ctx.close();
}

/* ------------------------------------------------------------------ cards, pages, connectors
 *
 * The rows' paragraph cards, and the column cut into pages across a wide pane, on Tooming --
 * long enough for several pages and with relations reaching across them. Driven as a reader
 * drives it: the layout chosen on the bar, the pointer moved onto a claim, a stub clicked. And a
 * narrow pane, where the column must stay one column. */
async function pagesChecks(browser) {
  const tooming = built.find(m => /tooming/i.test(m.name));
  if (!tooming) { check(false, "pages: the Tooming sample built", "no Tooming sample"); return; }
  const open = async (width, withText) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await ctx.newPage();
    await page.goto("file://" + tooming.html);
    await page.evaluate(() => {
      try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
    });
    await page.reload();
    await page.waitForSelector("#map .alm-n", { timeout: 20000 });
    if (withText) {
      await page.click('#panes [data-p="text"]');
      await page.waitForSelector("#mstext [data-l]", { timeout: 10000 });
    }
    await page.click('#view [data-v="exposition"]');
    await settleFor(page, 800);
    await page.evaluate(() => {
      const r = /** @type {HTMLInputElement} */ (document.querySelector("#map input.alm-range"));
      r.value = r.max;
      r.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settleFor(page, 900);
    return { ctx, page };
  };
  const { ctx, page } = await open(1600);
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll("#map .alm-card")].map(c => c.textContent.trim()));
  check(cards.length > 20 && cards.every(t => /^¶ \d+/.test(t)),
        "pages: in rows, every paragraph's claims sit on a card numbered with its paragraph",
        `${cards.length} cards: ${cards.slice(0, 6).join(" | ")}`);

  await page.click('#map [data-act="display"]');   // flow lives under Display (20 Oct 2026)
  await page.click('#map [data-act="layout"][data-col="1"]');
  await settleFor(page, 1500);
  const laid = await page.evaluate(() => ({
    cards: document.querySelectorAll("#map .alm-card").length,
    cont: document.querySelectorAll('#map .alm-g[data-id^="cont:"]').length,
    conns: document.querySelectorAll("#map .alm-conn").length,
    open: document.querySelectorAll("#map .alm-conn.is-open").length
  }));
  check(laid.cards === 0 && laid.cont > 0 && laid.conns > 0 && laid.open === 0,
        "  and the column, on a wide pane, is cut into pages, with connectors drawn closed",
        JSON.stringify(laid));

  // THE POINTER ON A CLAIM opens its connectors: a real move, onto a claim that has one and is
  // on screen, then away again.
  const target = await page.evaluate(() => {
    for (const c of document.querySelectorAll("#map .alm-conn")) {
      const box = document.querySelector(`#map .alm-n[data-id="${/** @type {HTMLElement} */ (c).dataset.from}"]`);
      if (!box) continue;
      const r = box.getBoundingClientRect();
      if (r.left > 10 && r.right < innerWidth - 10 && r.top > 60 && r.bottom < innerHeight - 120)
        return { x: r.left + r.width / 2, y: r.top + r.height / 2,
                 from: /** @type {HTMLElement} */ (c).dataset.from, to: /** @type {HTMLElement} */ (c).dataset.to };
    }
    return null;
  });
  check(!!target, "  a claim with a connector is on screen to point at", "");
  if (target) {
    await page.mouse.move(target.x, target.y);
    await page.waitForTimeout(200);
    const shown = await page.evaluate(t => [...document.querySelectorAll("#map .alm-conn.is-open")]
      .some(c => /** @type {HTMLElement} */ (c).dataset.from === t.from), target);
    await page.mouse.move(5, 450);
    await page.waitForTimeout(200);
    const hidden = await page.evaluate(() => document.querySelectorAll("#map .alm-conn.is-open").length);
    check(shown && hidden === 0, "  pointing at the claim draws its connector's whole line, and away hides it",
          JSON.stringify({ shown, hidden }));
    // A STUB IS A WAY THERE: click the stub on this claim, and the other end is selected and on
    // screen.
    const stub = await page.evaluate(t => {
      const c = [...document.querySelectorAll("#map .alm-conn")]
        .find(x => /** @type {HTMLElement} */ (x).dataset.from === t.from);
      const d = c && c.querySelector('.alm-conn-stub[data-end="from"] .alm-conn-dot');
      if (!d) return null;
      const r = d.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, to: /** @type {HTMLElement} */ (c).dataset.to };
    }, target);
    if (stub) {
      await page.mouse.click(stub.x, stub.y);
      await settleFor(page, 900);
      const there = await page.evaluate(to => {
        const box = document.querySelector(`#map .alm-n[data-id="${to}"]`);
        if (!box) return null;
        const r = box.getBoundingClientRect();
        return { lit: box.classList.contains("is-lit"),
                 onScreen: r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight };
      }, stub.to);
      check(!!there && there.lit && there.onScreen,
            "  and clicking its stub goes to the claim at the other end", JSON.stringify(there));
    } else check(false, "  and clicking its stub goes to the claim at the other end", "no stub found");
  }

  // ZOOMED, THE PAGES ARE CUT AGAIN FOR THE NEW SIZE (James, 29 Sep 2026): each still as tall as
  // the pane, so the reader reads down a page without scrolling at whatever size they chose; and
  // Fit puts back the cut the column opened with. Driven by the keyboard's Ctrl = and Ctrl 0.
  // Mutation: drop `scheduleReflow` from zoomAt -> the zoomed pages run off the bottom.
  const pageShape = () => page.evaluate(() => {
    const vp = /** @type {HTMLElement} */ (document.querySelector("#map .alm-viewport"));
    const k = +(/scale\(([\d.]+)\)/.exec(vp.style.transform) || [0, 1])[1];
    const cols = {};
    for (const n of document.querySelectorAll("#map .alm-n")) {
      const r = n.getBoundingClientRect(), c = Math.round(r.left / (300 * k));
      (cols[c] = cols[c] || []).push(r);
    }
    const tallest = Math.max(...Object.values(cols).map(rs => Math.max(...rs.map(r => r.bottom)) - Math.min(...rs.map(r => r.top))));
    return { k, tallest, pane: document.getElementById("map").clientHeight,
             cont: document.querySelectorAll('#map .alm-g[data-id^="cont:"]').length };
  });
  const opened = await pageShape();
  await page.mouse.move(800, 450);
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Control+Equal"); await page.waitForTimeout(60); }
  await page.waitForTimeout(1600);
  const zoomed = await pageShape();
  check(zoomed.k > opened.k * 1.5 && zoomed.cont > opened.cont && zoomed.tallest <= zoomed.pane,
        "  zoomed in from the keyboard, the column is cut into more, shorter pages, each within the pane",
        JSON.stringify({ opened, zoomed }));
  await page.keyboard.press("Control+0");
  await page.waitForTimeout(1600);
  const fitted = await pageShape();
  check(fitted.cont === opened.cont && Math.abs(fitted.k - opened.k) < 0.01,
        "  and Ctrl 0 fits it again, cut as it opened", JSON.stringify(fitted));
  await ctx.close();

  // A NARROW PANE keeps the one column: the map squeezed beside a wide Manuscript, to less
  // than two pages' width. (Beside the Manuscript at its own width on a 1280 window the map is
  // 793px, which does hold two pages at reading size, and gets them.)
  const narrow = await open(1280, true);
  await narrow.page.evaluate(() => {
    document.getElementById("side").style.setProperty("--ms-w", "760px");
  });
  await settleFor(narrow.page, 300);
  await narrow.page.click('#map [data-act="display"]');
  await narrow.page.click('#map [data-act="layout"][data-col="1"]');
  await settleFor(narrow.page, 1500);
  const one = await narrow.page.evaluate(() => ({
    cont: document.querySelectorAll('#map .alm-g[data-id^="cont:"]').length,
    conns: document.querySelectorAll("#map .alm-conn").length }));
  const mapW = await narrow.page.evaluate(() => document.getElementById("map").clientWidth);
  check(one.cont === 0 && one.conns === 0, "pages: a narrow pane keeps the single column",
        JSON.stringify({ ...one, mapW }));
  await narrow.ctx.close();
}

/* ------------------------------------------------------------------ edge hints */
/* WHERE A LINE LEAVES THE SCREEN, THE CLAIM AT ITS FAR END IS NAMED (27 Nov 2026). Driven as a
 * reader drives it: zoom with the wheel and drag the canvas, then ask the page which lines run
 * from a claim in view to one out of it -- read off the drawn lines, not the renderer's own list
 * -- and require a name at the edge for each. Then click a name and require the camera to go. */
async function edgeHintChecks(browser, maps) {
  const m = maps.find(x => /wilson-2023/i.test(x.name));
  if (!m) { check(false, "edge hints: the Wilson sample is built"); return; }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto("file://" + m.html);
  await page.evaluate(() => {
    try { localStorage.setItem("ipsissima.walkthrough.v1", "seen"); localStorage.setItem("ipsissima.questionfirst.v1", "off"); } catch (e) { void e; }
  });
  await page.reload();
  await page.waitForSelector(".alm-n", { timeout: 20000 });
  await page.waitForTimeout(900);
  const count = () => page.evaluate(() => document.querySelectorAll(".alm-ehint").length);
  check(await count() === 0, "edge hints: none while the whole map is in view");

  const svg = await page.locator(".alm-svg").boundingBox();
  await page.mouse.move(svg.x + svg.width * 0.25, svg.y + svg.height * 0.3);
  for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(40); }
  await page.waitForTimeout(400);
  // Drag from bare canvas: a point no box, line or control is under.
  const start = await page.evaluate(() => {
    const r = document.querySelector(".alm-svg").getBoundingClientRect();
    for (let y = r.top + r.height * 0.75; y > r.top + 60; y -= 17)
      for (let x = r.left + r.width * 0.5; x < r.right - 30; x += 23) {
        const t = document.elementFromPoint(x, y);
        if (t && (t.classList.contains("alm-svg") || t.closest(".alm-layer-groups"))) return { x, y };
      }
    return null;
  });
  if (!start) { check(false, "edge hints: bare canvas to drag from"); await ctx.close(); return; }
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(start.x + i * 22, start.y + i * 2);
  await page.mouse.up();
  await page.waitForTimeout(300);

  const seen = await page.evaluate(() => {
    const r = document.querySelector(".alm-svg").getBoundingClientRect();
    const bar = document.querySelector(".alm-bar");
    const bottom = bar && !bar.hidden ? Math.min(r.bottom, bar.getBoundingClientRect().top) : r.bottom;
    // CLEARLY in and clearly out: a margin either side of the edge, so this does not argue with
    // the renderer about a line ending on the boundary itself.
    const deepIn = p => p.x > r.left + 60 && p.x < r.right - 60 && p.y > r.top + 90 && p.y < bottom - 30;
    const out = p => p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom;
    const scr = (path, len) => {
      const p = path.getPointAtLength(len), m = path.getScreenCTM();
      return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
    };
    const want = new Set();
    for (const path of document.querySelectorAll("path.alm-e[data-from]")) {
      if (!path.getAttribute("d")) continue;
      const L = path.getTotalLength();
      const a = scr(path, 0), b = scr(path, L);
      if (deepIn(a) && out(b)) want.add(path.dataset.to);
      if (deepIn(b) && out(a)) want.add(path.dataset.from);
    }
    const hints = [...document.querySelectorAll(".alm-ehint")].map(g => ({
      far: g.dataset.far, text: g.querySelector("text").textContent,
      box: (() => { const b = g.querySelector("text").getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })() }));
    return { want: [...want], hints };
  });
  const named = new Set(seen.hints.map(h => h.far));
  check(seen.want.length > 0, "edge hints: the zoomed, panned map has lines running off the screen",
        JSON.stringify(seen));
  check(seen.want.every(id => named.has(id)),
        "edge hints: every line from a claim in view to one out of it names the far claim at the edge",
        JSON.stringify({ want: seen.want, named: [...named] }));
  check(seen.hints.every(h => h.text && h.box.w > 0),
        "edge hints: each one is drawn with a name");

  if (seen.hints.length) {
    const h = seen.hints[0];
    await page.mouse.click(h.box.x + h.box.w / 2, h.box.y + h.box.h / 2);
    await page.waitForTimeout(1100);
    const there = await page.evaluate((far) => {
      const r = document.querySelector(".alm-svg").getBoundingClientRect();
      const n = document.querySelector(`.alm-n[data-id="${CSS.escape(far)}"]`);
      if (!n) return null;
      const b = n.getBoundingClientRect();
      return { inView: b.x + b.width / 2 > r.left && b.x + b.width / 2 < r.right &&
                       b.y + b.height / 2 > r.top && b.y + b.height / 2 < r.bottom };
    }, h.far);
    check(there && there.inView, "edge hints: clicking one brings the claim it names into view",
          JSON.stringify({ hint: h, there }));
  }
  await ctx.close();
}

/* The feature checks, each with its own context. The part each belongs to balances the two
 * halves by time as measured on 21 Nov 2026 (seconds beside each); the card steps need the
 * viewers the per-map pass built, so they run in the light part. */
/** @type {[string, (b: any) => Promise<void>, number][]} */
const GROUPS = [
  ["checks1", barChecks, 1], ["checks1", pagesChecks, 12], ["checks1", expositionChecks, 21],
  ["checks1", keyChecks, 11], ["checks1", genTextChecks, 3], ["checks2", studyChecks, 6],
  ["checks2", compareChecks, 5], ["checks1", zoteroChecks, 15], ["checks2", voiceChecks, 1],
  ["checks2", tocChecks, 3], ["checks2", navChecks, 2], ["checks2", editorChecks, 3],
  ["checks2", mechanismEditorChecks, 2], ["checks2", bridgePanelChecks, 2],
  ["light", b => cardStepsChecks(b, built), 5],
  ["light", b => edgeHintChecks(b, built), 3],
  ["checks2", chainNodeChecks, 3], ["checks2", refClickChecks, 1], ["checks2", hiddenFirstLayoutChecks, 3],
  ["checks2", quoteChecks, 4], ["checks2", guidedChecks, 4], ["checks2", exportChecks, 3],
  ["checks2", mobileChecks, 3], ["checks2", phonePanelChecks, 3]
];
for (const [part, run] of GROUPS) if (PART === "all" || PART === part) await run(browser);
await browser.close();
if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });

const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\n[${PART}] ${built.length} maps, ${panels} panels, ${SCHEMES.length ? SCHEMES.join(" and ") + " scheme" + (SCHEMES.length > 1 ? "s" : "") : "no per-map pass"}, ` +
            `${proved} invariants proved able to fail — ${checks} checks in ${secs}s ` +
            `(${(tBuild / 1000).toFixed(1)}s of it building)`);
if (fails) {
  console.log(`\n${fails} FAILED:`);
  for (const f of failures) console.log("  FAIL  " + f);
  process.exit(1);
}
console.log("all rendered invariants held");
