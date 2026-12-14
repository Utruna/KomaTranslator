// KomaTranslator — Worker d'inférence ONNX (un moteur WebAssembly à un thread par Worker).
// Firefox n'autorise pas le WebAssembly multi-thread dans les extensions (pas d'isolation cross-origin):
// ocr.js lance alors plusieurs de ces Workers et leur répartit les tranches (détection) et les lignes (lecture).
// Messages: { init: base } puis { id, model, data: Float32Array, dims } → { id, data, dims } ou { id, error }.
/* global ort */
importScripts("ort.wasm.min.js");
let base = "";
const sessions = {};
function session(name) {
  if (!sessions[name]) {
    sessions[name] = ort.InferenceSession.create(base + "models/" + name + ".onnx", { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
  }
  return sessions[name];
}
onmessage = async ({ data: m }) => {
  if (m.init) {
    base = m.init;
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.logLevel = "error";
    session("det").catch(() => {}); session("rec_ch").catch(() => {}); // préchargement (rec_ko à la demande)
    return;
  }
  chain = chain.then(() => infer(m)); // une inférence à la fois par Worker (ORT ne supporte pas les run() concurrents)
};
let chain = Promise.resolve();
async function infer(m) {
  try {
    const sess = await session(m.model);
    const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", m.data, m.dims) });
    const t = out[sess.outputNames[0]];
    const data = t.data.slice(); // copie détachable (la mémoire d'ORT ne l'est pas)
    postMessage({ id: m.id, data, dims: t.dims }, [data.buffer]);
  } catch (e) {
    postMessage({ id: m.id, error: String(e?.message || e) });
  }
}
