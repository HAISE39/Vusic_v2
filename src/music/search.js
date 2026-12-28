import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStreamUrl } from './stream.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Baca daftar stasiun dari stations.json (atau STATIONS_FILE). */
export function loadStations(file = process.env.STATIONS_FILE || path.join(ROOT, 'stations.json')) {
  try {
    if (!existsSync(file)) return [];
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(data)) return [];
    return data
      .filter((station) => station && typeof station.url === 'string' && isStreamUrl(station.url))
      .map((station) => ({
        title: String(station.title || station.name || station.url),
        url: station.url.trim(),
      }));
  } catch (error) {
    console.error('Could not read stations file:', error.message);
    return [];
  }
}

/**
 * Ubah input !play menjadi track { title, url }.
 * Input bisa berupa URL stream MP3 langsung, atau nama stasiun di stations.json.
 */
export function resolveTrack(input, stations = loadStations()) {
  const text = (input || '').trim();
  if (!text) return null;

  if (isStreamUrl(text)) {
    return { title: text, url: text };
  }

  // Nama stasiun hanya cocok jika seluruh teks ada di judulnya, supaya judul lagu
  // seperti "radio ga ga" tidak dianggap stasiun.
  const query = text.toLowerCase();
  return (
    stations.find((s) => s.title.toLowerCase() === query) ??
    stations.find((s) => ` ${s.title.toLowerCase()} `.includes(` ${query} `)) ??
    null
  );
}
