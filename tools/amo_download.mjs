// Récupère les .xpi signés de KomaTranslator sur addons.mozilla.org (versions non listées).
// Usage : node tools/amo_download.mjs <JWT issuer> <JWT secret>
// Affiche l'état des dernières versions et télécharge dans dist\ la plus récente qui est signée (si absente).
import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const [key, secret] = process.argv.slice(2);

const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ iss: key, jti: randomUUID(), iat: now, exp: now + 60 });
  return body + "." + createHmac("sha256", secret).update(body).digest("base64url");
}
const get = (url) => fetch(url, { headers: { Authorization: "JWT " + jwt() } });

async function main() {
  if (!key || !secret) { console.error("Usage : node tools/amo_download.mjs <JWT issuer> <JWT secret>"); return 2; }
  const guid = JSON.parse(readFileSync("extension/manifest.json", "utf8")).browser_specific_settings.gecko.id;
  const r = await get(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(guid)}/versions/?filter=all_with_unlisted&page_size=10`);
  if (!r.ok) { console.error(`Mozilla a répondu HTTP ${r.status} : ${(await r.text()).slice(0, 300)}`); return 1; }
  const { results } = await r.json();

  const LABEL = { public: "SIGNEE, prete", unreviewed: "en attente de verification", disabled: "refusee / desactivee" };
  mkdirSync("dist", { recursive: true });
  let got = 0, latest = true; // seule la version signée la plus récente nous intéresse (liste du plus récent au plus ancien)
  for (const v of results) {
    const st = v.file?.status;
    console.log(`  ${v.version.padEnd(8)} ${LABEL[st] || st}`);
    if (st !== "public" || !v.file?.url || !latest) continue;
    latest = false;
    const out = `dist/komatranslator-${v.version}.xpi`;
    if (readdirSync("dist").some((n) => n.endsWith(`-${v.version}.xpi`))) { console.log("    deja dans dist\\"); continue; } // nom web-ext ou le nôtre
    const f = await get(v.file.url);
    if (!f.ok) { console.error(`    telechargement impossible (HTTP ${f.status})`); continue; }
    writeFileSync(out, Buffer.from(await f.arrayBuffer()));
    console.log(`    -> ${out}`);
    got++;
  }
  console.log(got ? "\nOK : .xpi telecharge(s) dans dist\\" : "\nRien de nouveau a telecharger.");
  return got || results.some((v) => v.file?.status === "public") ? 0 : 3;
}
// exitCode plutôt que process.exit(): évite un crash de Node sous Windows (libuv) quand des connexions sont encore ouvertes
main().then((c) => { process.exitCode = c; }, (e) => { console.error("Erreur : " + e.message); process.exitCode = 1; });
