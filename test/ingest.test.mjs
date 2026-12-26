// node test/ingest.test.mjs — 가짜 Qdrant·Voyage·GitHub 공개키로 교체·실패 시 되돌림·신분증 거절을 시험
import crypto from "node:crypto"; import assert from "node:assert/strict";
process.env.QDRANT_URL = "http://q"; process.env.QDRANT_API_KEY = "x"; process.env.VOYAGE_API_KEY = "x";
const db = {}; let failOn = null;
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
globalThis.fetch = async (u, o = {}) => {
  u = String(u); const b = o.body ? JSON.parse(o.body) : {}; const J = (r, s = 200) => new Response(JSON.stringify(r), { status: s });
  if (u.includes("jwks")) return J({ keys: [jwk] });
  if (u.includes("voyage")) return J({ data: b.input.map((t) => ({ embedding: [t.length] })) });
  const m = u.match(/collections\/([^/?]+)(.*)$/), c = m[1], rest = m[2].split("?")[0], k = `${o.method} ${rest}`;
  if (failOn && failOn(k, c, b)) { failOn = null; return J({ e: 1 }, 500); }
  if (k === "GET ") return db[c] ? J({ result: {} }) : J({}, 404);
  if (k === "PUT ") { db[c] = new Map(); return J({ result: true }); }
  if (k === "DELETE ") { delete db[c]; return J({ result: true }); }
  const S = db[c]; if (!S) return J({}, 404);
  if (rest === "/points/scroll") { const a = [...S.values()].sort((x, y) => (x.id < y.id ? -1 : 1)), i = b.offset ? a.findIndex((p) => p.id === b.offset) : 0; return J({ result: { points: a.slice(i, i + b.limit), next_page_offset: a[i + b.limit]?.id ?? null } }); }
  if (k === "PUT /points") { b.points.forEach((p) => S.set(p.id, p)); return J({ result: {} }); }
  if (k === "POST /points") return J({ result: b.ids.map((i) => S.get(i)).filter(Boolean) });
  if (rest === "/points/delete") { b.points.forEach((i) => S.delete(i)); return J({ result: {} }); }
  if (rest === "/points/query") return J({ result: { points: [...S.values()].slice(0, b.limit).map((p) => ({ ...p, score: 1 })) } });
  throw new Error(k);
};
const { run, verifyOidc, fetchPdf, AUD, TEST } = await import("../lib/ingest.js");
const mk = (over = {}, key = privateKey, alg = "RS256") => { const e = (x) => Buffer.from(JSON.stringify(x)).toString("base64url"); const n = Date.now() / 1000;
  const a = `${e({ alg, kid: "k1" })}.${e({ iss: "https://token.actions.githubusercontent.com", aud: AUD, repository: "Sejin-Koo/agent-relay-monitor", ref: "refs/heads/main", workflow_ref: "Sejin-Koo/agent-relay-monitor/.github/workflows/book-update.yml@refs/heads/main", exp: n + 300, nbf: n - 5, ...over })}`;
  return `${a}.${crypto.sign("RSA-SHA256", Buffer.from(a), key).toString("base64url")}`; };
assert.equal(await verifyOidc(mk()), true);
for (const o of [{ aud: "x" }, { repository: "a/b" }, { ref: "refs/heads/x" }, { job_workflow_ref: "Sejin-Koo/agent-relay-monitor/.github/workflows/daily-check.yml@refs/heads/main" }, { workflow_ref: "Sejin-Koo/agent-relay-monitor/.github/workflows/daily-check.yml@refs/heads/main" }, { workflow_ref: undefined }, { exp: 1 }, { iss: "x" }]) assert.equal(await verifyOidc(mk(o)), false, JSON.stringify(o));
assert.equal(await verifyOidc(mk({}, crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey)), false);
assert.equal(await verifyOidc(mk({}, privateKey, "none")), false); assert.equal(await verifyOidc(""), false);
for (const u of ["https://evil.com/external/dst/a.pdf", "http://kind.krx.co.kr/external/dst/a.pdf", "https://kind.krx.co.kr/other/a.pdf"]) await assert.rejects(fetchPdf(u));
await assert.rejects(run({ op: "titles", collection: "ponylink_rules" })); await assert.rejects(run({ op: "clean", collection: "krx_listing_disclosure" })); await assert.rejects(run({ op: "constructor", collection: TEST }));
const c = TEST, ch = (t, n) => Array.from({ length: n }, (_, i) => ({ text: `글 ${i}`, book_title: t, chunk_index: i })), fg = (t, p, n) => Array.from({ length: n }, (_, i) => ({ figure_id: `${p}-${i}00`, book_title: t, png: "AA" }));
const put = async (t, n, p, f) => { await run({ op: "begin", collection: c, title: t }); for (let i = 0; i < n; i += 50) await run({ op: "stage", collection: c, title: t, chunks: ch(t, n).slice(i, i + 50) }); if (f) await run({ op: "figures", collection: c, title: t, figures: fg(t, p, f) }); };
const T = async () => JSON.stringify((await run({ op: "titles", collection: c })).titles.map((x) => [x.title, x.chunks, x.figures]));
await put("책(1)", 130, "a", 7); await run({ op: "commit", collection: c, title: "책(1)", chunks: 130, figures: 7 }); await put("다른책", 3, "z", 1); await run({ op: "commit", collection: c, title: "다른책", chunks: 3, figures: 1 });
const base = await T();
await put("책(2)", 90, "b", 5);
await assert.rejects(run({ op: "commit", collection: c, title: "책(2)", old_title: "책(1)", chunks: 91, figures: 5 }), /개수/); assert.equal(await T(), base);
await assert.rejects(run({ op: "commit", collection: c, title: "책(2)", old_title: "없는책", chunks: 90, figures: 5 }), /찾지 못함/); assert.equal(await T(), base);
for (const f of [(k, x) => k === "PUT /points" && x === c, (k, x) => k === "POST /points/delete" && x === c, (k, x) => k === "PUT /points" && x === `${c}__figures`, (k, x) => k === "PUT /points" && x === `${c}__prev`]) { failOn = f; await assert.rejects(run({ op: "commit", collection: c, title: "책(2)", old_title: "책(1)", chunks: 90, figures: 5 })); assert.equal(await T(), base, String(f)); }
const r = await run({ op: "commit", collection: c, title: "책(2)", old_title: "책(1)", chunks: 90, figures: 5 }); assert.equal(r.old_chunks, 130);
assert.equal(await T(), JSON.stringify([["다른책", 3, 1], ["책(2)", 90, 5]])); assert.equal(db[`${c}__next`].size, 0);
await run({ op: "rollback", collection: c, title: "책(2)", old_title: "책(1)" }); assert.equal(await T(), base);
assert.equal((await run({ op: "purge", collection: c, title: "책(1)" })).chunks, 130); assert.equal(await T(), base);
await run({ op: "clean", collection: c }); assert.equal(Object.keys(db).length, 0);
console.log("통과");
