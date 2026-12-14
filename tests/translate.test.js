const test = require("node:test");
const assert = require("node:assert/strict");
const { T } = require("./setup");

const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; self.KomaLastError = ""; });

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
// Google: renvoie "TR:<texte>" ; échoue (500) pour les textes listés dans `failing`
const googleStub = (failing = []) => async (url) => {
  const q = decodeURIComponent(new URL(url).searchParams.get("q"));
  return failing.includes(q) ? json({}, 500) : json([[[`TR:${q}`, q]]]);
};
const llmReply = (content) => json({ choices: [{ message: { content } }] });
const LLM = { provider: "openai", apiBase: "http://llm.test", apiModel: "m", review: false };

test("fetchTimeout: abandonne après le délai", async () => {
  globalThis.fetch = (url, { signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(Object.assign(new Error("x"), { name: "AbortError" }))));
  await assert.rejects(T.fetchTimeout("http://x", { timeout: 30, retries: 0 }), /délai dépassé/);
});

test("fetchTimeout: retryOnTimeout=false ne réattend pas un serveur qui ne répond pas", async () => {
  let calls = 0;
  globalThis.fetch = (url, { signal }) => new Promise((_, rej) => { calls++; signal.addEventListener("abort", () => rej(Object.assign(new Error("x"), { name: "AbortError" }))); });
  await assert.rejects(T.fetchTimeout("http://x", { timeout: 20, retries: 2, retryOnTimeout: false }), /délai dépassé/);
  assert.equal(calls, 1);
});

test("fetchTimeout: par défaut, un délai dépassé est retenté", async () => {
  let calls = 0;
  globalThis.fetch = (url, { signal }) => new Promise((res, rej) => {
    if (++calls === 1) signal.addEventListener("abort", () => rej(Object.assign(new Error("x"), { name: "AbortError" })));
    else res(json({}, 200));
  });
  assert.equal((await T.fetchTimeout("http://x", { timeout: 20, retries: 1 })).status, 200);
  assert.equal(calls, 2);
});

test("fetchTimeout: réessaie après un 503 puis réussit", async () => {
  let calls = 0;
  globalThis.fetch = async () => json({}, ++calls === 1 ? 503 : 200);
  const r = await T.fetchTimeout("http://x", { retries: 1 });
  assert.equal(r.status, 200);
  assert.equal(calls, 2);
});

test("fetchTimeout: ne réessaie pas une erreur 404", async () => {
  let calls = 0;
  globalThis.fetch = async () => json({}, (calls++, 404));
  const r = await T.fetchTimeout("http://x", { retries: 2 });
  assert.equal(r.status, 404);
  assert.equal(calls, 1);
});

test("translateAll (Google): tout réussit → pas dégradé", async () => {
  globalThis.fetch = googleStub();
  const info = {};
  assert.deepEqual(await T.translateAll(["a", "b"], "en", "fr", { provider: "google" }, {}, info), ["TR:a", "TR:b"]);
  assert.equal(info.degraded, undefined);
});

test("translateAll (Google): une bulle échoue → gardée telle quelle et dégradé", async () => {
  globalThis.fetch = googleStub(["b"]);
  const info = {};
  assert.deepEqual(await T.translateAll(["a", "b"], "en", "fr", { provider: "google" }, {}, info), ["TR:a", "b"]);
  assert.equal(info.degraded, true);
});

test("translateAll (LLM): réponse complète → pas dégradé", async () => {
  globalThis.fetch = async () => llmReply('{"1": "un", "2": "deux"}');
  const info = {};
  assert.deepEqual(await T.translateAll(["a", "b"], "en", "fr", LLM, {}, info), ["un", "deux"]);
  assert.equal(info.degraded, undefined);
});

// LLM simulé: répond selon les bulles numérotées de la requête (après « ITEMS: »); compte les appels
const llmStub = (answer, { google = googleStub() } = {}) => {
  const calls = [];
  const f = async (url, opts) => {
    if (!String(url).startsWith("http://llm.test")) return google(url);
    const content = JSON.parse(opts.body).messages[0].content;
    const items = JSON.parse(content.split("ITEMS:\n")[1]);
    calls.push({ content, items, body: JSON.parse(opts.body) });
    return llmReply(JSON.stringify(answer(items, calls.length)));
  };
  f.calls = calls;
  return f;
};

