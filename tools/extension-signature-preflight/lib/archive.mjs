import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { active, check, hash, Refusal, RUNTIME } from './policy.mjs';

const unpack = promisify(gunzip);
const BLOCK = 512;
const MAX_PLAIN = 8 * 1024 * 1024;
const zero = bytes => bytes.every(b => b === 0);

function octal(bytes) {
  const text = bytes.toString('latin1');
  check(/^ *[0-7]{1,11}[\0 ]+$/.test(text), 'archive');
  return Number.parseInt(text, 8);
}

function member(header) {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
  check(sum === octal(header.subarray(148, 156)) &&
    header.toString('latin1', 257, 265) === 'ustar\0' + '00' &&
    (header[156] === 0x30 || header[156] === 0) && zero(header.subarray(157, 257)) &&
    zero(header.subarray(345)), 'archive');
  const bytes = header.subarray(0, 100), stop = bytes.indexOf(0);
  check(stop > 0 && zero(bytes.subarray(stop)), 'archive');
  const name = bytes.toString('latin1', 0, stop);
  check(/^package\/[A-Za-z0-9_@./-]+$/.test(name) && name.split('/').every(part =>
    part && !part.endsWith('.') && part !== '.git' && part !== 'node_modules'), 'archive');
  return { name, size: octal(header.subarray(124, 136)) };
}

function metadata(bytes, offer) {
  check(bytes && bytes.length > 0 && bytes.length <= 32768, 'package');
  let pkg;
  try {
    pkg = JSON.parse(bytes.toString('utf8'));
    // Accept the two documented package.json serializations only. Ambiguous
    // duplicate fields, undecodable text and BOMs cannot round-trip.
    const matches = [undefined, 2].some(indent => {
      const body = JSON.stringify(pkg, null, indent);
      return bytes.equals(Buffer.from(body)) || bytes.equals(Buffer.from(body + '\n'));
    });
    check(matches && pkg && typeof pkg === 'object' && !Array.isArray(pkg), 'package');
  } catch { throw new Refusal('package'); }
  check(pkg.name === offer.extension && pkg.version === offer.version, 'identity');
  check(pkg.engines?.dsh === RUNTIME && pkg.dsh?.manifestVersion === 1, 'compatibility');
  check(['cordis.patch.yml', './cordis.patch.yml'].includes(pkg.dsh?.bundle?.patch) &&
    !Object.hasOwn(pkg.dsh.bundle, 'platforms'), 'package');
}

// Run ONLY after verifying the trusted release signature. This deliberately
// narrow reader is not an extractor. No package path is ever opened, no
// script or patch interpreted, and no member is returned to a loader.
export async function inspect(bytes, offer, signal) {
  active(signal);
  check(bytes.length === offer.bytes && hash(bytes) === offer.sha256, 'checksum');
  let tar;
  try { tar = await unpack(bytes, { maxOutputLength: MAX_PLAIN }); }
  catch { throw new Refusal('archive'); }
  active(signal);
  check(tar.length % BLOCK === 0, 'archive');
  const names = new Set();
  let pkg, patch = false, pos = 0;
  while (pos + BLOCK <= tar.length) {
    const header = tar.subarray(pos, pos + BLOCK);
    if (zero(header)) break;
    const { name, size } = member(header);
    check(names.size < 256 && !names.has(name.toLowerCase()), 'archive');
    names.add(name.toLowerCase());
    const start = pos + BLOCK, end = start + size;
    pos = start + Math.ceil(size / BLOCK) * BLOCK;
    check(pos <= tar.length && zero(tar.subarray(end, pos)), 'archive');
    if (name === 'package/package.json') pkg = tar.subarray(start, end);
    if (name === 'package/cordis.patch.yml') patch = size > 0 && size <= 131072;
  }
  check(pos + 2 * BLOCK <= tar.length && zero(tar.subarray(pos)), 'archive');
  check(patch, 'package');
  metadata(pkg, offer);
}
