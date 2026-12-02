import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { forBrowser, loadData } from "@/lib/data";

const DATA_DIR = path.join(__dirname, "..", "data");
const SAMPLE_DIR = path.join(DATA_DIR, "sample");

const tempDirs: string[] = [];
const removeTempDirs = () => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
};

/** A data dir holding only the tracked sample, as on a fresh checkout. */
function sampleOnlyDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "kcne-data-"));
  tempDirs.push(dir);
  cpSync(SAMPLE_DIR, path.join(dir, "sample"), { recursive: true });
  return dir;
}

/** A data dir with a "real" export (copied from the sample) next to the sample. */
function realExportDir(manifestPatch: Record<string, unknown> = {}): string {
  const dir = sampleOnlyDir();
  for (const name of ["openings.json", "metrics.json", "opening_soon.json"]) cpSync(path.join(SAMPLE_DIR, name), path.join(dir, name));
  const manifest = JSON.parse(readFileSync(path.join(SAMPLE_DIR, "manifest.json"), "utf8"));
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...manifest, ...manifestPatch }));
  return dir;
}

type Row = Record<string, unknown>;

/** Rewrite openings.json in dir. */
function patchOpenings(dir: string, patch: (rows: Row[]) => Row[]): void {
  const file = path.join(dir, "openings.json");
  writeFileSync(file, JSON.stringify(patch(JSON.parse(readFileSync(file, "utf8")))));
}

describe("loadData", () => {
  afterEach(removeTempDirs);

  it("falls back to the sample when the real export is absent", () => {
    const data = loadData(sampleOnlyDir());
    expect(data.isSample).toBe(true);
    expect(data.openings.length).toBe(data.manifest.row_count);
  });

  it("uses the real export when present", () => {
    expect(loadData(realExportDir()).isSample).toBe(false);
  });

  describe("with REQUIRE_EXPORT=1 (the daily production build)", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("refuses to fall back to the sample", () => {
      vi.stubEnv("REQUIRE_EXPORT", "1");
      expect(() => loadData(sampleOnlyDir())).toThrow(/real export is required.*transform\/export\.py/);
    });

    it("loads a full real export normally", () => {
      vi.stubEnv("REQUIRE_EXPORT", "1");
      expect(loadData(realExportDir()).isSample).toBe(false);
    });
  });

  it("rejects an unknown manifest schema_version", () => {
    expect(() => loadData(realExportDir({ schema_version: 999 }))).toThrow(/schema_version/);
  });

  it("rejects a partial real export instead of mixing it with the sample", () => {
    const dir = sampleOnlyDir();
    cpSync(path.join(SAMPLE_DIR, "openings.json"), path.join(dir, "openings.json"));
    expect(() => loadData(dir)).toThrow(/partial export/);
  });

  it("rejects an openings row missing a mart column", () => {
    const dir = realExportDir();
    patchOpenings(dir, (rows) => rows.map((r, i) => (i === 0 ? { ...r, why: undefined } : r)));
    expect(() => loadData(dir)).toThrow(/missing column\(s\) why/);
  });

  it.each(["restaurant_id", "rank", "why"])("rejects a null %s (not-null in the mart)", (column) => {
    const dir = realExportDir();
    patchOpenings(dir, (rows) => rows.map((r, i) => (i === 0 ? { ...r, [column]: null } : r)));
    expect(() => loadData(dir)).toThrow(new RegExp(`row 0: null ${column}`));
  });

  it("rejects an old schema v1 export (before opening_soon.json)", () => {
    expect(() => loadData(realExportDir({ schema_version: 1 }))).toThrow(/schema_version 1 is unknown/);
  });

  it("rejects opening_soon.json that disagrees with the manifest count", () => {
    expect(() => loadData(realExportDir({ opening_soon_count: 99 }))).toThrow(/opening_soon\.json has 3 rows, manifest says 99/);
  });

  it("rejects an Opening soon row missing a mart column", () => {
    const dir = realExportDir();
    const file = path.join(dir, "opening_soon.json");
    const rows = JSON.parse(readFileSync(file, "utf8"));
    delete rows[0].why;
    writeFileSync(file, JSON.stringify(rows));
    expect(() => loadData(dir)).toThrow(/opening_soon\.json row 0: missing column\(s\) why/);
  });

  it("accepts an empty Opening soon list", () => {
    const dir = realExportDir({ opening_soon_count: 0 });
    writeFileSync(path.join(dir, "opening_soon.json"), "[]");
    expect(loadData(dir).openingSoon).toEqual([]);
  });

  it("rejects openings that disagree with the manifest row_count", () => {
    const dir = realExportDir();
    patchOpenings(dir, (rows) => rows.slice(1));
    expect(() => loadData(dir)).toThrow(/manifest says/);
  });
});

describe("sample openings", () => {
  const { openings, metrics } = loadData(sampleOnlyDir());
  afterAll(removeTempDirs);

  it("has the mart's not-null and accepted-value guarantees", () => {
    expect(openings.length).toBeGreaterThan(0);
    for (const o of openings) {
      expect(o.restaurant_id).toBeTruthy();
      expect(Number.isInteger(o.rank)).toBe(true);
      expect(o.why).toBeTruthy();
      expect(["restaurant", "cafe_bakery_dessert", "food_hall_stall", "food_truck"]).toContain(o.category);
      expect(["claude", "override"]).toContain(o.source);
      expect(o.opening_type).not.toBe("ownership_transfer");
      expect(o.replaces_name !== null).toBe(o.opening_type === "new_concept");
      expect(o.score).toBeGreaterThanOrEqual(0);
      expect(o.score).toBeLessThanOrEqual(100);
      expect(Array.isArray(o.red_violations)).toBe(true);
    }
  });

  it("is ordered by rank with unique ids", () => {
    expect(openings.map((o) => o.rank)).toEqual(openings.map((_, i) => i + 1));
    expect(new Set(openings.map((o) => o.restaurant_id)).size).toBe(openings.length);
  });

  it("has metrics consistent with the openings", () => {
    expect(metrics.opened_last_180_days).toBe(openings.length);
    expect(typeof metrics.opened_last_30_days).toBe("number");
  });
});

describe("sample Opening soon", () => {
  const { openingSoon } = loadData(sampleOnlyDir());
  afterAll(removeTempDirs);

  it("is ranked newest application first, with the app-facing columns only", () => {
    expect(openingSoon.map((o) => o.rank)).toEqual(openingSoon.map((_, i) => i + 1));
    const dates = openingSoon.map((o) => o.application_date);
    expect([...dates].sort().reverse()).toEqual(dates);
    for (const o of openingSoon) {
      expect(o.why).toMatch(/licence on /);
      expect(Object.keys(o).some((k) => k.includes("licensee"))).toBe(false); // owner decision
    }
  });
});

describe("forBrowser", () => {
  it("keeps every visit's date, result and points but drops its violations", () => {
    const [o] = loadData(sampleOnlyDir()).openings.filter((x) => x.inspection_history.some((v) => v.violations.length));
    const b = forBrowser(o);
    const visit = (v: { date: string; type: string; result: string | null; score: number | null; red_points: number }) =>
      [v.date, v.type, v.result, v.score, v.red_points];
    expect(b.inspection_history.map(visit)).toEqual(o.inspection_history.map(visit));
    expect(b.inspection_history.every((v) => v.violations.length === 0)).toBe(true);
    expect(o.inspection_history.some((v) => v.violations.length)).toBe(true); // the original is untouched
  });
});