test("translateAll (LLM): une bulle manquante est redemandée au LLM, sans repli Google", async () => {
  const stub = llmStub((items, n) => (n === 1 ? { 1: "un", 2: "deux" } : { 1: "trois" }));
  globalThis.fetch = stub;
  const info = {};
  assert.deepEqual(await T.translateAll(["a", "b", "c"], "en", "fr", LLM, {}, info), ["un", "deux", "trois"]);
  assert.equal(info.degraded, undefined);
  assert.equal(stub.calls.length, 2);
  assert.deepEqual(stub.calls[1].items, { 1: "c" }, "la relance ne contient que la bulle manquante");
});

test("translateAll (LLM): toujours manquante après la relance → Google, dégradé", async () => {
  globalThis.fetch = llmStub((items) => (Object.keys(items).length === 3 ? { 1: "un", 2: "deux" } : {}));
  const info = {};
  assert.deepEqual(await T.translateAll(["a", "b", "c"], "en", "fr", LLM, {}, info), ["un", "deux", "TR:c"]);
  assert.equal(info.degraded, true);
});

test("Google: au plus 3 requêtes simultanées", async () => {
  let now = 0, max = 0;
  globalThis.fetch = async (url) => {
    now++; max = Math.max(max, now);
    await new Promise((r) => setTimeout(r, 10));
    now--;
    return googleStub()(url);
  };
  const out = await T.translateAll(Array.from({ length: 10 }, (_, i) => "t" + i), "en", "fr", { provider: "google" });
  assert.equal(out.length, 10);
  assert.ok(max <= 3 && max >= 2, `max simultané = ${max}`);
});

test("température 0 pour les trois fournisseurs; keep_alive d'Ollama réglable", async () => {
  const bodies = [];
  globalThis.fetch = async (url, opts) => {
    bodies.push([String(url), JSON.parse(opts.body)]);
    if (String(url).includes("/api/chat")) return json({ message: { content: '{"1":"x"}' } });
    if (String(url).includes("anthropic")) return json({ content: [{ type: "text", text: '{"1":"x"}' }] });
    return llmReply('{"1":"x"}');
  };
  await T.translateAll(["a"], "en", "fr", { provider: "ollama", ollamaUrl: "http://o.test", review: false });
  await T.translateAll(["a"], "en", "fr", { provider: "ollama", ollamaUrl: "http://o.test", ollamaKeepAlive: "30s", review: false });
  await T.translateAll(["a"], "en", "fr", { provider: "ollama", ollamaUrl: "http://o.test", ollamaKeepAlive: "-1", review: false });
  await T.translateAll(["a"], "en", "fr", LLM);
  await T.translateAll(["a"], "en", "fr", { provider: "anthropic", anthropicKey: "k", review: false });
  const [o1, o2, o3, oai, ant] = bodies.map(([, b]) => b);
  assert.equal(o1.options.temperature, 0);
  assert.equal(o1.keep_alive, "5m", "défaut: 5 minutes (et non 30)");
  assert.equal(o2.keep_alive, "30s");
  assert.strictEqual(o3.keep_alive, -1, "un nombre est envoyé comme nombre");
  assert.equal(oai.temperature, 0);
  assert.equal(ant.temperature, 0);
});

