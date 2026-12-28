/**
 * Icecast v2 / SHOUTcast continuous source streamer (Node.js 22+, tanpa dependency tambahan).
 *
 * Arsitektur:
 *   [yt-dlp / URL] -> [decoder ffmpeg -> PCM s16le 44.1kHz stereo]
 *        -> [PcmQueue + real-time pacer 50ms] (silence saat pause/idle)
 *        -> [1 encoder ffmpeg persisten -> MP3]
 *        -> [1 socket TCP/TLS persisten ke MyRadioStream/Icecast]
 *
 * Keuntungan:
 *   - URL radio di room IMVU cukup dipasang SATU KALI (tidak ganti-ganti URL).
 *   - Saat !skip / !pause / !resume / lagu berganti, koneksi Icecast TIDAK putus.
 *   - Tidak butuh Dropbox dan tidak menulis file MP3 sementara ke disk.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import ffmpegPath from 'ffmpeg-static';

function resolveFfmpegPath() {
  const custom = (process.env.FFMPEG_PATH || '').trim();
  if (custom) return custom;
  if (ffmpegPath && existsSync(ffmpegPath)) return ffmpegPath;
  return 'ffmpeg';
}

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2; // s16le
const BYTES_PER_SECOND = SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE; // 176400
const TICK_MS = 50;
const CHUNK_BYTES = (BYTES_PER_SECOND * TICK_MS) / 1000; // 8820 byte (bulat)
const MAX_BUFFER_BYTES = BYTES_PER_SECOND * 8; // ~1.4 MB (hemat RAM di Wispbyte)
const RESUME_BUFFER_BYTES = BYTES_PER_SECOND * 4;
const SILENCE_CHUNK = Buffer.alloc(CHUNK_BYTES);

const RECONNECT_DELAYS_MS = [2000, 5000, 10000, 15000];

/** Normalisasi mountpoint agar selalu diawali "/". */
function normalizeMount(raw) {
  const value = (raw || '/stream').trim();
  return value.startsWith('/') ? value : `/${value}`;
}

/** Baca konfigurasi Icecast/MyRadioStream dari environment variable. */
export function getIcecastConfig() {
  const host = (process.env.ICECAST_HOST || '').trim();
  const port = Number.parseInt((process.env.ICECAST_PORT || '').trim(), 10);
  const password = process.env.ICECAST_PASSWORD || '';
  const username = (process.env.ICECAST_USERNAME || 'source').trim() || 'source';
  const mount = normalizeMount(process.env.ICECAST_MOUNT || '/stream');
  const protocol = (process.env.ICECAST_PROTOCOL || 'icecast').trim().toLowerCase() === 'shoutcast'
    ? 'shoutcast'
    : 'icecast';
  const useTls = String(process.env.ICECAST_TLS || 'false').trim().toLowerCase() === 'true';
  const rawBitrate = Number.parseInt((process.env.ICECAST_BITRATE || '128').trim(), 10);
  const bitrate = Number.isFinite(rawBitrate) && rawBitrate >= 32 && rawBitrate <= 320 ? rawBitrate : 128;
  const stationName = (process.env.ICECAST_STATION_NAME || 'IMVU Music Bot').trim();
  const genre = (process.env.ICECAST_GENRE || 'Various').trim();
  const method = (process.env.ICECAST_METHOD || 'source').trim().toLowerCase() === 'put' ? 'put' : 'source';
  const adminUser = (process.env.ICECAST_ADMIN_USER || 'admin').trim() || 'admin';
  const adminPassword = process.env.ICECAST_ADMIN_PASSWORD || password;

  const explicitListenUrl = (process.env.ICECAST_LISTEN_URL || '').trim();
  const listenUrl = explicitListenUrl || (host && Number.isInteger(port) && port > 0
    ? `https://${host}:${port + 1}${mount}`
    : '');

  return {
    host,
    port,
    password,
    username,
    mount,
    protocol,
    useTls,
    bitrate,
    stationName,
    genre,
    method,
    adminUser,
    adminPassword,
    listenUrl,
  };
}

