// 거래소 해설서 새 판 자동 교체(2026-12-26 사용자 결정 — "새 판이 나오면 자동 저장하고 옛 판을 자동으로 교체").
// 부르는 쪽: 비공개 저장소 agent-relay-monitor의 GitHub Actions(book-update.yml)뿐이다. 비밀 키 대신 GitHub이 그 작업에만 발급하는
// 서명된 신분증(OIDC 토큰)을 확인하므로 등록·보관할 키가 없고, 다른 저장소·다른 가지·다른 워크플로에서는 쓸 수 없다.
// 교체 순서: 대기 칸(__next)에 새 판을 모두 넣고 개수를 센다 → 옛 판을 보관 칸(__prev)에 복사하고 개수를 센다 → 새 판을 넣고 확인한 뒤에만
// 옛 판을 지운다. 중간에 실패하면 새 판을 빼고 옛 판을 되돌린다. 보관 칸은 다음 교체 때까지 남아 rollback으로 되돌릴 수 있다.
import crypto from "node:crypto";

export const AUD = "pdf-vector-db-mcp";
const REPO = "Sejin-Koo/agent-relay-monitor";
const WORKFLOW = `${REPO}/.github/workflows/book-update.yml@refs/heads/main`;
const ISS = "https://token.actions.githubusercontent.com";
export const TEST = "book_update_test";
const ALLOWED = new Set(["krx_listing_disclosure", TEST]);
const DIM = 1024;

// ── 신분증 확인
let jwks = null, jwksAt = 0;
async function keyFor(kid, f = fetch) {
  if (!jwks || Date.now() - jwksAt > 3600e3 || !jwks.some((k) => k.kid === kid)) {
    const r = await f(`${ISS}/.well-known/jwks`);
    if (!r.ok) throw new Error("GitHub 공개키를 받지 못함");
    jwks = (await r.json()).keys; jwksAt = Date.now();
  }
  return jwks.find((k) => k.kid === kid);
}
export async function verifyOidc(token, { f = fetch, now = Date.now() / 1000 } = {}) {
  const p = String(token || "").split(".");
  if (p.length !== 3) return false;
  let h, c;
  try { h = JSON.parse(Buffer.from(p[0], "base64url")); c = JSON.parse(Buffer.from(p[1], "base64url")); } catch (e) { return false; }
  if (h.alg !== "RS256" || !h.kid) return false;
  const jwk = await keyFor(h.kid, f);
  if (!jwk) return false;
  const ok = crypto.verify("RSA-SHA256", Buffer.from(`${p[0]}.${p[1]}`), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(p[2], "base64url"));
  return ok && c.iss === ISS && c.aud === AUD && c.repository === REPO && c.ref === "refs/heads/main" && c.workflow_ref === WORKFLOW && (c.job_workflow_ref === undefined || c.job_workflow_ref === WORKFLOW) && c.exp > now - 30 && (c.nbf || 0) < now + 60;
}