test("glossaire: un terme non appliqué est corrigé par une relance ciblée", async () => {
  const ctx = { terms: [{ src: "Sword Sect", orig: "", tgt: "Secte de l'Épée", type: "organization" }], summary: "s" };
  const stub = llmStub((items, n) => (n === 1 ? { 1: "La secte d'épée attaque." } : { 1: "La Secte de l'Épée attaque." }));
  globalThis.fetch = stub;
  const out = await T.translateAll(["The Sword Sect attacks."], "en", "fr", LLM, ctx);
  assert.deepEqual(out, ["La Secte de l'Épée attaque."]);
  assert.equal(stub.calls.length, 2);
  assert.match(stub.calls[1].content, /MANDATORY/);
  assert.match(stub.calls[1].content, /Secte de l'Épée/);
});

test("glossaire: déjà appliqué ou terme absent → pas de relance", async () => {
  const ctx = { terms: [{ src: "Sword Sect", tgt: "Secte de l'Épée" }] };
  let stub = llmStub(() => ({ 1: "La Secte de l'Épée attaque." }));
  globalThis.fetch = stub;
  await T.translateAll(["The Sword Sect attacks."], "en", "fr", LLM, ctx);
  assert.equal(stub.calls.length, 1);
  stub = llmStub(() => ({ 1: "Il pleut." }));
  globalThis.fetch = stub;
  await T.translateAll(["It rains."], "en", "fr", LLM, ctx);
  assert.equal(stub.calls.length, 1);
});

test("glossaire: les termes très courts sont ignorés", () => {
  const { mentions } = T._internals;
  assert.equal(mentions("A quiet day", { src: "Qi" }), false);
  assert.equal(mentions("Qi is power", { src: "Qi" }), false);
  assert.equal(mentions("萧炎来了", { orig: "萧炎" }), true);
  assert.equal(mentions("Xiao Yan came", { src: "Xiao Yan" }), true);
});

test("translateAll (LLM): erreur HTTP → repli Google, dégradé, erreur mémorisée", async () => {
  globalThis.fetch = async (url) => (String(url).startsWith("http://llm.test") ? json({}, 401) : googleStub()(url));
  const info = {};
  assert.deepEqual(await T.translateAll(["a"], "en", "fr", LLM, {}, info), ["TR:a"]);
  assert.equal(info.degraded, true);
  assert.match(self.KomaLastError, /401/);
});

test("extractJson: tolère <think>, clôtures et texte autour", () => {
  const { extractJson } = T._internals;
  assert.deepEqual(extractJson('<think>hmm</think>```json\n{"1": "a"}\n```'), { 1: "a" });
  assert.deepEqual(extractJson('Voici : {"1": "a"} voilà'), { 1: "a" });
  assert.throws(() => extractJson("pas de json"), /non JSON/);
});

test("decaps: texte en majuscules → casse normale, noms du glossaire conservés", () => {
  const { decaps } = T._internals;
  assert.equal(decaps("I AM HERE. ZHAN XIAO!", ["Zhan Xiao"]), "I am here. Zhan Xiao!");
  assert.equal(decaps("Déjà en casse normale", []), "Déjà en casse normale");
  assert.equal(decaps("OK", []), "OK"); // trop court
});

test("similarity: 1 = identique, proche de 0 = différent", () => {
  const { similarity } = T._internals;
  assert.equal(similarity("Salut", "salut"), 1);
  assert.ok(similarity("Tu vas mourir", "Tu vas mourrir") > 0.9);
  assert.ok(similarity("abc", "xyz") < 0.1);
});

test("setLastError: mémorise l'erreur, aussi dans storage.session quand il existe", () => {
  const saved = [];
  globalThis.chrome = { storage: { session: { set: (o) => saved.push(o) } } };
  try {
    T.setLastError("panne");
    assert.equal(self.KomaLastError, "panne");
    assert.deepEqual(saved, [{ komaLastError: "panne" }]);
    T.setLastError("");
    assert.equal(self.KomaLastError, "");
  } finally { delete globalThis.chrome; }
});

test("PROMPT_VERSION est un nombre (partie de la clé de cache)", () => {
  assert.equal(typeof T.PROMPT_VERSION, "number");
});

test("DeepSeek: le mode réflexion est désactivé; les autres API ne reçoivent pas ce champ", async () => {
  const bodies = [];
  globalThis.fetch = async (url, opts) => { bodies.push(JSON.parse(opts.body)); return llmReply('{"1":"x"}'); };
  await T.translateAll(["a"], "en", "fr", { provider: "openai", apiBase: "https://api.deepseek.com/v1", apiModel: "deepseek-flash", review: false });
  await T.translateAll(["a"], "en", "fr", { provider: "openai", apiBase: "https://api.openai.com/v1", apiModel: "m", review: false });
  assert.deepEqual(bodies[0].thinking, { type: "disabled" });
  assert.equal("thinking" in bodies[1], false);
});

test("consommation: les jetons de chaque appel LLM sont remontés (OpenAI, Ollama, Claude)", async () => {
  const got = [];
  T.setUsageHook((u) => got.push([u.cfg.provider, u.tin, u.tout]));
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/chat")) return json({ message: { content: '{"1":"x"}' }, prompt_eval_count: 11, eval_count: 3 });
    if (u.includes("anthropic")) return json({ content: [{ type: "text", text: '{"1":"x"}' }], usage: { input_tokens: 21, output_tokens: 4 } });
    return json({ choices: [{ message: { content: '{"1":"x"}' } }], usage: { prompt_tokens: 31, completion_tokens: 5 } });
  };
  try {
    await T.translateAll(["a"], "en", "fr", { provider: "ollama", ollamaUrl: "http://o.test", review: false });
    await T.translateAll(["a"], "en", "fr", { provider: "anthropic", anthropicKey: "k", review: false });
    await T.translateAll(["a"], "en", "fr", LLM);
  } finally { T.setUsageHook(null); }
  assert.deepEqual(got, [["ollama", 11, 3], ["anthropic", 21, 4], ["openai", 31, 5]]);
});

