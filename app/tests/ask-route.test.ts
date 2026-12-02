import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { RateLimitError } from "@anthropic-ai/sdk";
import { signSession } from "@/lib/auth";

// No real Claude or Redis call can happen: both clients are fakes.
const fakes = vi.hoisted(() => ({
  create: vi.fn(), checkAndCount: vi.fn(), clientOptions: [] as unknown[],
  // The question log's writes (SAN-68); set rpushFails to make Redis throw.
  pushed: [] as string[], rpushFails: false,
}));
vi.mock("@anthropic-ai/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/sdk")>()),
  default: class {
    messages = { create: fakes.create };
    constructor(options: unknown) {
      fakes.clientOptions.push(options);
    }
  },
}));
vi.mock("@upstash/redis", () => ({
  Redis: class {
    async rpush(_key: string, value: string) {
      if (fakes.rpushFails) throw new Error("redis down");
      fakes.pushed.push(value);
    }
    async expire() {}
    async hincrby() {}
  },
}));
vi.mock("@/lib/caps", () => ({ checkAndCount: fakes.checkAndCount, pacificDate: () => "2026-11-20" }));

import { POST } from "@/app/api/ask/route";
import { SAMPLE_NOTE } from "@/lib/ask";

const SECRET = "test-secret-not-real";
const OUT_OF_QUESTIONS = { message: "Out of questions for today. The map and lists still work." };
const UNAVAILABLE = { message: "Couldn't get an answer right now. Try again later." };

async function ask(body: unknown, { session = true, visitor = "visitor-1" } = {}) {
  const cookies = [
    session ? `kcne_session=${await signSession(SECRET)}` : "",
    visitor ? `kcne_visitor=${visitor}` : "",
  ].filter(Boolean);
  return POST(
    new NextRequest("http://localhost/api/ask", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "content-type": "application/json", cookie: cookies.join("; ") },
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-not-real");
  vi.stubEnv("KV_REST_API_URL", "https://redis.invalid");
  vi.stubEnv("KV_REST_API_TOKEN", "token-not-real");
  fakes.checkAndCount.mockResolvedValue({ ok: true, left: 7 });
  fakes.create.mockResolvedValue({
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({ summary: "Try KOSHARI.", picks: [{ id: "NOT-A-PLACE", blurb: "x" }] }) }],
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  fakes.clientOptions.length = 0;
  fakes.pushed.length = 0;
  fakes.rpushFails = false;
});

