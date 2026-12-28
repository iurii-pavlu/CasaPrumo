/**
 * Exports (CSV and others) are journalled like any write (invariant 7,
 * docs/BACKEND.md §3, §8.1): who downloaded which data, with which filters
 * and how many rows. Every export in the app goes through `auditedExport`;
 * B-06 wires the Finance, Reports, journal and contractor downloads to it.
 */
import { withAudit } from "./journal";
import type { AuditContext, AuditSection, DbExecutor } from "./types";

export interface ExportRequest {
  section: AuditSection;
  /** What is exported, e.g. "ledger", "audit_journal", "contractor_report". */
  entityType: string;
  /** File name shown to the user, e.g. "lancamentos-2026-12.csv". */
  fileName: string;
  format: "csv" | "xlsx" | "pdf" | "json" | "jsonl" | "zip" | "jpeg";
  /** The filters the file was built with (period, city, person); masked like any diff. */
  filters?: Record<string, unknown>;
}

export interface ExportFile<T> {
  content: T;
  rowCount: number;
  /** The journal's sentence when «N строк» would not say what left (a photo, C-03). */
  summaryRu?: string;
  /** More about what left, for the journal: ids only; masked like any diff. */
  details?: Record<string, unknown>;
}

/**
 * Builds the file with `produce` (reading through the same transaction) and
 * writes the `export` entry; the file is returned only if the entry was
 * committed, so there is no download without its journal line.
 */
export async function auditedExport<T>(
  db: DbExecutor,
  context: AuditContext,
  request: ExportRequest,
  produce: (tx: DbExecutor) => Promise<ExportFile<T>>,
): Promise<ExportFile<T>> {
  return withAudit(db, context, async (tx, audit) => {
    const file = await produce(tx);
    audit.record({
      section: request.section,
      action: "export",
      entityType: request.entityType,
      entityId: request.fileName,
      summaryRu:
        file.summaryRu ??
        `Экспорт ${request.format.toUpperCase()} «${request.fileName}»: ${file.rowCount} строк`,
      diff: {
        after: {
          format: request.format,
          rows: file.rowCount,
          filters: request.filters ?? {},
          ...file.details,
        },
      },
    });
    return file;
  });
}
