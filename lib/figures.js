// 책 속 그림(흐름도·구조도) 원본 보관·조회(2026-12-26).
// 그림은 공개 저장소가 아니라 Qdrant의 '<컬렉션>__figures'(벡터 없는 컬렉션)에 PNG(base64)로 둔다 — 검색용 컬렉션에 넣으면
// 검색할 때마다 그림까지 함께 실려 와 느려진다. 글 설명 청크(content_type figure_caption)의 payload.figure_id가 이 그림을 가리킨다.
// 책의 오기를 바로잡은 그림은 payload.png에 고친 그림(주변 글자와 같은 글꼴·색, 그림 안에 고친 표시 없음), png_original에 책 원본, corrected: true, note에 고친 내용을 둔다.
import crypto from "node:crypto";

export const FIG_SUFFIX = "__figures";
const LINK_SEC = 3600;
const url = () => process.env.QDRANT_URL;
const key = () => process.env.QDRANT_API_KEY;

/** uuid5(NAMESPACE_URL, name) — 저장 스크립트(파이썬 uuid.uuid5)와 같은 값 */
export function figureUuid(figureId) {
  const ns = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");
  const h = crypto.createHash("sha1").update(ns).update(Buffer.from(String(figureId), "utf8")).digest().subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export async function getFigure(collection, figureId) {
  const res = await fetch(`${url()}/collections/${encodeURIComponent(collection + FIG_SUFFIX)}/points/${figureUuid(figureId)}`, { headers: { "api-key": key() } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Qdrant 그림 조회 실패 (${res.status})`);
  const p = (await res.json()).result?.payload;
  return p && p.figure_id === figureId ? p : null;
}

const sign = (c, id, exp) => crypto.createHmac("sha256", String(key())).update(`fig|${c}|${id}|${exp}`).digest("hex").slice(0, 40);
export function figureLink(collection, id) {
  const exp = Math.floor(Date.now() / 1000) + LINK_SEC;
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || "pdf-vector-db-mcp.vercel.app";
  return `https://${host}/api/figure?c=${encodeURIComponent(collection)}&id=${encodeURIComponent(id)}&e=${exp}&s=${sign(collection, id, exp)}`;
}
export function linkOk(c, id, exp, s) {
  if (!key() || !c || !id || !/^\d+$/.test(exp || "") || Number(exp) < Date.now() / 1000) return false;
  const a = Buffer.from(sign(c, id, exp)), b = Buffer.from(String(s || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
