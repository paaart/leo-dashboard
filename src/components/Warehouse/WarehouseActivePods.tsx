"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { getErrorMessage } from "@/lib/errors";
import type { WarehousePodSummary } from "@/lib/warehouse/types";
import {
  listWarehousePods,
  deleteWarehousePod,
  uploadPodDocument,
  deletePodDocument,
} from "@/lib/warehouse/pods";
import { accrueAllWarehousePods } from "@/lib/warehouse/queries";
import WarehousePodHistoryView from "./Ledger/WarehousePodLedger";
import {
  EmptyState,
  LoadingState,
  PageHeader,
  SectionCard,
} from "@/components/shared/DashboardUI";
import WarehouseSummaryCards from "./WarehouseSummaryCards";
import { buttonSecondary, inputField } from "@/components/shared/ui";
import {
  TablePagination,
  paginateItems,
} from "@/components/FuelTracker/TablePagination";

const POD_PAGE_SIZE = 50;
type DocumentKind = "packingList" | "ledgerRecord" | "storageContract";
type OpenDocument = { podId: string; kind: DocumentKind; path: string; label: string };

function formatCurrency(value: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value || 0);
}

// function fmtDate(value?: string | null) {
//   if (!value) return "-";
//   return new Date(value).toLocaleDateString("en-IN");
// }

function statusBadgeClass(b: "green" | "yellow" | "red") {
  if (b === "red") {
    return "border-danger/25 bg-danger-soft text-danger-soft-fg";
  }
  if (b === "yellow") {
    return "border-warning/25 bg-warning-soft text-warning-soft-fg";
  }
  return "border-success/25 bg-success-soft text-success-soft-fg";
}

