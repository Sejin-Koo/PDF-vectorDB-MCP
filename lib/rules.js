// 사규 조문 찾기(순수 함수) — 시험 test/rules.test.mjs
const nz = (s) => String(s ?? "").replace(/\s/g, "");

/** 검색 대상이 아닌 보관용 컬렉션(인증 토큰 등) — 목록에서 빼고 조회도 막는다 */
export const isPrivateCollection = (name) => /_oauth$/i.test(String(name || ""));
/** 목록에 보이지 않는 컬렉션(그림 보관용·교체 대기·시험용 포함) */
export const isHiddenCollection = (name) => isPrivateCollection(name) || String(name).includes("__") || name === "book_update_test";

/**
 * 조문 표기를 읽는다. 종류를 나누지 않으면 "별표 1"이 제1조로, "부칙 제2조"가 본문 제2조로 조용히 바뀐다(2026-12-28 발견).
 *   { kind: "article"|"addenda"|"annex"|"text", no: "제56조"|null, label }
 */
export function parseArticleQuery(input) {
  const s = String(input ?? "").trim();
  if (!s) return null;
  const annex = s.match(/(별\s*표|별\s*지|별\s*첨|서\s*식)/);
  const num = (() => {
    const m = s.match(/(\d+)\s*조?\s*(?:의|-)\s*(\d+)/);
    if (m) return `제${m[1]}조의${m[2]}`;
    const m2 = s.match(/(\d+)/);
    return m2 ? `제${m2[1]}조` : null;
  })();
  if (annex) return { kind: "annex", no: null, word: nz(annex[1]), num: (s.match(/\d+/) || [null])[0], label: s };
  if (/부\s*칙/.test(s)) return { kind: "addenda", no: num, label: num ? `부칙 ${num}` : "부칙" };
  if (num) return { kind: "article", no: num, label: num };
  return { kind: "text", no: s, label: s };
}

export const isAddenda = (p) => nz(p?.payload?.chapter) === "부칙" || nz(p?.payload?.article_no) === "부칙";
const keyOf = (p) => {
  const m = nz(p.payload.article_no).match(/^제(\d+)조(?:의(\d+))?$/);
  return [isAddenda(p) ? 1 : 0, m ? +m[1] : nz(p.payload.article_no) === "부칙" ? 99999 : 99998, m && m[2] ? +m[2] : 0];
};
/** 본문 → 부칙 순. 전에는 부칙 제1조가 본문 제1조 옆에 끼어 인접 조문(context)에도 섞였다 */
export const sortArticles = (ps) => [...ps].sort((x, y) => { const a = keyOf(x), b = keyOf(y); return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]; });

/**
 * points에서 조문을 찾는다.
 * 돌려주는 값: { status, hits:[{doc,main,neighbors}], notes:[], docs:[…], byDoc }
 *   status: "ok" | "no_doc" | "toc" | "none" | "annex"
 */
export function findArticles(points, { doc_title, article_no, context = 0 }) {
  const all = points.filter((p) => p.payload && p.payload.article_no !== undefined);
  const titleOf = (p) => String(p.payload.doc_title || "(문서명 없음)");
  const allDocs = [...new Set(all.map(titleOf))].sort();
  let docs = allDocs, others = [];
  const notes = [];
  if (doc_title) {
    const n = nz(doc_title);
    const part = allDocs.filter((d) => nz(d).includes(n));
    if (!part.length) return { status: "no_doc", hits: [], notes, docs: allDocs, byDoc: {} };
    const exact = part.filter((d) => nz(d) === n);
    docs = exact.length ? exact : part;
    others = part.filter((d) => !docs.includes(d));
  }
  const group = (ds) => Object.fromEntries(ds.map((d) => [d, sortArticles(all.filter((p) => titleOf(p) === d))]));
  const byDoc = group(docs);
  if (others.length) notes.push(`'${doc_title}'와 이름이 똑같은 문서만 조회했습니다. 이름에 그 말이 든 다른 문서: ${others.join(", ")} — 필요하면 그 이름으로 조회하세요.`);
  if (!article_no || !String(article_no).trim()) return { status: "toc", hits: [], notes, docs, byDoc };

  const q = parseArticleQuery(article_no);
  if (q.kind === "annex") {
    const re = new RegExp(`${[...q.word].join("\\s*")}${q.num ? `\\s*(?:제\\s*)?${q.num}(?!\\d)` : ""}`);
    const seen = docs.flatMap((d) => byDoc[d].filter((p) => re.test(String(p.payload.text || ""))).map((p) => ({ doc: d, main: p, neighbors: [p] })));
    return { status: "annex", q, hits: seen, notes, docs, byDoc };
  }
  const match = (p) => {
    const a = nz(p.payload.article_no);
    if (q.kind === "addenda") return isAddenda(p) && (q.no ? a === q.no : true);
    return a === nz(q.no);
  };
  const pick = (bd) => Object.entries(bd).flatMap(([d, ps]) => ps.flatMap((p, i) => (match(p) ? [{ doc: d, main: p, neighbors: ps.slice(Math.max(0, i - context), i + context + 1) }] : [])));
  let hits = pick(byDoc);
  if (q.kind === "article") {
    // 본문 조문을 물었으면 본문만. 부칙에도 같은 번호가 있으면 알리고, 본문에 없고 부칙에만 있으면 부칙임을 밝혀 준다
    const drop = [];
    hits = hits.filter((h) => { if (!isAddenda(h.main) || !hits.some((o) => o.doc === h.doc && !isAddenda(o.main))) return true; drop.push(h.doc); return false; });
    if (drop.length) notes.push(`부칙에도 ${q.no}가 있는 문서: ${[...new Set(drop)].join(", ")} — 부칙 조문은 article_no="부칙 ${q.no}"로 조회하세요.`);
    const only = [...new Set(hits.filter((h) => isAddenda(h.main)).map((h) => h.doc))];
    if (only.length) notes.push(`${only.join(", ")}의 ${q.no}는 본문이 아니라 부칙 조문입니다.`);
  }
  if (!hits.length && others.length) {
    const o = [...new Set(pick(group(others)).map((h) => h.doc))];
    if (o.length) notes.push(`'${docs.join(", ")}'에는 없지만 ${o.join(", ")}에는 ${q.label}가 있습니다.`);
  }
  return { status: hits.length ? "ok" : "none", q, hits, notes, docs, byDoc };
}

/** 쪽 범위와 겹치는 청크 — 시작 쪽만 보면 p.353~355 청크가 354~356 요청에서 빠진다(2026-12-28 발견) */
export function overlapsPages(payload, from, to) {
  const s = payload?.page_start, e = typeof payload?.page_end === "number" ? payload.page_end : s;
  return typeof s === "number" && s <= (to ?? Number.MAX_SAFE_INTEGER) && e >= (from ?? Number.MIN_SAFE_INTEGER);
}
