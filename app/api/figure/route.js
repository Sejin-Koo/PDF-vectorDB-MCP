import { getFigure, linkOk } from "../../../lib/figures.js";

// get_book_figure가 준 서명 주소(1시간)로 그림 한 장을 내려 준다. 서명이 맞지 않으면 403
export async function GET(req) {
  const q = new URL(req.url).searchParams;
  const c = q.get("c"), id = q.get("id");
  if (!linkOk(c, id, q.get("e"), q.get("s"))) return new Response("주소가 만료됐거나 올바르지 않습니다. get_book_figure를 다시 부르세요.", { status: 403 });
  const f = await getFigure(c, id);
  if (!f) return new Response("그림이 없습니다", { status: 404 });
  return new Response(Buffer.from(f.png, "base64"), { headers: { "Content-Type": "image/png", "Cache-Control": "private, no-store" } });
}
