import { fetchPdf, run, verifyOidc } from "../../../lib/ingest.js";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

// 해설서 새 판 자동 교체 — agent-relay-monitor의 book-update 작업만 부를 수 있다(lib/ingest.js 머리말)
export async function POST(req) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  let ok = false;
  try { ok = await verifyOidc(t); } catch (e) { console.log(`[ingest] 신분증 확인 오류: ${e.message}`); }
  if (!ok) return Response.json({ ok: false, error: "허용되지 않은 호출" }, { status: 401 });
  try {
    const b = await req.json();
    console.log(`[ingest] op=${b.op} collection=${b.collection || "-"} title=${b.title || "-"}`);
    if (b.op === "fetch") { const r = await fetchPdf(b.url); return new Response(r.body, { headers: { "Content-Type": "application/pdf", "Cache-Control": "no-store" } }); }
    return Response.json({ ok: true, ...(await run(b)) });
  } catch (e) {
    console.log(`[ingest] 실패: ${e.message}`);
    return Response.json({ ok: false, error: e.message }, { status: 422 });
  }
}
