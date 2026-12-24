import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { prisma } from "./db";
import { audit } from "./audit";

// Photos (faults, housekeeping proof) are stored on the hotel server's disk, never on a third-party service.
export const UPLOAD_DIR = process.env.UPLOAD_DIR ?? path.resolve("uploads");
const OK = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"]]);
const MAX = 6 * 1024 * 1024;

export class FileError extends Error {}

export async function saveAttachment(who: { id: string; name: string }, entityType: string, entityId: string, file: { type: string; size: number; bytes: () => Promise<Uint8Array> }) {
  const ext = OK.get(file.type);
  if (!ext) throw new FileError("Only JPG, PNG or WebP photos are allowed");
  if (file.size === 0) throw new FileError("The photo is empty");
  if (file.size > MAX) throw new FileError("Photo is too large (6 MB limit)");
  const id = randomBytes(12).toString("hex");
  const rel = path.join(new Date().toISOString().slice(0, 7), `${id}.${ext}`);
  const full = path.join(UPLOAD_DIR, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, await file.bytes());
  return prisma.$transaction(async (tx) => {
    const a = await tx.attachment.create({ data: { id, path: rel, mime: file.type, size: file.size, entityType, entityId, uploadedById: who.id } });
    await audit(tx, who, { action: "attachment.add", entity: entityType, entityId, newValue: { attachment: id, size: file.size } });
    return a;
  });
}

export async function readAttachment(id: string) {
  const a = await prisma.attachment.findUnique({ where: { id } });
  if (!a) return null;
  return { meta: a, data: await readFile(path.join(UPLOAD_DIR, a.path)) };
}