/** True jika konfigurasi minimum MyRadioStream/Icecast sudah terisi. */
export function isIcecastConfigured() {
  const cfg = getIcecastConfig();
  return Boolean(cfg.host && Number.isInteger(cfg.port) && cfg.port > 0 && cfg.password);
}

/** Ambil URL publik HTTPS untuk dipasang di pengaturan radio room IMVU. */
export function getListenUrl() {
  return getIcecastConfig().listenUrl;
}

/** Antrean buffer PCM O(1) tanpa copy buffer besar. */
class PcmQueue {
  #chunks = [];
  #headOffset = 0;
  #length = 0;

  get length() {
    return this.#length;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.#length += chunk.length;
  }

  clear() {
    this.#chunks = [];
    this.#headOffset = 0;
    this.#length = 0;
  }

  /** Ambil tepat `size` byte; sisanya diisi silence (0x00) jika kurang. */
  readExact(size) {
    if (this.#length === 0) return SILENCE_CHUNK;
    if (this.#chunks.length === 1 && this.#headOffset === 0 && this.#chunks[0].length === size) {
      const exact = this.#chunks.pop();
      this.#length = 0;
      return exact;
    }

    const out = Buffer.alloc(size);
    let written = 0;
    while (written < size && this.#chunks.length > 0) {
      const head = this.#chunks[0];
      const avail = head.length - this.#headOffset;
      const take = Math.min(avail, size - written);
      head.copy(out, written, this.#headOffset, this.#headOffset + take);
      written += take;
      this.#headOffset += take;
      this.#length -= take;
      if (this.#headOffset >= head.length) {
        this.#chunks.shift();
        this.#headOffset = 0;
      }
    }
    return out;
  }
}

function killQuietly(proc) {
  if (!proc || proc.killed) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    // abaikan jika proses sudah berhenti
  }
  const timer = setTimeout(() => {
    try {
      if (!proc.killed && proc.exitCode === null) proc.kill('SIGKILL');
    } catch {
      // abaikan
    }
  }, 1500);
  timer.unref?.();
}

export class IcecastStreamer {
  constructor(config = getIcecastConfig()) {
    this.config = config;
    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.preferredMethod = config.method;

    this.encoder = null;
    this.pcmQueue = new PcmQueue();
    this.pacerTimer = null;
    this.nextTickNs = 0n;

    this.decoder = null;
    this.ytdlp = null;
    this.decoderEnded = false;
    this.decoderPaused = false;
    this.decodedBytes = 0;
    this.elapsedBytes = 0;
    this.trackToken = 0;
    this.state = 'idle'; // 'idle' | 'playing' | 'paused'
    this.currentMeta = null;

    this.onTrackEnd = null;
    this.onTrackError = null;
    this.metadataWarned = false;
  }

  get status() {
    if (this.connected) {
      if (this.state === 'playing') return 'playing';
      if (this.state === 'paused') return 'paused';
      return 'idle';
    }
    return this.connecting ? 'connecting' : 'offline';
  }

  get elapsedSeconds() {
    return Math.floor(this.elapsedBytes / BYTES_PER_SECOND);
  }

  get listenUrl() {
    return this.config.listenUrl;
  }

  /** Jalankan encoder persisten, pacer, dan koneksi ke server Icecast/SHOUTcast. */
  async start() {
    this.stopped = false;
    this.#startEncoder();
    this.#startPacer();
    await this.connect();
  }

  /** Hubungkan (atau hubungkan ulang) socket ke server Icecast/SHOUTcast. */
  connect() {
    if (this.stopped) return Promise.resolve(false);
    if (this.connected) return Promise.resolve(true);
    if (this.connecting && this._connectPromise) return this._connectPromise;

    this.#clearReconnect();
    this.connecting = true;
    this._connectPromise = this.#openSocket(this.preferredMethod)
      .then((ok) => {
        this.connecting = false;
        this._connectPromise = null;
        return ok;
      })
      .catch((error) => {
        this.connecting = false;
        this._connectPromise = null;
        console.warn(`Icecast connect failed: ${error.message}`);
        this.#scheduleReconnect();
        return false;
      });
    return this._connectPromise;
  }

