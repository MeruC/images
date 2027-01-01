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

const pixels = input => sharp(input).ensureAlpha().toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();

// Shrinks an oversized PNG without changing any decoded pixel: recompresses it as PNG, and if that
// is still too big, converts it to lossless WebP. Returns the path of the file to use, or null.
async function shrinkOversized(file) {
  const label = path.basename(file);
  const original = await fs.readFile(file);
  if (original.length <= MAX_BYTES) return file;

  if (path.extname(file).toLowerCase() !== '.png') {
    console.error(`  TOO BIG ${label}: ${mib(original.length)} (only PNG can be shrunk losslessly)`);
    return null;
  }

  console.log(`  ${label} is ${mib(original.length)}, recompressing losslessly...`);
  const before = await pixels(original);
  const unchanged = async buffer => before.equals(await pixels(buffer));

  const png = await losslessCompressPng(original);
  if (png.length <= MAX_BYTES && await unchanged(png)) {
    await fs.writeFile(file, png);
    console.log(`  ${label}: ${mib(original.length)} → ${mib(png.length)}, pixels identical`);
    return file;
  }

  // exact keeps the colour of fully transparent pixels, which WebP otherwise discards.
  const webp = await sharp(original).keepMetadata().webp({ lossless: true, exact: true, effort: 6 }).toBuffer();
  if (webp.length > MAX_BYTES || !(await unchanged(webp))) {
    console.error(`  TOO BIG ${label}: no lossless version under ${mib(MAX_BYTES)} with identical pixels, file left untouched`);
    return null;
  }

  const target = file.slice(0, -path.extname(file).length) + '.webp';
  await fs.writeFile(target, webp, { flag: 'wx' }); // fails rather than overwrite an existing file
  await fs.unlink(file);
  console.log(`  ${label}: ${mib(original.length)} → ${mib(webp.length)} as lossless WebP, pixels identical`);
  console.log(`  >> RENAMED to ${path.basename(target)}: update file_name in uttu/src/data/official-art.ts`);
  return target;
}

async function main() {
  await fs.mkdir(OUTPUT, { recursive: true });

  const entries = await fs.readdir(SOURCE, { withFileTypes: true });
  const files = entries
    .filter(e => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
    .map(e => path.join(SOURCE, e.name));

  let total = 0, errors = 0;
  for (const sourcePath of files) {
    // An oversized file that can't be shrunk still gets a thumbnail.
    let inputPath = sourcePath;
    try {
      const shrunk = await shrinkOversized(sourcePath);
      if (shrunk) inputPath = shrunk;
      else errors++;
    } catch (err) {
      console.error(`  ERROR ${path.basename(sourcePath)}: ${err.message}`);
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
