import { afterEach, expect, test } from "bun:test";
import { createSearchProvider } from "./search.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Call = { url: string; headers: Headers; body: any };

function mock(payload: unknown, status = 200): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? "{}")),
    });
    return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

test("selects Keenable first when its key is set and preserves other providers", () => {
  expect(createSearchProvider({ KEENABLE_API_KEY: "k", TAVILY_API_KEY: "t", EXA_API_KEY: "e" }).name).toBe("keenable");
  expect(createSearchProvider({ KEENABLE_API_KEY: "k" }).name).toBe("keenable");
  expect(createSearchProvider({ TAVILY_API_KEY: "t", EXA_API_KEY: "e" }).name).toBe("tavily");
  expect(createSearchProvider({ EXA_API_KEY: "e" }).name).toBe("exa");
  expect(createSearchProvider({}).name).toBe("stub");
  expect(createSearchProvider({ KEENABLE_API_KEY: "k", TAVILY_API_KEY: "t", RESEARCH_PROVIDER: "tavily" }).name).toBe("tavily");
  expect(createSearchProvider({ KEENABLE_API_KEY: "k", EXA_API_KEY: "e", RESEARCH_PROVIDER: "exa" }).name).toBe("exa");
  expect(createSearchProvider({ TAVILY_API_KEY: "t", RESEARCH_PROVIDER: "keenable" }).name).toBe("stub");
});

test("Keenable search returns every title, URL and snippet", async () => {
  const calls = mock({
    results: [
      { title: "First", url: "https://example.com/1", snippet: "One", description: "ignored" },
      { title: "Second", url: "https://example.com/2", snippet: "Two" },
      { title: "Third", url: "https://example.com/3", description: "ignored" },
    ],
  });
  const provider = createSearchProvider({ KEENABLE_API_KEY: "k", TAVILY_API_KEY: "t" });
  const results = await provider.search("nats", { maxResults: 3 });
  expect(JSON.parse(JSON.stringify(results))).toEqual([
    { title: "First", url: "https://example.com/1", snippet: "One" },
    { title: "Second", url: "https://example.com/2", snippet: "Two" },
    { title: "Third", url: "https://example.com/3", snippet: "" },
  ]);
  expect(calls[0].url).toBe("https://api.keenable.ai/v1/search");
  expect(calls[0].headers.get("X-API-Key")).toBe("k");
  expect(calls[0].body).toEqual({
    query: "nats",
    max_results: 3,
    mode: "realtime",
    snippet_max_length: 4000,
    disable_cards: true,
  });
});

test("explicit Tavily continues to use only the Tavily key", async () => {
  const calls = mock({ results: [{ title: "T", url: "https://example.com/t", content: "text" }] });
  const provider = createSearchProvider({ KEENABLE_API_KEY: "k", TAVILY_API_KEY: "t", RESEARCH_PROVIDER: "tavily" });
  expect(await provider.search("nats")).toEqual([
    { title: "T", url: "https://example.com/t", snippet: "text", score: undefined },
  ]);
  expect(calls[0].url).toBe("https://api.tavily.com/search");
  expect(calls[0].body.api_key).toBe("t");
  expect(calls[0].headers.get("X-API-Key")).toBeNull();
});

test("Keenable fetches pages and rejects non-HTTP URLs", async () => {
  const calls = mock({ results: [{ url: "https://example.com/page", title: "Page", content: "Content" }] });
  const provider = createSearchProvider({ KEENABLE_API_KEY: "k" });
  expect(await provider.fetch("https://example.com/page")).toEqual({
    url: "https://example.com/page",
    title: "Page",
    content: "Content",
  });
  expect(calls[0].url).toBe("https://api.keenable.ai/v1/fetch");
  expect(calls[0].headers.get("X-API-Key")).toBe("k");
  await expect(provider.fetch("file:///etc/passwd")).rejects.toThrow("only http/https");
  expect(calls.length).toBe(1);

  mock({ results: [{ url: "https://example.com/page", error: { message: "unavailable" } }] });
  await expect(provider.fetch("https://example.com/page")).rejects.toThrow("unavailable");
});

test("Keenable reports HTTP errors and malformed responses", async () => {
  const provider = createSearchProvider({ KEENABLE_API_KEY: "k" });
  mock({ error: "limited" }, 429);
  await expect(provider.search("nats")).rejects.toThrow("429");
  mock({});
  await expect(provider.search("nats")).rejects.toThrow("no results array");
  mock(null);
  await expect(provider.search("nats")).rejects.toThrow("no results array");
});