  async reconnect() {
    this.#closeSocket();
    this.reconnectAttempt = 0;
    return this.connect();
  }

  #openSocket(method, retriedPut = false) {
    const cfg = this.config;
    return new Promise((resolve, reject) => {
      let settled = false;
      let handshakeDone = false;
      let responseBuf = '';

      const settleResolve = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const settleReject = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const socket = cfg.useTls
        ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
        : net.createConnection({ host: cfg.host, port: cfg.port });

      socket.setTimeout(15_000, () => {
        if (!handshakeDone) {
          socket.destroy(new Error('Icecast handshake timed out'));
        }
      });
      socket.setKeepAlive?.(true, 15_000);

      const onConnect = () => {
        if (cfg.protocol === 'shoutcast') {
          socket.write(`${cfg.password}\r\n`);
          return;
        }
        const auth = Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64');
        const verb = method === 'put' ? `PUT ${cfg.mount} HTTP/1.0` : `SOURCE ${cfg.mount} ICE/1.0`;
        const headers = [
          verb,
          `Host: ${cfg.host}:${cfg.port}`,
          `Authorization: Basic ${auth}`,
          'Content-Type: audio/mpeg',
          `Ice-Name: ${cfg.stationName}`,
          `Ice-Genre: ${cfg.genre}`,
          'Ice-Public: 0',
          `Ice-Audio-Info: ice-samplerate=${SAMPLE_RATE};ice-bitrate=${cfg.bitrate};ice-channels=${CHANNELS}`,
          `ice-bitrate: ${cfg.bitrate}`,
          'User-Agent: imvu-music-bot/2.0',
          '',
          '',
        ].join('\r\n');
        socket.write(headers);
      };

      socket.once(cfg.useTls ? 'secureConnect' : 'connect', onConnect);

      const onData = (chunk) => {
        if (handshakeDone) return;
        responseBuf += chunk.toString('utf8');

        if (cfg.protocol === 'shoutcast') {
          if (responseBuf.includes('\n') || responseBuf.includes('OK')) {
            if (/^OK2/i.test(responseBuf.trim())) {
              const icyHeaders = [
                'content-type:audio/mpeg',
                `icy-name:${cfg.stationName}`,
                `icy-genre:${cfg.genre}`,
                'icy-pub:0',
                `icy-br:${cfg.bitrate}`,
                '',
                '',
              ].join('\r\n');
              socket.write(icyHeaders);
              finalize();
            } else {
              socket.destroy();
              settleReject(new Error(`SHOUTcast rejected source: ${responseBuf.trim() || 'bad password/port'}`));
            }
          }
          return;
        }

        const headerEnd = responseBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1 && !responseBuf.startsWith('ICY 200')) return;
        const firstLine = responseBuf.split(/\r?\n/, 1)[0].trim();

        if (/\b200\b/.test(firstLine)) {
          finalize();
        } else if (!retriedPut && method === 'source' && /\b(400|405)\b/.test(firstLine)) {
          socket.removeAllListeners('data');
          socket.removeAllListeners('close');
          socket.removeAllListeners('error');
          socket.on('error', () => {});
          socket.destroy();
          this.preferredMethod = 'put';
          this.#openSocket('put', true).then(settleResolve, settleReject);
        } else {
          socket.destroy();
          settleReject(new Error(`Server rejected ${method.toUpperCase()} ${cfg.mount}: ${firstLine}`));
        }
      };

      const finalize = () => {
        handshakeDone = true;
        socket.setTimeout(0);
        socket.removeListener('data', onData);
        this.socket = socket;
        this.connected = true;
        this.reconnectAttempt = 0;
        console.log(
          `Streaming source connected to ${cfg.protocol}://${cfg.host}:${cfg.port}${cfg.protocol === 'icecast' ? cfg.mount : ''} (${cfg.bitrate} kbps MP3).`
        );
        if (this.currentMeta?.title) {
          void this.updateMetadata(this.currentMeta.title);
        }
        settleResolve(true);
      };

      socket.on('data', onData);

      socket.on('error', (error) => {
        if (!handshakeDone) {
          settleReject(error);
        } else {
          console.warn(`Icecast socket error: ${error.message}`);
        }
      });

      socket.on('close', () => {
        if (this.socket === socket) {
          this.socket = null;
          this.connected = false;
          if (!this.stopped) {
            console.warn('Icecast source disconnected. Reconnecting...');
            this.#scheduleReconnect();
          }
        } else if (!handshakeDone) {
          settleReject(new Error('Connection closed before handshake completed'));
        }
      });
    });
  }

  #closeSocket() {
    const sock = this.socket;
    this.socket = null;
    this.connected = false;
    if (sock) {
      try {
        sock.destroy();
      } catch {
        // abaikan
      }
    }
  }

  #clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  #scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    const idx = Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1);
    const delay = RECONNECT_DELAYS_MS[idx];
    this.reconnectAttempt++;
    console.log(`Reconnecting to Icecast in ${Math.round(delay / 1000)}s...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  #startEncoder() {
    if (this.encoder && !this.encoder.killed) return;
    const proc = spawn(resolveFfmpegPath(), [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 's16le',
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-i', 'pipe:0',
      '-codec:a', 'libmp3lame',
      '-b:a', `${this.config.bitrate}k`,
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-write_xing', '0',
      '-id3v2_version', '0',
      '-f', 'mp3',
      'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });

    this.encoder = proc;

    proc.stdin.on('error', () => {
      // abaikan EPIPE saat shutdown/restart
    });

    proc.stdout.on('data', (mp3Chunk) => {
      if (this.socket && this.connected && !this.socket.destroyed) {
        try {
          this.socket.write(mp3Chunk);
        } catch {
          // error ditangani listener socket
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.warn(`[ffmpeg-encoder] ${msg}`);
    });

    proc.on('close', (code) => {
      if (this.encoder === proc) {
        this.encoder = null;
        if (!this.stopped) {
          console.warn(`MP3 encoder exited (code ${code}), restarting...`);
          setTimeout(() => {
            if (!this.stopped) this.#startEncoder();
          }, 500).unref?.();
        }
      }
    });

    proc.on('error', (error) => {
      console.error(`Failed to start ffmpeg encoder: ${error.message}`);
    });
  }

  #startPacer() {
    if (this.pacerTimer) return;
    const intervalNs = BigInt(TICK_MS) * 1_000_000n;
    this.nextTickNs = process.hrtime.bigint() + intervalNs;

    const tick = () => {
      if (this.stopped) {
        this.pacerTimer = null;
        return;
      }

      this.#pushTick();

      const now = process.hrtime.bigint();
      this.nextTickNs += intervalNs;
      // Jika CPU sempat lag > 500 ms, reset jadwal supaya audio tidak mengejar terlalu cepat.
      if (now - this.nextTickNs > 500_000_000n) {
        this.nextTickNs = now + intervalNs;
      }
      const waitMs = Math.max(0, Number(this.nextTickNs - now) / 1_000_000);
      this.pacerTimer = setTimeout(tick, waitMs);
      this.pacerTimer.unref?.();
    };

    this.pacerTimer = setTimeout(tick, TICK_MS);
    this.pacerTimer.unref?.();
  }

  #pushTick() {
    let chunk = SILENCE_CHUNK;

    if (this.state === 'playing') {
      if (this.pcmQueue.length > 0) {
        chunk = this.pcmQueue.readExact(CHUNK_BYTES);
        this.elapsedBytes += CHUNK_BYTES;

        if (this.decoderPaused && this.decoder && this.pcmQueue.length <= RESUME_BUFFER_BYTES) {
          this.decoderPaused = false;
          this.decoder.stdout?.resume();
        }
      } else if (this.decoderEnded) {
        const finishedMeta = this.currentMeta;
        const hadAudio = this.decodedBytes > 0;
        this.#resetDecoderState();
        this.state = 'idle';
        this.currentMeta = null;
        if (hadAudio) {
          this.onTrackEnd?.(finishedMeta);
        }
      }
    }

    if (this.encoder && !this.encoder.killed && this.encoder.stdin.writable) {
      try {
        this.encoder.stdin.write(chunk);
      } catch {
        // abaikan
      }
    }
  }

  #resetDecoderState() {
    const oldYtdlp = this.ytdlp;
    const oldDecoder = this.decoder;
    this.ytdlp = null;
    this.decoder = null;
    this.decoderEnded = false;
    this.decoderPaused = false;
    this.decodedBytes = 0;
    this.elapsedBytes = 0;
    this.pcmQueue.clear();
    killQuietly(oldYtdlp);
    killQuietly(oldDecoder);
  }

  /** Putar stream YouTube melalui yt-dlp -> ffmpeg -> Icecast (tanpa file sementara). */
  playYouTube({ ytdlpPath, url, title, cookies }) {
    const token = ++this.trackToken;
    this.#resetDecoderState();
    this.state = 'playing';
    this.currentMeta = { title, url, type: 'youtube' };
    this.decoderEnded = false;

    const ytdlpArgs = [
      '--no-playlist',
      '--no-warnings',
      '--js-runtimes', `node:${process.execPath}`,
      '-f', 'bestaudio/best',
      '--retries', '3',
      '--fragment-retries', '3',
    ];
    if (cookies) ytdlpArgs.push('--cookies', cookies);
    ytdlpArgs.push('-o', '-', url);

    const ytdlp = spawn(ytdlpPath, ytdlpArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    const decoder = spawn(resolveFfmpegPath(), [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vn',
      '-f', 's16le',
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });

    this.ytdlp = ytdlp;
    this.decoder = decoder;

    let ytdlpErr = '';
    let ffmpegErr = '';
    ytdlp.stderr.on('data', (chunk) => {
      ytdlpErr = (ytdlpErr + chunk.toString()).slice(-800);
    });
    decoder.stderr.on('data', (chunk) => {
      ffmpegErr = (ffmpegErr + chunk.toString()).slice(-800);
    });

    ytdlp.stdout.on('error', () => {});
    decoder.stdin.on('error', () => {});
    ytdlp.stdout.pipe(decoder.stdin);

    this.#attachDecoder(decoder, token, () => {
      const detail = (ytdlpErr || ffmpegErr || 'no audio decoded').trim();
      return new Error(detail);
    });

    ytdlp.on('error', (error) => {
      if (token !== this.trackToken) return;
      this.decoderEnded = true;
      if (this.decodedBytes === 0) {
        this.#resetDecoderState();
        this.state = 'idle';
        this.currentMeta = null;
        this.onTrackError?.(new Error(`yt-dlp error: ${error.message}`), { title, url });
      }
    });

    ytdlp.on('close', (code) => {
      if (token !== this.trackToken) return;
      if (code !== 0 && !decoder.stdin.destroyed) {
        decoder.stdin.end();
      }
    });

    void this.updateMetadata(title);
  }

  /** Putar URL stream audio langsung (MP3/radio/stations.json) melalui Icecast. */
  playUrl({ url, title }) {
    const token = ++this.trackToken;
    this.#resetDecoderState();
    this.state = 'playing';
    this.currentMeta = { title, url, type: 'stream' };
    this.decoderEnded = false;

    const decoder = spawn(resolveFfmpegPath(), [
      '-hide_banner',
      '-loglevel', 'error',
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '5',
      '-i', url,
      '-vn',
      '-f', 's16le',
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    this.decoder = decoder;

    let ffmpegErr = '';
    decoder.stderr.on('data', (chunk) => {
      ffmpegErr = (ffmpegErr + chunk.toString()).slice(-800);
    });

    this.#attachDecoder(decoder, token, () => new Error((ffmpegErr || 'stream could not be decoded').trim()));
    void this.updateMetadata(title);
  }

  #attachDecoder(decoder, token, getError) {
    decoder.stdout.on('data', (chunk) => {
      if (token !== this.trackToken) return;
      this.decodedBytes += chunk.length;
      this.pcmQueue.push(chunk);
      if (this.pcmQueue.length >= MAX_BUFFER_BYTES && !this.decoderPaused) {
        this.decoderPaused = true;
        decoder.stdout.pause();
      }
    });

    decoder.on('error', (error) => {
      if (token !== this.trackToken) return;
      const meta = this.currentMeta;
      this.#resetDecoderState();
      this.state = 'idle';
      this.currentMeta = null;
      this.onTrackError?.(new Error(`ffmpeg error: ${error.message}`), meta);
    });

    decoder.on('close', () => {
      if (token !== this.trackToken) return;
      if (this.decodedBytes === 0) {
        const meta = this.currentMeta;
        this.#resetDecoderState();
        this.state = 'idle';
        this.currentMeta = null;
        this.onTrackError?.(getError(), meta);
        return;
      }
      this.decoderEnded = true;
    });
  }

  /** Pause: tahan decoder & kirim silence agar koneksi Icecast tidak putus. */
  pause() {
    if (this.state !== 'playing') return false;
    this.state = 'paused';
    this.decoder?.stdout?.pause();
    return true;
  }

  /** Resume: lanjutkan dari posisi tepat saat di-pause. */
  resume() {
    if (this.state !== 'paused') return false;
    this.state = 'playing';
    if (!this.decoderPaused) {
      this.decoder?.stdout?.resume();
    }
    return true;
  }

  /** Hentikan track aktif tetapi pertahankan koneksi Icecast tetap hidup (idle silence). */
  stopTrack() {
    this.trackToken++;
    this.#resetDecoderState();
    this.state = 'idle';
    this.currentMeta = null;
  }

  /** Matikan streamer sepenuhnya saat bot dimatikan. */
  destroy() {
    this.stopped = true;
    this.trackToken++;
    this.#clearReconnect();
    if (this.pacerTimer) {
      clearTimeout(this.pacerTimer);
      this.pacerTimer = null;
    }
    this.#resetDecoderState();
    this.#closeSocket();
    killQuietly(this.encoder);
    this.encoder = null;
  }

  /** Kirim judul lagu ke Icecast (non-fatal jika server menolak endpoint admin). */
  updateMetadata(songTitle) {
    const cfg = this.config;
    if (!songTitle || cfg.protocol !== 'icecast') return Promise.resolve();
    const cleanTitle = String(songTitle).replaceAll(/[\r\n]+/g, ' ').slice(0, 120);
    const transport = cfg.useTls ? https : http;
    const auth = Buffer.from(`${cfg.adminUser}:${cfg.adminPassword}`).toString('base64');
    const query = new URLSearchParams({
      mount: cfg.mount,
      mode: 'updinfo',
      song: cleanTitle,
    }).toString();

    return new Promise((resolve) => {
      const req = transport.request(
        {
          hostname: cfg.host,
          port: cfg.port,
          path: `/admin/metadata?${query}`,
          method: 'GET',
          headers: {
            Authorization: `Basic ${auth}`,
            'User-Agent': 'imvu-music-bot/2.0',
          },
          timeout: 5000,
        },
        (res) => {
          res.resume();
          if (res.statusCode >= 400 && !this.metadataWarned) {
            this.metadataWarned = true;
            console.warn(
              `Icecast metadata update returned HTTP ${res.statusCode} (audio streaming still works normally).`
            );
          }
          resolve();
        }
      );
      req.on('error', () => resolve());
      req.on('timeout', () => {
        req.destroy();
        resolve();
      });
      req.end();
    });
  }
}
