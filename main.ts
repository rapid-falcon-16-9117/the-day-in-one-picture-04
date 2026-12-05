// the-day-in-one-picture-04 — main.ts
// Copies the pre-rendered front page (entry.png) to the output directory.
// The image is a whole PNG, at most 1 MiB and at most 1024 x 1024 pixels.
// Validation is done by reading the PNG header bytes directly, so a bad
// file fails loudly instead of being silently copied.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 1048576;
const MAX_DIMENSION = 1024;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

function fail(message: string): never {
  throw new Error(`main.ts: ${message}`);
}

function here(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function outputDir(): string {
  const fromEnv = process.env.MAKEFUN_OUTPUT_DIR;
  if (fromEnv && fromEnv.trim().length > 0) {
    return resolve(fromEnv);
  }
  return resolve("/output");
}

function isPng(bytes: Buffer): boolean {
  return bytes.length >= PNG_MAGIC.length && bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

function isJpeg(bytes: Buffer): boolean {
  return bytes.length >= JPEG_MAGIC.length && bytes.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC);
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  // A valid PNG carries its IHDR chunk right after the 8-byte signature:
  // 4 bytes length, 4 bytes "IHDR", then width and height as 4-byte
  // big-endian integers. Anything shorter cannot be a whole PNG.
  if (bytes.length < 33) {
    fail("file too short to hold a PNG header");
  }
  const chunkType = bytes.subarray(12, 16).toString("ascii");
  if (chunkType !== "IHDR") {
    fail(`first PNG chunk is ${JSON.stringify(chunkType)}, expected "IHDR"`);
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return { width, height };
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } {
  // Walk the JPEG segments until a Start Of Frame marker (0xC0-0xCF
  // except 0xC4, 0xC8, 0xCC) gives height then width, both big-endian.
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      fail("corrupt JPEG segment marker");
    }
    const marker = bytes[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) {
      fail("JPEG segment length runs past the end of the file");
    }
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      return { width, height };
    }
    offset += 2 + length;
  }
  fail("no Start Of Frame segment found in JPEG");
}

function checkImage(bytes: Buffer): void {
  if (bytes.length === 0) {
    fail("entry image is empty");
  }
  if (bytes.length > MAX_BYTES) {
    fail(`entry image is ${bytes.length} bytes, over the 1 MiB limit (${MAX_BYTES})`);
  }
  let dims: { width: number; height: number };
  if (isPng(bytes)) {
    dims = pngDimensions(bytes);
    // Structural check: a whole PNG ends with an IEND chunk (12 bytes:
    // zero length, "IEND", CRC). A truncated file fails here.
    if (bytes.length < 12 || bytes.subarray(bytes.length - 8, bytes.length - 4).toString("ascii") !== "IEND") {
      fail("PNG does not end with an IEND chunk — file looks truncated");
    }
  } else if (isJpeg(bytes)) {
    dims = jpegDimensions(bytes);
  } else {
    fail("entry image is neither PNG nor JPEG (magic bytes do not match)");
  }
  if (!Number.isFinite(dims.width) || !Number.isFinite(dims.height) || dims.width <= 0 || dims.height <= 0) {
    fail(`image dimensions are not positive: ${dims.width}x${dims.height}`);
  }
  if (dims.width > MAX_DIMENSION || dims.height > MAX_DIMENSION) {
    fail(`image is ${dims.width}x${dims.height}, over the 1024x1024 limit`);
  }
  console.log(`entry image OK: ${dims.width}x${dims.height}, ${bytes.length} bytes`);
}

function main(): void {
  const root = here();
  const source = join(root, "entry.png");
  if (!existsSync(source)) {
    fail(`entry.png not found next to main.ts at ${source}`);
  }
  const bytes = readFileSync(source);
  checkImage(bytes);
  const outDir = outputDir();
  mkdirSync(outDir, { recursive: true });
  const target = join(outDir, "entry.png");
  copyFileSync(source, target);
  const written = statSync(target);
  if (written.size !== bytes.length) {
    fail(`copied ${written.size} bytes but the source is ${bytes.length} bytes`);
  }
  // Re-read the copy and confirm it is byte-identical to the source.
  const copied = readFileSync(target);
  if (!copied.equals(bytes)) {
    fail("copied entry.png differs from the source bytes");
  }
  console.log(`wrote ${target} (${written.size} bytes)`);
}

main();
