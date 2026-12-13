import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";
import worker from "../worker/language.mjs";

const vite = await createServer({
  define: { "import.meta.env.VITE_LANGUAGE_ENDPOINT": JSON.stringify("https://example.test/lookup") },
  configFile: false, optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, watch: null, hmr: false, ws: false }
});
after(() => vite.close());
const { MyMemoryProvider, WorkerProvider } = await vite.ssrLoadModule("/src/lib/translation.ts");
const { showCaptureNotes } = await vite.ssrLoadModule("/src/components/ClueSuggestion.tsx");

test("the first selected meaning opens Notes, and manual or required notes stay visible", () => {
  const form = { translations: "Bank", notes: "" };
  assert.equal(showCaptureNotes(form, false, false, 2), true);
  assert.equal(showCaptureNotes(form, false, false, 1), false);
  assert.equal(showCaptureNotes(form, false, true, 1), true);
  assert.equal(showCaptureNotes(form, true, false, 0), true);
  assert.equal(showCaptureNotes({ ...form, translations: "" }, false, false, 2), false);
  assert.equal(showCaptureNotes({ ...form, notes: "Geld" }, false, false, 0), true);
});
const origin = "https://example.org";
const endpoint = "https://example.test/lookup";
const sample = { text: "banco", from: "es", to: "de" };
function request(body, source = origin) {
  const json = JSON.stringify(body);
  return new Request(endpoint, { method: "POST", body: json, headers: {
    Origin: source, "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(json))
  } });
}

function bindings(values) {
  return {
    ALLOWED_ORIGINS: origin, LOOKUPS: { limit: async () => ({ success: true }) },
    AI: { run: async () => ({ choices: [{ message: { content: JSON.stringify({ values }) } }] }) }
  };
}

test("the Worker validates requests before inference and enforces the rate limit", async () => {
  const env = bindings([]);
  let calls = 0;
  env.AI.run = async () => { calls++; };
  assert.equal((await worker.fetch(request(sample, "https://other.example"), env)).status, 403);
  for (const body of [{ ...sample, from: "constructor" }, { ...sample, text: " " }, { ...sample, translations: [] },
    { ...sample, translations: [123] }, { ...sample, text: "a".repeat(1001) }]) {
    assert.equal((await worker.fetch(request(body), env)).status, 400);
  }
  env.LOOKUPS.limit = async () => ({ success: false });
  assert.equal((await worker.fetch(request(sample), env)).status, 429);
  assert.equal(calls, 0);
});

test("translation preserves phrases and accents, and clues exclude the term and answers", async () => {
  const response = await worker.fetch(request(sample), bindings(["Bank", " bank ", "Sitzbank", null]));
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.deepEqual((await response.json()).values, ["Bank", "Sitzbank"]);
  const clue = await worker.fetch(request({ ...sample, translations: ["Bank"] }),
    bindings(["BANCO!", "Bankgeschäfte", "Geld und Finanzen"]));
  assert.deepEqual((await clue.json()).values, ["Geld und Finanzen"]);
  const bench = await worker.fetch(request({ ...sample, translations: ["Sitzbank"] }),
    bindings(["Parkbank", "Auf einer Sitzbank", "Im Park"]));
  assert.deepEqual((await bench.json()).values, ["Im Park"]);
  const bad = bindings([]);
  bad.AI.run = async () => ({ choices: [{ message: { content: "invalid" } }] });
  assert.equal((await worker.fetch(request(sample), bad)).status, 502);
});

test("the browser sends only the selected language pair, word and optional translations", async (t) => {
  const api = new WorkerProvider(endpoint);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, endpoint);
    assert.equal(options.credentials, "omit");
    const body = JSON.parse(options.body);
    requests.push(body);
    return worker.fetch(request(body), bindings(body.translations ? ["Im Park", "Zum Ausruhen"] : ["banco", "Sitzbank"]));
  });
  assert.equal((await api.translate("banco", "es", "de", { forAutoFill: true }))[0].text, "Sitzbank");
  assert.deepEqual(await api.clues("banco", ["Sitzbank"], "es", "de", new AbortController().signal), ["Im Park", "Zum Ausruhen"]);
  assert.deepEqual(requests, [sample, { ...sample, translations: ["Sitzbank"] }]);
});

test("failures never forward text to another provider, and unconfigured scans retain MyMemory behavior", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429 }));
  await assert.rejects(new WorkerProvider(endpoint).translate("hola", "es", "de"), /language-unavailable/);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => Response.json({ responseData: { translatedText: "Beispiel: Hallo!" } }));
  assert.equal((await new MyMemoryProvider().translate("hola", "es", "de", { forAutoFill: true }))[0].text, "Hallo!");
});
