// The recorder writes a single non-fragmented H.264 track with no audio.
// Cross-check its MP4 tables against the capture receipt without executing a
// decoder on the host or loading the whole movie. ffprobe runs in the VM.
import { readSync } from 'node:fs';

export function matchesDesktopMovie(fd, { bytes, width, height, frames, duration_seconds: duration }) {
  // Read only fixed fields and bounded chunks of the sample table. A bad
  // length must never skip outside its enclosing box or stall the scan.
  function read(start, length, end) {
    if (start + length > end) throw new Error('Short field');
    const buffer = Buffer.allocUnsafe(length);
    if (readSync(fd, buffer, 0, length, start) !== length) throw new Error('Short read');
    return buffer;
  }
  function boxes({ start, end }) {
    const entries = new Map();
    for (let count = 0; start < end; count++) {
      if (count >= 256) throw new Error('Unexpected MP4 layout');
      const header = read(start, 8, end);
      const type = header.toString('latin1', 4);
      const size = header.readUInt32BE();
      const offset = size === 1 ? 16 : 8;
      const length = size === 1 ? Number(read(start + 8, 8, end).readBigUInt64BE()) : size;
      if (length < offset || length > end - start) throw new Error('Invalid box length');
      // A duplicate cannot satisfy an expected unique track or field.
      entries.set(type, entries.has(type) ? null : { start: start + offset, end: start + length });
      start += length;
    }
    return entries;
  }
  const field = ({ start, end }, length) => read(start, length, end);
  try {
    const file = boxes({ start: 0, end: bytes });
    if (!file.get('ftyp') || !file.get('mdat')) return false;
    const track = boxes(boxes(file.get('moov')).get('trak'));
    const media = boxes(track.get('mdia'));
    const timing = field(media.get('mdhd'), 24);
    const scale = timing.readUInt32BE(timing[0] === 1 ? 20 : 12);
    const ticks = timing[0] === 1 ? Number(field(media.get('mdhd'), 32).readBigUInt64BE(24)) : timing.readUInt32BE(16);
    if (timing[0] > 1 || !scale || !ticks || Math.abs(ticks / scale - duration) > 0.002) return false;
    const samples = boxes(boxes(media.get('minf')).get('stbl'));
    const format = field(samples.get('stsd'), 44);
    if (format.readUInt32BE(4) !== 1 || format.toString('latin1', 12, 16) !== 'avc1' ||
        format.readUInt16BE(40) !== width || format.readUInt16BE(42) !== height) return false;
    const sizes = samples.get('stsz');
    const table = field(sizes, 12);
    if (table.readUInt32BE(8) !== frames) return false;
    const fixed = table.readUInt32BE(4);
    if (sizes.end - sizes.start !== 12 + (fixed ? 0 : frames * 4)) return false;
    let total = fixed * frames;
    for (let at = sizes.start + 12; at < sizes.end; at += 65536) {
      const chunk = read(at, Math.min(65536, sizes.end - at), sizes.end);
      for (let i = 0; i < chunk.length; i += 4) {
        const size = chunk.readUInt32BE(i);
        if (!size) return false;
        total += size;
      }
    }
    const data = file.get('mdat');
    return total === data.end - data.start;
  } catch { return false; }
}