// ── Qdrant·Voyage
async function q(method, path, body) {
  const r = await fetch(`${process.env.QDRANT_URL}${path}`, { method, headers: { "api-key": process.env.QDRANT_API_KEY, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status === 404 && method === "GET") return null;
  if (!r.ok) throw new Error(`Qdrant ${method} ${path.split("?")[0]} 실패 (${r.status}): ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).result;
}
const P = (c) => `/collections/${encodeURIComponent(c)}`;
async function ensure(c, vectors) { if (!(await q("GET", P(c)))) await q("PUT", P(c), { vectors: vectors ? { size: DIM, distance: "Cosine" } : {} }); }
async function scroll(c, { payload = true, vector = false, limit = 200 } = {}) {
  if (!(await q("GET", P(c)))) return [];
  const out = []; let offset;
  for (let g = 0; g < 200; g++) {
    const r = await q("POST", `${P(c)}/points/scroll`, { limit, with_payload: payload, with_vector: vector, ...(offset ? { offset } : {}) });
    out.push(...r.points); offset = r.next_page_offset;
    if (!offset) break;
  }
  return out;
}
const idsOf = async (c, title) => (await scroll(c, { payload: ["book_title"] })).filter((p) => p.payload.book_title === title).map((p) => p.id);
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
async function drop(c, ids) { for (const g of chunk(ids, 200)) await q("POST", `${P(c)}/points/delete?wait=true`, { points: g }); }
async function copy(from, to, ids, vector) {
  for (const g of chunk(ids, vector ? 40 : 6)) {
    const pts = await q("POST", `${P(from)}/points`, { ids: g, with_payload: true, with_vector: vector });
    if (pts.length !== g.length) throw new Error(`${from}에서 ${g.length}건 중 ${pts.length}건만 읽힘`);
    await q("PUT", `${P(to)}/points?wait=true`, { points: pts.map((p) => ({ id: p.id, payload: p.payload, vector: vector ? p.vector : {} })) });
  }
}
async function embed(input, type = "document") {
  for (let t = 0; ; t++) {
    const r = await fetch("https://api.voyageai.com/v1/embeddings", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.VOYAGE_API_KEY}` }, body: JSON.stringify({ input, model: "voyage-3.5", input_type: type, output_dimension: DIM }) });
    if (r.ok) return (await r.json()).data.map((d) => d.embedding);
    if ((r.status !== 429 && r.status < 500) || t >= 3) throw new Error(`Voyage 임베딩 실패 (${r.status}): ${(await r.text()).slice(0, 200)}`);
    await new Promise((s) => setTimeout(s, 3000 * 2 ** t));
  }
}
const NS_URL = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");
export function uuid5(ns, name) {
  const h = crypto.createHash("sha1").update(ns).update(Buffer.from(name, "utf8")).digest().subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
const NS_BOOK = Buffer.from(uuid5(NS_URL, "krx_listing_disclosure").replace(/-/g, ""), "hex");
const need = (v, m) => { if (!v) throw new Error(m); return v; };
const FIG = (c) => `${c}__figures`;
const NEXT = (c) => `${c}__next`, PREV = (c) => `${c}__prev`;

const OPS = {
  // 지금 저장된 책과 개수
  async titles(c) {
    const n = {}, f = {};
    for (const p of await scroll(c, { payload: ["book_title"] })) n[p.payload.book_title] = (n[p.payload.book_title] || 0) + 1;
    for (const p of await scroll(FIG(c), { payload: ["book_title"] })) f[p.payload.book_title] = (f[p.payload.book_title] || 0) + 1;
    return { titles: Object.keys(n).sort().map((t) => ({ title: t, chunks: n[t], figures: f[t] || 0 })) };
  },
  // 옛 판의 글(대조용)과 그림 목록(제목·고친 내용)
  async old(c, { title }) {
    const pts = (await scroll(c)).filter((p) => p.payload.book_title === title).map((p) => p.payload);
    const figs = (await scroll(FIG(c), { payload: ["book_title", "figure_id", "title", "page", "note", "corrected"] })).filter((p) => p.payload.book_title === title).map((p) => p.payload);
    return { chunks: pts.filter((p) => p.content_type !== "figure_caption"), captions: pts.filter((p) => p.content_type === "figure_caption"), figures: figs };
  },
  // 대기 칸 비우기
  async begin(c, { title }) {
    need(title, "title 없음");
    await ensure(NEXT(c), true); await ensure(FIG(NEXT(c)), false);
    await drop(NEXT(c), await idsOf(NEXT(c), title)); await drop(FIG(NEXT(c)), await idsOf(FIG(NEXT(c)), title));
    return {};
  },
  async stage(c, { title, chunks }) {
    need(title && Array.isArray(chunks) && chunks.length && chunks.length <= 50, "글은 한 번에 1~50건");
    if (chunks.some((x) => !x.text || x.book_title !== title || !Number.isInteger(x.chunk_index))) throw new Error("글 형식 오류(text·book_title·chunk_index)");
    const v = await embed(chunks.map((x) => x.text));
    await q("PUT", `${P(NEXT(c))}/points?wait=true`, { points: chunks.map((x, i) => ({ id: uuid5(NS_BOOK, `${title}-${x.chunk_index}`), vector: v[i], payload: x })) });
    return { staged: chunks.length };
  },
  async figures(c, { title, figures }) {
    need(title && Array.isArray(figures) && figures.length, "그림 없음");
    if (figures.some((x) => !/^[A-Za-z0-9_-]{3,60}$/.test(x.figure_id || "") || !x.png || x.book_title !== title)) throw new Error("그림 형식 오류");
    await q("PUT", `${P(FIG(NEXT(c)))}/points?wait=true`, { points: figures.map((x) => ({ id: uuid5(NS_URL, x.figure_id), vector: {}, payload: x })) });
    return { staged: figures.length };
  },
  async commit(c, { title, old_title = null, chunks, figures = 0 }) {
    need(title && title !== old_title && chunks > 0, "새 판 이름·개수 확인 필요");
    const nx = await idsOf(NEXT(c), title), nf = await idsOf(FIG(NEXT(c)), title);
    if (nx.length !== chunks || nf.length !== figures) throw new Error(`대기 칸 개수가 다름: 글 ${nx.length}/${chunks}, 그림 ${nf.length}/${figures}`);
    await ensure(c, true); await ensure(FIG(c), false); await ensure(PREV(c), true); await ensure(FIG(PREV(c)), false);
    if ((await idsOf(c, title)).length) throw new Error("같은 이름의 판이 이미 저장돼 있음");
    const ox = old_title ? await idsOf(c, old_title) : [], of = old_title ? await idsOf(FIG(c), old_title) : [];
    if (old_title && !ox.length) throw new Error(`옛 판 '${old_title}'을 찾지 못함`);
    const liveF = new Set((await scroll(FIG(c), { payload: false })).map((p) => p.id));
    if (nf.some((i) => liveF.has(i))) throw new Error("그림 번호가 저장된 그림과 겹침");
    if (ox.length) {
      await copy(c, PREV(c), ox, true); await copy(FIG(c), FIG(PREV(c)), of, false);
      const a = new Set(await idsOf(PREV(c), old_title)), b = new Set(await idsOf(FIG(PREV(c)), old_title));
      if (!ox.every((i) => a.has(i)) || !of.every((i) => b.has(i))) throw new Error("옛 판 보관이 완전하지 않아 교체하지 않음");
    }
    try {
      await copy(NEXT(c), c, nx, true); await copy(FIG(NEXT(c)), FIG(c), nf, false);
      if ((await idsOf(c, title)).length !== chunks || (await idsOf(FIG(c), title)).length !== figures) throw new Error("넣은 개수가 다름");
      await drop(c, ox); await drop(FIG(c), of);
      if (old_title && (await idsOf(c, old_title)).length) throw new Error("옛 판이 남아 있음");
    } catch (e) {
      await drop(c, nx); await drop(FIG(c), nf);
      if (ox.length) { await copy(PREV(c), c, ox, true); await copy(FIG(PREV(c)), FIG(c), of, false); }
      throw new Error(`교체 실패, 옛 판으로 되돌림: ${e.message}`);
    }
    await drop(NEXT(c), nx); await drop(FIG(NEXT(c)), nf);
    return { title, chunks, figures, replaced: old_title, old_chunks: ox.length, old_figures: of.length };
  },
  // 보관 칸의 옛 판으로 되돌리기
  async rollback(c, { title, old_title }) {
    const ox = await idsOf(PREV(c), need(old_title, "old_title 없음")), of = await idsOf(FIG(PREV(c)), old_title);
    if (!ox.length) throw new Error("보관된 옛 판이 없음");
    await copy(PREV(c), c, ox, true); await copy(FIG(PREV(c)), FIG(c), of, false);
    if ((await idsOf(c, old_title)).length < ox.length) throw new Error("되돌린 개수가 다름 — 새 판은 지우지 않음");
    if (title && title !== old_title) { await drop(c, await idsOf(c, title)); await drop(FIG(c), await idsOf(FIG(c), title)); }
    return { restored: old_title, chunks: ox.length, figures: of.length };
  },
  // 두 판 전 보관본 지우기(보관 칸에서만)
  async purge(c, { title }) {
    const a = await idsOf(PREV(c), need(title, "title 없음")), b = await idsOf(FIG(PREV(c)), title);
    await drop(PREV(c), a); await drop(FIG(PREV(c)), b);
    return { chunks: a.length, figures: b.length };
  },
  async search(c, { query, limit = 5 }) {
    const [v] = await embed([need(query, "query 없음")], "query");
    const r = await q("POST", `${P(c)}/points/query`, { query: v, limit, with_payload: true });
    return { hits: r.points.map((p) => ({ score: p.score, title: p.payload.book_title, page: p.payload.page_start, figure_id: p.payload.figure_id || null, text: String(p.payload.text || "").slice(0, 200) })) };
  },
  // 시험용 컬렉션만 통째로 지운다
  async clean(c) {
    if (c !== TEST) throw new Error("시험용 컬렉션만 지울 수 있음");
    for (const x of [c, FIG(c), NEXT(c), FIG(NEXT(c)), PREV(c), FIG(PREV(c))]) if (await q("GET", P(x))) await q("DELETE", P(x));
    return {};
  },
};

// 거래소 자료실 첨부 받기 — kind.krx.co.kr의 PDF만
export async function fetchPdf(u) {
  const x = new URL(u);
  if (x.protocol !== "https:" || x.hostname !== "kind.krx.co.kr" || !x.pathname.startsWith("/external/dst/") || !/\.pdf$/i.test(x.pathname)) throw new Error("거래소 자료실(kind.krx.co.kr) PDF 주소만 받습니다");
  const r = await fetch(x, { redirect: "error", headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", Referer: "https://kind.krx.co.kr/" }, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`자료실 응답 ${r.status}`);
  return r;
}
export async function run(body) {
  const { op, collection, ...args } = body || {};
  if (!Object.hasOwn(OPS, op)) throw new Error("알 수 없는 작업");
  if (!ALLOWED.has(collection)) throw new Error("이 컬렉션은 자동 교체 대상이 아닙니다");
  return OPS[op](collection, args);
}
