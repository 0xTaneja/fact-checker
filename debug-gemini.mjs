// Dump full Gemini response body for one claim — where did groundingMetadata go?
import { loadEnv, loadClaims, buildPrompt } from "./lib.mjs";
const env = loadEnv();
const claim = loadClaims().find((c) => c.id === "real-21");
const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: buildPrompt(claim) }] }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.1, maxOutputTokens: 8192 } }),
});
const body = await res.json();
const cand = body.candidates?.[0];
console.log("top-level keys:", Object.keys(body));
console.log("candidate keys:", Object.keys(cand ?? {}));
console.log("groundingMetadata keys:", Object.keys(cand?.groundingMetadata ?? {}));
console.log("part types:", (cand?.content?.parts ?? []).map((p) => Object.keys(p)));
console.log(JSON.stringify(cand?.groundingMetadata ?? {}, null, 1).slice(0, 1200));
