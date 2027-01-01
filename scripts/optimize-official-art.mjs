import sharp from 'sharp';
import { losslessCompressPng } from '@napi-rs/image';
import path from 'path';
import fs from 'fs/promises';

const ROOT = process.cwd();
const SOURCE = path.join(ROOT, 'public', 'official_art');
const OUTPUT = path.join(SOURCE, 'small');
const IMAGE_EXTS = new Set(['.webp', '.jpg', '.jpeg', '.png']);
// Cloudflare Pages rejects any file larger than this.
const MAX_BYTES = 25 * 1024 * 1024;
const mib = bytes => (bytes / 1024 / 1024).toFixed(1) + ' MiB';

// Recompresses an oversized PNG in place. Only written if every decoded pixel is unchanged.
async function shrinkOversized(file) {
  const label = path.basename(file);
  const original = await fs.readFile(file);
  if (original.length <= MAX_BYTES) return true;

  if (path.extname(file).toLowerCase() !== '.png') {
    console.error(`  TOO BIG ${label}: ${mib(original.length)} (only PNG can be shrunk losslessly)`);
    return false;
  }

  console.log(`  ${label} is ${mib(original.length)}, recompressing losslessly...`);
  const smaller = await losslessCompressPng(original);
  const pixels = input => sharp(input).ensureAlpha().toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
  const [before, after] = await Promise.all([pixels(original), pixels(smaller)]);

  if (!before.equals(after)) {
    console.error(`  ERROR ${label}: pixels differ after recompression, file left untouched`);
    return false;
  }
  if (smaller.length < original.length) await fs.writeFile(file, smaller);

  const size = Math.min(smaller.length, original.length);
  if (size > MAX_BYTES) {
    console.error(`  TOO BIG ${label}: still ${mib(size)} after lossless recompression`);
    return false;
  }
  console.log(`  ${label}: ${mib(original.length)} → ${mib(size)}, pixels identical`);
  return true;
}

async function main() {
  await fs.mkdir(OUTPUT, { recursive: true });

  const entries = await fs.readdir(SOURCE, { withFileTypes: true });
  const files = entries
    .filter(e => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
    .map(e => path.join(SOURCE, e.name));

  let total = 0, errors = 0;
  for (const inputPath of files) {
    try {
      if (!(await shrinkOversized(inputPath))) errors++;
    } catch (err) {
      console.error(`  ERROR ${path.basename(inputPath)}: ${err.message}`);
      errors++;
    }

    const name = path.basename(inputPath, path.extname(inputPath)) + '.webp';
    const outputPath = path.join(OUTPUT, name);
    // A copy in small/originals/ means the thumbnail was hand-cropped; don't overwrite it.
    try {
      await fs.access(path.join(OUTPUT, 'originals', name));
      console.log(`  skip ${name} (custom crop)`);
      continue;
    } catch {}
    try {
      const meta = await sharp(inputPath).metadata();
      const maxW = 800;
      const w = Math.min(meta.width ?? maxW, maxW);
      await sharp(inputPath)
        .resize({ width: w })
        .webp({ quality: 75 })
        .toFile(outputPath);

      const [inStat, outStat] = await Promise.all([fs.stat(inputPath), fs.stat(outputPath)]);
      const saved = (((inStat.size - outStat.size) / inStat.size) * 100).toFixed(1);
      console.log(`  ${path.basename(inputPath)} → ${name} — ${(inStat.size/1024).toFixed(0)}KB → ${(outStat.size/1024).toFixed(0)}KB (${saved}% smaller)`);
      total++;
    } catch (err) {
      console.error(`  ERROR ${path.basename(inputPath)}: ${err.message}`);
      errors++;
    }
  }

  console.log(`\nDone. ${total} optimized, ${errors} errors.`);
}

main();