test("consommation: un hook qui échoue ne casse pas la traduction", async () => {
  T.setUsageHook(() => { throw new Error("boum"); });
  globalThis.fetch = async () => llmReply('{"1":"x"}');
  try { assert.deepEqual(await T.translateAll(["a"], "en", "fr", LLM), ["x"]); } finally { T.setUsageHook(null); }
});

test("translateAll (LLM + relecture): onDraft reçoit la première passe avant la relecture", async () => {
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    const content = JSON.parse(opts.body).messages[0].content;
    const isReview = content.startsWith("You are proofreading");
    seen.push(isReview ? "review" : "draft");
    return llmReply(isReview ? '{"1": "Salut !", "2": "Au revoir."}' : '{"1": "Salut!", "2": "Au revoir."}');
  };
  const info = { onDraft: async (d) => seen.push(["onDraft", d]) };
  const out = await T.translateAll(["Hi!", "Bye."], "en", "fr", { ...LLM, review: true }, {}, info);
  assert.deepEqual(out, ["Salut !", "Au revoir."]);
  assert.deepEqual(seen, ["draft", ["onDraft", ["Salut!", "Au revoir."]], "review"]);
});

test("translateAll (LLM sans relecture): onDraft n'est pas appelé", async () => {
  globalThis.fetch = async () => llmReply('{"1": "un"}');
  let called = false;
  await T.translateAll(["a"], "en", "fr", LLM, {}, { onDraft: () => { called = true; } });
  assert.equal(called, false);
});

test("ollamaCtx: 4096 pour une page normale, 8192 pour un gros prompt", () => {
  const { ollamaCtx } = T._internals;
  assert.equal(ollamaCtx("x".repeat(3000)), 4096);
  assert.equal(ollamaCtx("x".repeat(6000)), 8192);
});

test("detectLang: indonésien, anglais, écritures asiatiques, texte trop court", () => {
  const id = ["JADI KALI INI MOHON PENGERTIAN- NYA.", "KALAU KALIAN SUDAH ADA JANJI LAIN,", "AKU SUNGGUH BERHARAP KALIAN BISA", "BUKAN MASALAH BESAR KOK."];
  assert.equal(T.detectLang(id), "id");
  assert.equal(T.detectLang(["IT'S OVER FOR YOU.", "GIVE UP...", "AND PAY FOR YOUR SINS WITH YOUR BODIES.", "WOULD YOU KINDLY RESTRAIN THESE TWO"]), "en");
  assert.equal(T.detectLang(["ギフト『無限ガチヤ」レベル9999", "の仲間達を手に入れて"]), "ja");
  assert.equal(T.detectLang(["你要去哪里", "我不知道"]), "zh");
  assert.equal(T.detectLang(["안녕하세요", "뭐라고?"]), "ko");
  assert.equal(T.detectLang(["HUH?", "!!"]), "auto");
});

test("translateAll: en mode auto, la langue devinée passe dans le prompt avec ses consignes", async () => {
  let sent = "";
  globalThis.fetch = async (url, opts) => { sent = JSON.parse(opts.body).messages[0].content; return llmReply('{"1":"a","2":"b","3":"c"}'); };
  const info = {};
  await T.translateAll(["AKU TIDAK ENAK MENOLAK TAWARAN", "DAN DIA TAMPAKNYA BISA MENYEMBUNYIKANNYA", "KENAPA BEGITU?"], "auto", "fr", LLM, {}, info);
  assert.equal(info.src, "id");
  assert.match(sent, /from Indonesian into natural, fluent French/);
  assert.match(sent, /'dia', 'ia' and the suffix '-nya'/);
  assert.match(sent, /French marks gender/);
});

test("dropCredits: filigrane « xxx.site » et sa version mal lue « xxx site »", () => {
  const b = (text, y) => ({ text, box: [0, y, 100, y + 20] });
  const out = T.dropCredits([b("Qestnanga.site", 0), b("BENAR.", 200), b("Westnauga site", 400), b("THE SITE", 600)]);
  assert.deepEqual(out.map((x) => x.text), ["BENAR.", "THE SITE"]);
});
