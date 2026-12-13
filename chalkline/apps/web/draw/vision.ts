/**
 * The copy of an image a model is shown to point at its parts. Claude reads
 * an image without resizing it up to a long edge of 1568 pixels and 1568
 * tiles of 28; its docs say to resize yourself so coordinates map back. The
 * same size sits within OpenAI's high detail. `visionSize` is pure.
 */

export const VISION_EDGE = 1568;
export const VISION_TILES = 1568;
const TILE = 28;

const fits = (w: number, h: number) => Math.max(w, h) <= VISION_EDGE && Math.ceil(w / TILE) * Math.ceil(h / TILE) <= VISION_TILES;

/** The largest size of the same shape, never bigger than the image, within both limits: 1920×1080 is 1456×819. */
export function visionSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, VISION_EDGE / Math.max(width, height), TILE * Math.sqrt(VISION_TILES / (width * height)));
  const wide = width >= height;
  // step the long edge down a pixel at a time from the estimate, the short one following it
  for (let long = Math.max(1, Math.floor((wide ? width : height) * scale)); long > 1; long--) {
    const short = Math.max(1, Math.round((long * (wide ? height : width)) / (wide ? width : height)));
    const [w, h] = wide ? [long, short] : [short, long];
    if (fits(w, h)) return { width: w, height: h };
  }
  return { width: 1, height: 1 };
}

/** The picture at its vision size as JPEG, base64, the way uploads are downscaled. */
export async function visionCopy(bitmap: ImageBitmap): Promise<string> {
  const { width, height } = visionSize(bitmap.width, bitmap.height);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser could not prepare that image");
  // JPEG has no transparency: what's see-through reads as white, as on the light board
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
