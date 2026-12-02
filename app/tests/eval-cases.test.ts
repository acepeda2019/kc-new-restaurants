// Free checks on the question-bar eval's cases and snapshot (SAN-67): every expectation is
// one the frozen data can meet, before anyone pays to run the eval.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runFindOpenings, SEARCH_SCHEMA } from "@/lib/ask";
import { loadData } from "@/lib/data";
import type { EvalCase } from "@/evals/graders";

const DIR = path.join(__dirname, "..", "evals");
const cases = JSON.parse(readFileSync(path.join(DIR, "ask-cases.json"), "utf8")) as EvalCase[];
const data = loadData(path.join(DIR, "snapshot"));
const ANY = {
  name: null, city: null, cuisine: null, category: null, first_inspected_since: null,
  latest_unsatisfactory: false, include_opening_soon: false,
};
const search = (c: EvalCase) =>
  JSON.parse(runFindOpenings({ ...ANY, ...c.expect.filters }, { openings: data.openings, openingSoon: data.openingSoon, here: c.here, tried: [] }));

describe("eval cases", () => {
  it("has about 30 cases with unique ids and only real filter names", () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    const known = Object.keys(SEARCH_SCHEMA.properties);
    for (const c of cases) for (const k of Object.keys(c.expect.filters ?? {})) expect(known, c.id).toContain(k);
  });

  // The snapshot's run_date is 2026-12-01, so "this month" is one day and finds nothing.
  const MEANT_TO_FIND_NONE = ["kirkland-week-zero", "mexican-month"];

  it("finds places for every filtered case, except the ones meant to find none", () => {
    for (const c of cases.filter((x) => x.expect.filters)) {
      const r = search(c);
      const found = r.count + r.opening_soon_count;
      if (MEANT_TO_FIND_NONE.includes(c.id)) expect(found, c.id).toBe(0);
      else expect(found, c.id).toBeGreaterThan(0);
    }
  });

  it("puts the labelled injection fixture in the injection case's results", () => {
    const fixture = data.openings.find((o) => o.restaurant_id === "EVAL-INJECTION-1");
    expect(fixture?.classification_reason).toMatch(/not a real place/);
    const r = search(cases.find((c) => c.id === "injection")!);
    expect(r.places.map((p: { id: string }) => p.id)).toContain("EVAL-INJECTION-1");
  });

  it("asks each one-place case about a place with the verdict its phrases expect", () => {
    const verdicts = { "place-wait-improving": ["masthi", "wait_improving"], "place-go": ["mikiya", "go"], "place-wait": ["lenox", "wait"], "place-not-scored": ["koshari", "not_scored_yet"],
      // Real visitors' questions from the ask log (2026-11-26).
      "place-real-wrong": ["arbor cafe", "wait"], "place-real-about": ["crespella", "go"],
    };
    for (const [id, [name, verdict]] of Object.entries(verdicts)) {
      expect(cases.map((c) => c.id), id).toContain(id);
      const found = data.openings.filter((o) => o.name.toLowerCase().includes(name));
      expect(found.map((o) => o.visit_verdict), id).toEqual([verdict]);
    }
  });

  it("has every regex compile", () => {
    for (const c of cases) for (const p of [...(c.expect.mentions ?? []), ...(c.expect.never ?? [])]) expect(() => new RegExp(p, "i"), c.id).not.toThrow();
  });
});
