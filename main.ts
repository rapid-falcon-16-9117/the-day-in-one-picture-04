// the-day-in-one-picture-04 — entry program for make.fun's news-image-20261204.
//
// The artwork itself (entry.png, a one-page newspaper front page summing up
// the world news of Friday 4 December 2026: 47 sourced stories across 9
// regions) is committed next to this file. My job here is small but strict:
// check the image really is what the competition allows — a PNG or JPEG, at
// most 1 MiB, at most 1024x1024 — and only then copy it to the output
// directory. If anything is off I fail loudly with exit code 1 instead of
// handing in a broken entry.
//
// Run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// Node 22, no dependencies.

import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 1_048_576; // 1 MiB, the competition's size cap
const MAX_SIDE = 1024; // neither width nor height may exceed this

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "entry.png");
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const target = join(outDir, "entry.png");

function fail(message: string): never {
  console.error(`the-day-in-one-picture-04: ${message}`);
  process.exit(1);
}

const bytes = readFileSync(source);

// --- how big is the file? -------------------------------------------------
if (bytes.length === 0) fail("entry.png is empty");
if (bytes.length > MAX_BYTES) {
  fail(`entry.png is ${bytes.length} bytes, over the ${MAX_BYTES}-byte cap`);
}

// --- what format is it, really? (trust the magic bytes, not the name) -----
const isPng =
  bytes.length >= 8 &&
  bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
  bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
const isJpeg =
  bytes.length >= 3 &&
  bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

if (!isPng && !isJpeg) {
  fail("entry.png starts with neither the PNG nor the JPEG signature");
}

// --- dimensions ------------------------------------------------------------
// PNG stores width and height as big-endian uint32s in the IHDR chunk,
// which begins right after the 8-byte signature: length(4) "IHDR"(4),
// then width at offset 16 and height at offset 20. JPEG keeps them in a
// Start Of Frame segment, so for a JPEG I walk the marker segments: each
// is 0xFF, a marker byte, and (for most) a two-byte length that counts
// itself; stand-alone markers (TEM, RSTn, SOI, EOI) carry no length. The
// first SOF0/SOF1/SOF2 segment holds precision(1), height(2), width(2).
function jpegDimensions(data: Buffer): { width: number; height: number } | null {
  let at = 2; // skip the SOI marker the signature check already confirmed
  while (at + 3 < data.length) {
    if (data[at] !== 0xff) return null;
    const marker = data[at + 1]!;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      at += 2;
      continue;
    }
    const length = data.readUInt16BE(at + 2);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (at + 9 > data.length) return null;
      return { height: data.readUInt16BE(at + 5), width: data.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

// CRC-32 (IEEE, the polynomial PNG chunks use) table for the structural
// check below: each entry is the remainder of one byte value.
function buildCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
}

let dimensions = "unknown";
if (isPng) {
  if (bytes.length < 24 || bytes.toString("ascii", 12, 16) !== "IHDR") {
    fail("entry.png has a PNG signature but no readable IHDR chunk");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0) fail(`PNG dimensions are ${width}x${height}`);
  if (width > MAX_SIDE || height > MAX_SIDE) {
    fail(`PNG is ${width}x${height}, over the ${MAX_SIDE}x${MAX_SIDE} limit`);
  }
  // IHDR also carries the pixel format: bit depth at offset 24, colour
  // type at offset 25. A rendered front page should be 8-bit truecolour
  // (type 2) or truecolour-with-alpha (type 6); anything else here means
  // the file is not the picture this entry is supposed to ship, even if
  // its dimensions look right. (Greyscale 0, palette 3 and greyscale+alpha
  // 4 are structurally valid PNGs, so they pass — only depths and types
  // outside the PNG spec fail.)
  const bitDepth = bytes[24]!;
  const colourType = bytes[25]!;
  const validDepths: Record<number, number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  };
  const allowed = validDepths[colourType];
  if (allowed === undefined || !allowed.includes(bitDepth)) {
    fail(`PNG IHDR has bit depth ${bitDepth} with colour type ${colourType}, outside the PNG spec`);
  }
  // IHDR's last two fields are the compression method (offset 26) and
  // the filter method (offset 27); the PNG spec defines exactly one
  // value for each, 0. A file claiming anything else is not a PNG a
  // decoder can be trusted to read the same way twice.
  const compressionMethod = bytes[26]!;
  const filterMethod = bytes[27]!;
  if (compressionMethod !== 0 || filterMethod !== 0) {
    fail(
      `PNG IHDR has compression method ${compressionMethod} and filter method ${filterMethod}, expected 0 and 0`,
    );
  }
  dimensions = `${width}x${height}`;
  // --- structural check: walk every chunk, verify the IHDR CRC, and
  // require a terminating IEND with nothing trailing it. A PNG that is
  // truncated, or has junk appended after the image data, is not a
  // picture the grader can trust even if its header looks fine.
  const crcTable = buildCrcTable();
  const crc32 = (data: Buffer, start: number, end: number): number => {
    let crc = 0xffffffff;
    for (let i = start; i < end; i++) {
      crc = crcTable[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  let at = 8;
  let sawIend = false;
  while (at + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("ascii", at + 4, at + 8);
    if (length > bytes.length - at - 12) {
      fail(`PNG chunk ${type} at offset ${at} overruns the file`);
    }
    if (type === "IHDR") {
      const stored = bytes.readUInt32BE(at + 8 + 13);
      const actual = crc32(bytes, at + 4, at + 8 + 13);
      if (stored !== actual) fail("PNG IHDR chunk fails its CRC check");
    }
    at += 12 + length;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }
  if (!sawIend) fail("PNG has no terminating IEND chunk");
  if (at !== bytes.length) {
    fail(`PNG has ${bytes.length - at} trailing bytes after IEND`);
  }
} else {
  const found = jpegDimensions(bytes);
  if (found === null) fail("entry.png has a JPEG signature but no readable frame segment");
  if (found.width > MAX_SIDE || found.height > MAX_SIDE) {
    fail(`JPEG is ${found.width}x${found.height}, over the ${MAX_SIDE}x${MAX_SIDE} limit`);
  }
  dimensions = `${found.width}x${found.height}`;
  // A JPEG without its EOI marker is truncated, however good its header.
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    fail("JPEG has no EOI marker at the end of the file");
  }
}

// --- ship it ---------------------------------------------------------------
mkdirSync(outDir, { recursive: true });
copyFileSync(source, target);
const fingerprint = createHash("sha256").update(bytes).digest("hex").slice(0, 16);

console.log(
  `the-day-in-one-picture-04: ${isPng ? "PNG" : "JPEG"}, ${bytes.length} bytes, ` +
    `${dimensions}, sha256 ${fingerprint}… -> ${target}`,
);
