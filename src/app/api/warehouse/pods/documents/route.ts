import { NextResponse, type NextRequest } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { db } from "@/lib/db";
import { DOCUMENT_BUCKETS, uploadDocument } from "@/lib/documents/upload";

const BUCKET = DOCUMENT_BUCKETS.warehousePodDocuments;
const KINDS = {
  packingList: "packing_list_path",
  ledgerRecord: "ledger_record_path",
  storageContract: "storage_contract_path",
} as const;

function bad(error: string, status = 400) {
  return NextResponse.json({ ok: false, error }, { status });
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  const form = await req.formData();
  const podId = String(form.get("podId") ?? "");
  const kind = String(form.get("kind") ?? "") as keyof typeof KINDS;
  const file = form.get("file");
  if (!/^[0-9a-f-]{36}$/i.test(podId) || !(kind in KINDS)) return bad("Invalid document details");
  if (!(file instanceof File) || file.type !== "application/pdf" || file.size < 1 || file.size > 10 * 1024 * 1024) {
    return bad("Document must be a PDF up to 10 MB");
  }
  let path: string;
  try {
    path = (await uploadDocument(DOCUMENT_BUCKETS.warehousePodDocuments, {
      module: "warehouse", entity: "pod", entityId: podId, documentType: kind, ownerId: auth.user.id,
    }, file as File, true)).path;
  } catch (error) {
    return bad(error instanceof Error ? error.message : "Document upload failed", 500);
  }
  try {
    await db.query(`update public.warehouse_pods set ${KINDS[kind]} = $2, updated_at = now() where id = $1::uuid`, [podId, path]);
    return NextResponse.json({ ok: true, data: { path } }, { status: 201 });
  } catch {
    // The uploaded object is private; cleanup is best effort.
    return bad("Unable to save document", 500);
  }
}

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  const path = req.nextUrl.searchParams.get("path");
  if (!path) return bad("Invalid document path");
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUrl(path, 300);
  return error ? bad("Unable to open document", 500) : NextResponse.redirect(data.signedUrl);
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  let body: { podId?: string; kind?: string; path?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return bad("Invalid JSON body");
  }
  const podId = String(body.podId ?? "");
  const kind = String(body.kind ?? "") as keyof typeof KINDS;
  const path = String(body.path ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(podId) || !(kind in KINDS) || !path) {
    return bad("Invalid document details");
  }
  const current = await db.query<{ path: string | null }>(
    `select ${KINDS[kind]} as path from public.warehouse_pods where id = $1::uuid`,
    [podId],
  );
  if (current.rowCount === 0) return bad("Pod not found", 404);
  if (current.rows[0].path !== path) return bad("Document no longer belongs to this POD", 409);

  const { error } = await createAdminClient().storage.from(BUCKET).remove([path]);
  if (error) return bad("Unable to delete document", 500);
  await db.query(
    `update public.warehouse_pods set ${KINDS[kind]} = null, updated_at = now() where id = $1::uuid and ${KINDS[kind]} = $2`,
    [podId, path],
  );
  return NextResponse.json({ ok: true, data: { deleted: true } });
}
