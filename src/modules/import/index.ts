import Papa from "papaparse";
import { z } from "zod";
import { prisma } from "@/core/db";
import { audit, type Actor } from "@/core/audit";
import * as md from "../masterdata";

type Spec = { label: string; columns: string[]; required: string[]; schema: z.ZodTypeAny; save: (tx: any, a: Actor, row: any) => Promise<"created" | "updated"> };

// Order matters: referenced data (departments, units, categories, room types) comes first.
export const IMPORT_KINDS: Record<string, Spec> = {
  departments: { label: "Departments", columns: ["code", "name"], required: ["code", "name"], schema: md.schemas.department, save: md.saveDepartment },
  units: { label: "Units (ml, pcs, kg)", columns: ["code", "name"], required: ["code", "name"], schema: md.schemas.unit, save: md.saveUnit },
  item_categories: { label: "Item categories", columns: ["code", "name"], required: ["code", "name"], schema: md.schemas.itemCategory, save: md.saveItemCategory },
  room_types: { label: "Room types", columns: ["code", "name", "baseRate", "capacity"], required: ["code", "name", "baseRate"], schema: md.schemas.roomType, save: md.saveRoomType },
  rooms: { label: "Rooms", columns: ["number", "floor", "typeCode", "active", "notes"], required: ["number", "typeCode"], schema: md.schemas.room, save: md.saveRoom },
  items: { label: "Stock items", columns: ["code", "name", "categoryCode", "unitCode", "cost", "reorderLevel", "isLiquor", "active"], required: ["code", "name", "categoryCode", "unitCode"], schema: md.schemas.item, save: md.saveItem },
  employees: { label: "Staff", columns: ["code", "name", "phone", "designation", "departmentCode", "joinDate", "monthlySalary", "active"], required: ["code", "name"], schema: md.schemas.employee, save: md.saveEmployee },
};

export const templateCsv = (kind: string) => IMPORT_KINDS[kind].columns.join(",") + "\n";

export type ImportReport = {
  batchId: string | null; kind: string; committed: boolean; total: number; created: number; updated: number;
  errors: { row: number; message: string }[];
};

class Rollback extends Error {}

export async function runImport(actor: NonNullable<Actor>, kind: string, csvText: string, opts: { commit: boolean; filename?: string }): Promise<ImportReport> {
  const spec = IMPORT_KINDS[kind];
  if (!spec) throw new Error("Unknown import type");
  const parsed = Papa.parse<Record<string, string>>(csvText.replace(/^\uFEFF/, ""), {
    header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim(),
  });
  const errors: { row: number; message: string }[] = [];
  const headers = parsed.meta.fields ?? [];
  const missing = spec.required.filter((c) => !headers.includes(c));
  const unknown = headers.filter((h) => !spec.columns.includes(h));
  if (missing.length) errors.push({ row: 0, message: `Missing column(s): ${missing.join(", ")}. Expected: ${spec.columns.join(", ")}` });
  if (unknown.length) errors.push({ row: 0, message: `Unknown column(s): ${unknown.join(", ")}` });
  for (const e of parsed.errors) errors.push({ row: (e.row ?? 0) + 2, message: e.message });

  const rows = parsed.data;
  let created = 0, updated = 0;
  if (errors.length === 0) {
    // Validate every row first (format), then run all writes in ONE transaction.
    const valid: { rowNo: number; data: any }[] = [];
    const seen = new Set<string>();
    rows.forEach((raw, i) => {
      const rowNo = i + 2; // header is line 1
      const cells: Record<string, string> = {};
      for (const c of spec.columns) if (c in raw && (String(raw[c] ?? "").trim() !== "" || spec.required.includes(c))) cells[c] = String(raw[c] ?? ""); // empty optional cell = use default
      const r = spec.schema.safeParse(cells);
      if (!r.success) { for (const iss of r.error.issues) errors.push({ row: rowNo, message: `${iss.path.join(".") || "row"}: ${iss.message}` }); return; }
      const key = String((r.data as any).code ?? (r.data as any).number);
      if (seen.has(key)) { errors.push({ row: rowNo, message: `Duplicate key "${key}" in this file` }); return; }
      seen.add(key);
      valid.push({ rowNo, data: r.data });
    });

    if (errors.length === 0) {
      try {
        await prisma.$transaction(async (tx) => {
          for (const v of valid) {
            try {
              const res = await spec.save(tx, actor, v.data);
              res === "created" ? created++ : updated++;
            } catch (e) {
              if (e instanceof md.RefError) errors.push({ row: v.rowNo, message: e.message }); else throw e;
            }
          }
          if (errors.length) throw new Rollback();
          if (!opts.commit) throw new Rollback(); // dry run: prove it works, then undo
          await audit(tx, actor, { action: "import.commit", entity: "Import", entityId: kind, newValue: { filename: opts.filename, rows: rows.length, created, updated } });
        }, { timeout: 60000 });
      } catch (e) { if (!(e instanceof Rollback)) throw e; }
    }
  }

  const committed = opts.commit && errors.length === 0;
  if (!committed && errors.length) { created = 0; updated = 0; }
  const batch = await prisma.importBatch.create({
    data: {
      kind, filename: opts.filename, status: committed ? "COMMITTED" : opts.commit ? "FAILED" : "DRY_RUN",
      totalRows: rows.length, okRows: committed || (!opts.commit && !errors.length) ? rows.length : 0, errorRows: errors.length, createdById: actor.id,
      errors: { create: errors.slice(0, 500).map((e) => ({ rowNo: e.row, message: e.message })) },
    },
  });
  return { batchId: batch.id, kind, committed, total: rows.length, created, updated, errors };
}
