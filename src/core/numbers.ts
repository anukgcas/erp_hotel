import type { Tx } from "./db";

const SEQ = ["seq_booking", "seq_folio", "seq_receipt", "seq_bill", "seq_order", "seq_ticket", "seq_transfer", "seq_mr", "seq_po", "seq_grn", "seq_voucher", "seq_expense", "seq_vpay", "seq_agreement", "seq_task", "seq_case"] as const;
export async function nextNo(tx: Tx, seq: (typeof SEQ)[number], prefix: string): Promise<string> {
  if (!SEQ.includes(seq)) throw new Error("bad sequence");
  const r = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT nextval('${seq}') AS n`);
  return `${prefix}-${r[0].n}`;
}