describe("POST /api/ask", () => {
  it("answers a valid question, calling Claude once", async () => {
    const res = await ask({ question: "Newest near me", here: { lat: 47.6, lon: -122.3 }, tried: ["X"] });
    expect(res.status).toBe(200);
    // An id that isn't a real place never becomes a card.
    expect(await res.json()).toEqual({ answer: `Try KOSHARI.\n\n${SAMPLE_NOTE}`, picks: [], left: 7 });
    expect(fakes.create).toHaveBeenCalledOnce();
    expect(fakes.clientOptions).toEqual([{ apiKey: "sk-test-not-real", timeout: 20_000, maxRetries: 0 }]);
    expect(fakes.checkAndCount).toHaveBeenCalledWith(expect.anything(), "visitor-1", expect.any(Date));
  });

  it("logs one stats line per answer, without the question or location (SAN-68)", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await ask({ question: "Secret pizza question", here: { lat: 47.6123, lon: -122.3456 } });
    expect(info).toHaveBeenCalledOnce();
    const [label, line] = info.mock.calls[0];
    expect(label).toBe("ask answered");
    expect(line).toMatchObject({ calls: 1, picks_shown: 0, picks_not_searched: 1 });
    expect(JSON.stringify(line)).not.toMatch(/secret|pizza|47\.6|122\.3/i);
  });

  it("keeps the question, visitor and a rounded location in the log (SAN-68)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    await ask({ question: "Any new pho?", here: { lat: 47.61234, lon: -122.34567 } });
    expect(fakes.pushed).toHaveLength(1);
    expect(JSON.parse(fakes.pushed[0])).toMatchObject({
      visitor: "visitor-1", question: "Any new pho?", near: { lat: 47.61, lon: -122.35 },
      outcome: "answered", summary: "Try KOSHARI.", calls: 1,
    });
  });

  it("still answers when the log can't be written", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fakes.rpushFails = true;
    const res = await ask({ question: "hi" });
    expect(res.status).toBe(200);
    expect(error).toHaveBeenCalledWith("ask log failed", { error: "Error" });
  });

  it("logs a failed question too, with no answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakes.create.mockRejectedValueOnce(new Error("boom"));
    expect((await ask({ question: "hi" })).status).toBe(503);
    expect(JSON.parse(fakes.pushed[0])).toMatchObject({ question: "hi", outcome: "failed", summary: null, calls: 0, near: null });
  });

  it("returns 401 without a valid session", async () => {
    const res = await ask({ question: "hi" }, { session: false });
    expect(res.status).toBe(401);
    expect(fakes.checkAndCount).not.toHaveBeenCalled();
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it.each([
    ["a 501-char question", { question: "a".repeat(501) }],
    ["a blank question", { question: "   " }],
    ["a non-string question", { question: 5 }],
    ["non-JSON", "not json"],
    ["a non-finite location", { question: "hi", here: { lat: "47", lon: -122 } }],
    ["a non-array tried", { question: "hi", tried: "X" }],
    ["1001 tried ids", { question: "hi", tried: Array.from({ length: 1001 }, (_, i) => `id${i}`) }],
    ["a place id not in today's list", { question: "hi", place_id: "NOT-A-PLACE" }],
    ["a non-string place id", { question: "hi", place_id: 7 }],
  ])("returns 400 for %s, before counting or calling Claude", async (_label, body) => {
    const res = await ask(body);
    expect(res.status).toBe(400);
    expect(fakes.checkAndCount).not.toHaveBeenCalled();
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it("locks the search to the place a map card asked about, and logs it", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const ANY = { name: null, city: null, cuisine: null, category: null, first_inspected_since: null, latest_unsatisfactory: false, include_opening_soon: false };
    fakes.create
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ summary: "", picks: [], search: { ...ANY, name: "Koshari Cafe" } }) }] })
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ summary: "Not scored yet.", picks: [] }) }] });
    const res = await ask({ question: "How is KOSHARI doing?", place_id: "PFE-PR-503883" });
    expect(res.status).toBe(200);
    const results = String(fakes.create.mock.calls[1][0].messages.at(-1).content);
    expect(results).toContain('"count":1');
    expect(results).toContain("PFE-PR-503883");
    expect(JSON.parse(fakes.pushed[0])).toMatchObject({ place_id: "PFE-PR-503883", outcome: "answered" });
  });

  it("accepts a 500-char question", async () => {
    expect((await ask({ question: "a".repeat(500) })).status).toBe(200);
  });

  it("returns 400 without a visitor cookie", async () => {
    const res = await ask({ question: "hi" }, { visitor: "" });
    expect(res.status).toBe(400);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it("returns 429 when a cap is hit", async () => {
    fakes.checkAndCount.mockResolvedValue({ ok: false, reason: "visitor" });
    const res = await ask({ question: "hi" });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(OUT_OF_QUESTIONS);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it("fails closed with 429 when Redis is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakes.checkAndCount.mockRejectedValue(new Error("ECONNREFUSED"));
    const res = await ask({ question: "hi" });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(OUT_OF_QUESTIONS);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it.each(["KV_REST_API_URL", "KV_REST_API_TOKEN"])("fails closed with 429 when %s is unset", async (name) => {
    vi.stubEnv(name, undefined);
    const res = await ask({ question: "hi" });
    expect(res.status).toBe(429);
    expect(fakes.checkAndCount).not.toHaveBeenCalled();
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it("returns 503 without ANTHROPIC_API_KEY, never building a client, and logs why", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
    const res = await ask({ question: "hi" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(UNAVAILABLE);
    expect(fakes.clientOptions).toEqual([]);
    expect(fakes.checkAndCount).not.toHaveBeenCalled();
    expect(fakes.create).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith("ask failed", { status: undefined, error: "MissingAnthropicApiKey" });
  });

  it("returns 503 on a Claude error and logs only status and error class", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fakes.create.mockRejectedValue(new RateLimitError(429, undefined, "slow down", new Headers()));
    const res = await ask({ question: "secret question text", here: { lat: 47.6111, lon: -122.3333 } });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(UNAVAILABLE);
    expect(log).toHaveBeenCalledWith("ask failed", { status: 429, error: "RateLimitError" });
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain("secret question text");
    expect(logged).not.toContain("47.6111");
  });
});
