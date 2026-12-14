import { createHash } from "node:crypto";
import { prismaClient } from "./index";
import { MAX_IMAGE_BYTES } from "@repo/common/types";
import { putObject } from "@repo/backend-common/storage";
import { readDimensions, sniffImageType, type Dimensions } from "@repo/backend-common/imageSize";

/** Why bytes were not stored, with the status and sentence to answer with. */
/** Image bytes one account may store. */
export const MAX_STORAGE_BYTES_PER_USER = 250 * 1024 * 1024;
export const STORAGE_FULL = "You have used all the image storage this account gets. Remove some images to add more.";

/** The image bytes an account stores. */
export async function storedBytes(userId: string): Promise<number> {
  const used = await prismaClient.file.aggregate({ where: { userId }, _sum: { size: true } });
  return used._sum.size ?? 0;
}

export class ImageRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type StoredImage = { hash: string; width: number; height: number; mimeType: string; created: boolean };

/**
 * Stores image bytes the way every image is kept, trusting nothing about them:
 *   size  within the cap
 *   type  starts like a PNG, JPEG, WebP or GIF
 *   size  in pixels, from the header (else `fallback`)
 * then writes the object under its SHA-256 and the File row. A row that
 * already exists (two tabs confirming one paste, the same picture made twice)
 * is the outcome wanted anyway: `created` says which.
 */
export async function storeImage(
  bytes: Buffer,
  userId: string,
  { fallback, altText }: { fallback?: Dimensions; altText?: string } = {}
): Promise<StoredImage> {
  if (bytes.length > MAX_IMAGE_BYTES) throw new ImageRefused(413, "That image is too large");
  const mimeType = sniffImageType(bytes);
  if (!mimeType) throw new ImageRefused(422, "That file is not a PNG, JPEG, WebP or GIF");
  const size = readDimensions(bytes) ?? fallback;
  if (!size) throw new ImageRefused(422, "That image's size could not be read");
  const hash = createHash("sha256").update(bytes).digest("hex");

  await putObject(hash, bytes, mimeType);
  try {
    await prismaClient.file.create({
      data: { hash, mimeType, size: bytes.length, width: size.width, height: size.height, userId, ...(altText && { altText }) },
    });
    return { hash, ...size, mimeType, created: true };
  } catch (err: any) {
    if (err?.code !== "P2002") throw err;
    return { hash, ...size, mimeType, created: false };
  }
}
