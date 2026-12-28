# Bot Radio IMVU v2 — MyRadioStream / Icecast (`yt-search` + `yt-dlp`)

Bot ini masuk ke room IMVU milik akun kamu dan mengendalikan **Room Radio** menggunakan command chat bergaya [umutxyp/MusicBot](https://github.com/umutxyp/MusicBot).

Versi 2 ini **sudah menghapus Dropbox** dan sistem ganti-ganti URL. Semua lagu YouTube, URL MP3, maupun daftar `stations.json` langsung di-stream ke **MyRadioStream (Icecast v2)** lewat **1 koneksi kontinu**. Jadi:

- URL radio di room IMVU cukup dipasang **satu kali** (tidak berubah-ubah).
- Saat `!skip`, `!pause`, `!resume`, atau ganti lagu, koneksi listener IMVU **tidak putus** (saat pause/idle bot otomatis mengirim audio silence).
- Tidak perlu akun/token Dropbox dan tidak menumpuk file MP3 di disk.
- Mendukung `!play <judul/link YouTube>`, `!search`, `!pick`, `!queue`, `!skip`, `!previous`, `!pause`, `!resume`, `!stop`, `!nowplaying`, `!remove`, `!clear`, `!shuffle`, `!stations`, `!stream`, dan `!reconnect`.

---

## Panduan Step-by-Step Setup MyRadioStream

### Langkah 1: Buat Akun Gratis MyRadioStream
1. Buka <https://myradiostream.com/> lalu klik **Register FREE**.
2. Isi formulir pendaftaran dan verifikasi email jika diminta.
3. Login ke dashboard/control panel MyRadioStream.

### Langkah 2: Pilih Server **Icecast V2 (Standard Mode)**
1. Di Control Panel MyRadioStream, pilih tipe server **Icecast V2**.
2. Pilih **Standard Mode (Basic Icecast Setup)** — mode ini mendukung **HTTPS/TLS** yang wajib diminta oleh IMVU.
3. Nyalakan/start server radio kamu dari panel jika statusnya masih *Stopped*.
4. Catat detail berikut dari panel:
   - **Host / Server Address** — contoh: `s3.myradiostream.com`
   - **Port** (source port HTTP) — contoh: `8000`
   - **Source Password** — password broadcast/encoder kamu
   - **Mountpoint** — biasanya `/stream` (jangan pakai `/listen` untuk source!)

### Langkah 3: Tentukan URL HTTPS untuk IMVU
Pada MyRadioStream mode **Icecast Standard**, **port HTTPS = `PORT + 1`**.
Contoh:
- Jika `Host` = `s3.myradiostream.com`, `Port` = `8000`, `Mount` = `/stream`
- Maka URL HTTPS publik untuk IMVU adalah:
  ```text
  https://s3.myradiostream.com:8001/stream
  ```
*(Pastikan cek juga link HTTPS yang ditampilkan di panel MyRadioStream kamu jika berbeda, misalnya berakhiran `/listen` atau `/listen.mp3`.)*

---

## Panduan Step-by-Step Setup di Wispbyte (Node.js 22)

### Langkah 4: Pastikan Docker Image Node.js 22
1. Buka <https://wispbyte.com/client> dan pilih server kamu.
2. Buka menu **Startup**.
3. Di bagian **Docker Image**, pilih **Node.js 22** (atau 24 jika tersedia), lalu **Save**.

### Langkah 5: Upload File Bot
Upload semua isi folder bot ini ke server Wispbyte (kecuali `node_modules` dan `.env` jika belum diisi). Lalu pastikan dependencies terpasang (`npm install` biasanya dijalankan otomatis saat start, atau lewat terminal).

### Langkah 6: Isi Environment Variables
Di Wispbyte buka **Startup > Server Configuration** (atau salin `.env.example` menjadi `.env`), lalu isi:

```env
IMVU_USERNAME=username_bot_imvu
IMVU_PASSWORD=password_bot_imvu
IMVU_TWO_FACTOR_CODE=
IMVU_ROOM_ID=123456-1

ICECAST_HOST=s3.myradiostream.com
ICECAST_PORT=8000
ICECAST_PASSWORD=source_password_dari_panel
ICECAST_MOUNT=/stream
ICECAST_USERNAME=source
ICECAST_PROTOCOL=icecast
ICECAST_BITRATE=128
ICECAST_LISTEN_URL=https://s3.myradiostream.com:8001/stream
ICECAST_STATION_NAME=IMVU Music Bot
```

Catatan:
- `ICECAST_BITRATE` maksimal **128** untuk paket gratis MyRadioStream (64 atau 96 juga aman untuk IMVU Classic).
- Jika `ICECAST_LISTEN_URL` dikosongkan, bot otomatis mengisinya dengan `https://<ICECAST_HOST>:<ICECAST_PORT+1><ICECAST_MOUNT>`.

### Langkah 7: Jalankan Bot & Cek Console
Start/restart server. Di log Console, kamu harus melihat pesan kurang lebih seperti:
```text
MyRadioStream HTTPS link for IMVU room radio: https://s3.myradiostream.com:8001/stream
Streaming source connected to icecast://s3.myradiostream.com:8000/stream (128 kbps MP3).
Logged in as <username_bot>.
Radio ready for room "<nama_room>".
```

### Langkah 8: Pasang Link di Room IMVU (Cukup 1 Kali!)
1. Masuk ke room IMVU dengan akun owner/moderator room (atau jadikan akun bot sebagai moderator room).
2. Buka ikon **Media / Radio** di room IMVU.
3. Aktifkan Radio Streaming lalu masukkan **`ICECAST_LISTEN_URL`** (contoh: `https://s3.myradiostream.com:8001/stream`), klik **Load** / **Play**.
   *(Jika bot punya hak moderator/owner di room, bot juga otomatis mencoba menyetel URL tersebut saat start.)*
4. Sekarang coba di chat room:
   - `!stream` — cek status koneksi & URL MyRadioStream
   - `!play <judul lagu>` — cari dan langsung putar dari YouTube
   - `!search <judul lagu>` — tampilkan 5 pilihan lagu, lalu `!pick <nomor>`

---

## Daftar Command

| Command | Alias | Fungsi | Izin |
| --- | --- | --- | --- |
| `!play <judul / link YT / stasiun / url>` | `!p` | Putar atau masukkan lagu ke antrean | Moderator |
| `!search <judul>` | `!find` | Cari 5 lagu di YouTube | Semua |
| `!pick <nomor>` | — | Pilih lagu dari hasil `!search` (berlaku 2 menit) | Moderator |
| `!nowplaying` | `!np`, `!playing` | Lihat lagu yang sedang diputar + progres durasi | Semua |
| `!queue` | — | Lihat lagu aktif & daftar antrean | Semua |
| `!skip` | `!s`, `!next` | Lewati lagu ke antrean berikutnya | Moderator |
| `!previous` | `!prev` | Putar ulang lagu sebelumnya | Moderator |
| `!pause` | — | Pause lagu (koneksi stream tetap hidup) | Moderator |
| `!resume` | — | Lanjutkan lagu yang di-pause | Moderator |
| `!stop` | — | Hentikan lagu & kosongkan antrean (stream tetap standby) | Moderator |
| `!remove <nomor>` | — | Hapus lagu tertentu dari antrean | Moderator |
| `!clear` | — | Kosongkan antrean yang menunggu | Moderator |
| `!shuffle` | `!shufflequeue` | Acak urutan antrean | Moderator |
| `!stations` | — | Lihat daftar stasiun di `stations.json` | Semua |
| `!stream` | `!url`, `!radioinfo` | Lihat URL HTTPS MyRadioStream & status stream | Semua |
| `!reconnect` | — | Paksa sambung ulang source ke MyRadioStream | Moderator |
| `!help` | — | Daftar command bawaan `@imvu/bot` | Semua |

---

## Troubleshooting

- **`Server rejected SOURCE /stream: HTTP/1.0 401 Unauthorized`**  
  `ICECAST_PASSWORD` salah atau `ICECAST_USERNAME` tidak sesuai dengan panel MyRadioStream.
- **`Server rejected SOURCE /stream: HTTP/1.0 403 ... Mountpoint in use`**  
  Masih ada encoder lain (misalnya BUTT/Mixxx atau instance bot lain) yang memakai `/stream`. Matikan encoder lain atau restart server MyRadioStream.
- **Radio di IMVU tidak bunyi / Off Air**  
  - Pastikan `ICECAST_LISTEN_URL` memakai **`https://`** dan port **`PORT + 1`** (contoh `8001`).
  - Cek di `!stream` apakah statusnya `[PLAYING]` atau `[IDLE]`, bukan `[OFFLINE]`.
  - Pastikan format bitrate tidak melebihi batas paket gratis (`128`).
- **YouTube error `Sign in to confirm you're not a bot`**  
  Export cookies browser YouTube ke file `cookies.txt` (ekstensi browser *Get cookies.txt LOCALLY*), upload ke server bot, lalu isi `YTDLP_COOKIES=./cookies.txt`.
- **Update judul lagu (`metadata`) muncul warning HTTP 401/403**  
  Ini **normal** jika password admin MyRadioStream berbeda dari source password. Streaming audio tetap berjalan normal.
- **Error `Failed to start ffmpeg encoder: spawn ffmpeg ENOENT`**  
  Jika kamu memakai `npm` v12+ yang memblokir *install script*, jalankan `node node_modules/ffmpeg-static/install.js` sekali (atau install `ffmpeg` di server dan isi `FFMPEG_PATH=ffmpeg`).
- **Kalau kamu memakai mode SHOUTcast di MyRadioStream**  
  Isi `ICECAST_PROTOCOL=shoutcast`, dan pastikan `ICECAST_PORT` diisi **source port** SHOUTcast (biasanya port + 1 dari port listener). Namun **Icecast V2 Standard Mode** tetap sangat direkomendasikan karena HTTPS/TLS langsung didukung.

---

## Struktur File

```text
.
├── index.js                 # entry point: start streamer, login IMVU, join room
├── stations.json            # daftar stasiun radio (opsional)
├── .env.example             # contoh konfigurasi environment
└── src/
    ├── client.js            # login @imvu/client
    ├── events.js            # event log & welcome message
    ├── radio.js             # RadioController (sinkronisasi antrean + Icecast)
    ├── room.js              # manajemen room radio & shared streamer
    ├── music/
    │   ├── icecast.js       # streamer kontinu Icecast/SHOUTcast + MP3 encoder
    │   ├── youtube.js       # pencarian yt-search & auto-downloader yt-dlp
    │   ├── queue.js         # antrean lagu
    │   ├── choices.js       # penyimpanan hasil !search untuk !pick
    │   ├── search.js        # pencocokan stations.json & URL langsung
    │   └── stream.js        # validasi URL http/https
    └── commands/            # seluruh command chat bot
```