export default function WarehouseActivePods() {
  const [rows, setRows] = useState<WarehousePodSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<WarehousePodSummary | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [summaryReady, setSummaryReady] = useState(false);
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);
  const [uploadingDocument, setUploadingDocument] = useState<string | null>(null);
  const [openDocument, setOpenDocument] = useState<OpenDocument | null>(null);
  const [deletingDocument, setDeletingDocument] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setSummaryReady(false);
    try {
      await accrueAllWarehousePods();
      const data = await listWarehousePods();
      setRows(data);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || "Failed to load warehouse pods");
      setRows([]);
    } finally {
      setSummaryRefreshKey((current) => current + 1);
      setSummaryReady(true);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return rows;

    return rows.filter((r) => {
      return (
        r.name.toLowerCase().includes(s) ||
        r.contact.toLowerCase().includes(s) ||
        (r.company_name ?? "").toLowerCase().includes(s) ||
        (r.location_name ?? "").toLowerCase().includes(s)
      );
    });
  }, [rows, q]);

  // KPIs (count + total due) intentionally aggregate over the full filtered
  // set, not the current page.
  const totalDueAll = useMemo(
    () => filtered.reduce((sum, r) => sum + (Number(r.total_due) || 0), 0),
    [filtered]
  );

  const paginated = useMemo(
    () => paginateItems(filtered, page, POD_PAGE_SIZE),
    [filtered, page]
  );

  const handleDelete = async (row: WarehousePodSummary) => {
    const ok = window.confirm(
      `Delete "${row.name}"?\n\nThis will permanently remove the pod and related cycle/transaction data.`
    );

    if (!ok) return;

    setDeletingId(row.id);

    try {
      await deleteWarehousePod(row.id);
      toast.success("Pod deleted");

      setRows((prev) => prev.filter((x) => x.id !== row.id));

      if (selected?.id === row.id) {
        setSelected(null);
      }
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || "Failed to delete pod");
    } finally {
      setDeletingId(null);
    }
  };

  const handleDocumentUpload = async (
    podId: string,
    kind: DocumentKind,
    file: File,
  ) => {
    const key = `${podId}:${kind}`;
    setUploadingDocument(key);
    try {
      const { path } = await uploadPodDocument(podId, kind, file);
      setRows((prev) =>
        prev.map((row) => {
          if (row.id !== podId) return row;
          if (kind === "packingList") return { ...row, packing_list_path: path };
          if (kind === "ledgerRecord") return { ...row, ledger_record_path: path };
          return { ...row, storage_contract_path: path };
        }),
      );
      toast.success("Document uploaded");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || "Failed to upload document");
    } finally {
      setUploadingDocument(null);
    }
  };

  const handleDocumentDelete = async () => {
    if (!openDocument) return;
    if (!window.confirm(`Delete the ${openDocument.label} for this POD?`)) return;
    setDeletingDocument(true);
    try {
      await deletePodDocument(openDocument.podId, openDocument.kind, openDocument.path);
      setRows((prev) => prev.map((row) => {
        if (row.id !== openDocument.podId) return row;
        if (openDocument.kind === "packingList") return { ...row, packing_list_path: null };
        if (openDocument.kind === "ledgerRecord") return { ...row, ledger_record_path: null };
        return { ...row, storage_contract_path: null };
      }));
      setOpenDocument(null);
      toast.success("Document deleted");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || "Failed to delete document");
    } finally {
      setDeletingDocument(false);
    }
  };

  if (selected) {
    return (
      <WarehousePodHistoryView
        pod={selected}
        onBack={() => setSelected(null)}
      />
    );
  }

  return (
    <div className="min-h-full bg-canvas px-4 py-6 text-fg sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <PageHeader
          eyebrow="Storage"
          title="Warehouse Management"
          subtitle="Manage warehouse clients, PODs, billing, payments, and storage ledgers."
        />

        <WarehouseSummaryCards
          enabled={summaryReady}
          refreshKey={summaryRefreshKey}
        />

        <SectionCard
          title="Warehouse PODs"
          description="Review active PODs, balances, due dates, and ledger actions."
          action={
            loading ? null : (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm text-fg-muted">
                  {filtered.length} active
                </div>
                <div className="rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm font-semibold text-accent">
                  {formatCurrency(totalDueAll)}
                </div>
              </div>
            )
          }
        >
          <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              placeholder="Search by name, contact, company, or location..."
              className={`${inputField} lg:max-w-xl`}
            />
            <button
              type="button"
              onClick={() => void load()}
              className={buttonSecondary}
            >
              Refresh
            </button>
          </div>

          {loading ? (
            <LoadingState label="Loading active PODs" />
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No active PODs"
              description="Active warehouse PODs will appear here once clients are created."
            />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-edge bg-surface shadow-card">
              <table className="min-w-270 w-full text-sm">
                <thead className="bg-surface-2 text-fg-muted">
                  <tr>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">
                      Sl no
                    </th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">
                      Client
                    </th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">
                      Company
                    </th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">
                      Location
                    </th>
                    {/* <th className="border-b border-edge px-4 py-3 text-left font-semibold">
                      Next Charge
                    </th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">
                      Next Payment
                    </th> */}
                    <th className="border-b border-edge px-4 py-3 text-right font-semibold">
                      Total Due
                    </th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">
                      Status
                    </th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">Packing list</th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">LR</th>
                    <th className="border-b border-edge px-4 py-3 text-left font-semibold">Storage contract</th>
                    <th className="border-b border-edge px-4 py-3 text-right font-semibold">
                      Actions
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-edge">
                  {paginated.items.map((r, idx) => (
                    <tr
                      key={r.id}
                      onClick={() => setSelected(r)}
                      className="cursor-pointer bg-surface transition-colors hover:bg-surface-2/60"
                    >
                      <td className="px-4 py-3 text-fg-muted">
                        <div className="font-medium text-fg">
                          {(paginated.page - 1) * POD_PAGE_SIZE + idx + 1}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-fg">
                          {r.name}
                        </div>
                        <div className="text-xs text-fg-muted">
                          {r.client_id ?? "-"} • {r.contact}
                        </div>
                      </td>

                      <td className="px-4 py-3 text-fg-muted">
                        {r.company_name ?? "-"}
                      </td>

                      <td className="px-4 py-3 text-fg-muted">
                        {r.location_name ?? "-"}
                      </td>

                      {/* <td className="px-4 py-3 text-fg-muted">
                        {fmtDate(r.next_charge_date)}
                      </td>

                      <td className="px-4 py-3 text-fg-muted">
                        {fmtDate(r.next_payment_date)}
                      </td> */}

                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-accent">
                        {formatCurrency(Number(r.total_due))}
                      </td>

                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium capitalize ${statusBadgeClass(
                            r.severity_band
                          )}`}
                        >
                          {r.severity_band === "red"
                            ? "Overdue"
                            : r.severity_band === "yellow"
                            ? "Pending"
                            : "Healthy"}
                        </span>
                      </td>

                      <DocumentCell
                        podId={r.id}
                        kind="packingList"
                        path={r.packing_list_path}
                        uploading={uploadingDocument === `${r.id}:packingList`}
                        onUpload={handleDocumentUpload}
                        onView={(path) => setOpenDocument({ podId: r.id, kind: "packingList", path, label: "packing list" })}
                      />
                      <DocumentCell
                        podId={r.id}
                        kind="ledgerRecord"
                        path={r.ledger_record_path}
                        uploading={uploadingDocument === `${r.id}:ledgerRecord`}
                        onUpload={handleDocumentUpload}
                        onView={(path) => setOpenDocument({ podId: r.id, kind: "ledgerRecord", path, label: "Ledger Record" })}
                      />
                      <DocumentCell
                        podId={r.id}
                        kind="storageContract"
                        path={r.storage_contract_path}
                        uploading={uploadingDocument === `${r.id}:storageContract`}
                        onUpload={handleDocumentUpload}
                        onView={(path) => setOpenDocument({ podId: r.id, kind: "storageContract", path, label: "storage contract" })}
                      />

                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDelete(r);
                          }}
                          disabled={deletingId === r.id}
                          className="inline-flex min-h-9 items-center justify-center rounded-lg border border-danger/30 bg-danger-soft px-3 text-sm font-medium text-danger-soft-fg transition hover:border-danger/50 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {deletingId === r.id ? "Deleting..." : "Delete"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {filtered.length > 0 ? (
            <div className="mt-4">
              <TablePagination
                page={paginated.page}
                totalItems={filtered.length}
                onPageChange={setPage}
                label="pods"
                pageSize={POD_PAGE_SIZE}
              />
            </div>
          ) : null}
        </SectionCard>
      </div>
      {openDocument ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label={`View ${openDocument.label}`}>
          <div className="flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-edge bg-surface shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-edge px-4 py-3">
              <h2 className="font-semibold text-fg">{openDocument.label}</h2>
              <div className="flex items-center gap-2">
                <button type="button" onClick={handleDocumentDelete} disabled={deletingDocument} className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-medium text-danger-soft-fg disabled:opacity-60">{deletingDocument ? "Deleting…" : "Delete document"}</button>
                <button type="button" onClick={() => setOpenDocument(null)} className={buttonSecondary}>Close</button>
              </div>
            </div>
            <iframe title={openDocument.label} className="min-h-0 flex-1 bg-white" src={`/api/warehouse/pods/documents?path=${encodeURIComponent(openDocument.path)}`} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DocumentCell({
  podId,
  kind,
  path,
  uploading,
  onUpload,
  onView,
}: {
  podId: string;
  kind: DocumentKind;
  path: string | null;
  uploading: boolean;
  onUpload: (podId: string, kind: DocumentKind, file: File) => void;
  onView: (path: string) => void;
}) {
  return (
    <td className="px-4 py-3 text-left">
      {path ? (
        <button type="button" className="text-accent underline" onClick={(event) => { event.stopPropagation(); onView(path); }}>
          View
        </button>
      ) : (
        <label
          className="inline-flex cursor-pointer items-center rounded-md border border-edge px-2.5 py-1.5 text-xs font-medium text-accent hover:bg-surface-2"
          onClick={(event) => event.stopPropagation()}
        >
          {uploading ? "Uploading…" : "Upload PDF"}
          <input
            type="file"
            accept="application/pdf"
            className="sr-only"
            disabled={uploading}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onUpload(podId, kind, file);
              event.target.value = "";
            }}
          />
        </label>
      )}
    </td>
  );
}
