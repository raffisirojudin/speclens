# SpecLens — Device Spec Agent & Web Dashboard

Agent ringan (Linux/macOS/Windows) + agent mobile berbasis browser (PWA) untuk HP/tablet + dashboard web untuk memindai dan membagikan spesifikasi perangkat secara lengkap dan transparan. Dibangun sesuai PRD `prd_device_spec_agent_web_dashboard.md`.

- **Zero dependency**: hanya butuh Node.js (>= 22.13, disarankan 24). Server memakai `node:http` + `node:sqlite` bawaan, frontend memakai HTML/CSS/JS murni tanpa build step. Encoder QR ditulis sendiri di `src/qr.js`.
- **Untuk komputer**: one-liner `curl -fsSL http://HOST:3000/install.sh | bash` (Linux/macOS) dan `irm http://HOST:3000/install.ps1 | iex` (Windows).
- **Untuk HP/tablet tanpa terminal**: pindai QR di modal **Add New Device** → tab **HP / Tablet**, atau buka `/mobile` di browser HP lalu pasang sebagai PWA (Add to Home Screen). Tanpa Termux, tanpa APK.
- **Transparan**: agent terminal mencetak ringkasan sebelum mengirim dan mendukung `--dry-run`; agent mobile menampilkan pratinjau data + tombol **Lihat JSON** sebelum mengirim. Tidak ada password, isi file, serial number, environment variable, atau riwayat perintah yang dibaca.
- **Aman**: validasi skema + batas payload 100 KB, rate limiting, sanitasi teks, CSP ketat, dan rendering aman-XSS (data perangkat tidak pernah dimasukkan lewat `innerHTML`).

## Mulai Cepat

```bash
cd project
npm start              # default: http://localhost:3000 (bind 0.0.0.0)
```

Buka `http://localhost:3000` di browser, klik **Add New Device**, salin perintah, lalu jalankan di terminal perangkat target:

```bash
# Linux / macOS — pindai dan kirim
curl -fsSL http://localhost:3000/install.sh | bash

# Linux / macOS — pratinjau saja (JSON dicetak ke stdout, tidak dikirim)
curl -fsSL http://localhost:3000/install.sh | bash -s -- --dry-run

# Windows PowerShell — pindai dan kirim
irm http://localhost:3000/install.ps1 | iex

# Windows PowerShell — pratinjau saja
$env:SPECLENS_DRY_RUN='1'; irm http://localhost:3000/install.ps1 | iex
```

> Untuk perangkat lain di jaringan yang sama, ganti `localhost` dengan IP LAN mesin yang menjalankan server (ditampilkan saat server start, mis. `http://192.168.1.9:3000`). Modal **Add New Device** selalu menampilkan perintah dengan alamat yang sesuai dengan cara Anda membuka dashboard.

### HP / tablet (tanpa terminal)

Di dashboard klik **Add New Device** → tab **HP / Tablet**, lalu pindai QR dengan kamera HP atau salin tautannya. Halaman agent mobile ada di `/mobile` (alias `/m`).

- **QR otomatis memakai alamat LAN**: bila dashboard dibuka lewat `localhost`/`127.0.0.1`, tautan mobile diganti ke IP LAN server (port tetap) agar bisa dijangkau HP. Bila dashboard dibuka lewat IP LAN atau `SPECLENS_PUBLIC_URL`, alamat itu yang dipakai.
- **Pasang seperti aplikasi**: di Chrome Android pilih **Instal aplikasi / Tambahkan ke layar utama**; di iPhone/iPad Safari pilih **Bagikan → Tambahkan ke Layar Utama**. Setelah terpasang, SpecLens terbuka sebagai jendela aplikasi sendiri.
- **Butuh HTTPS untuk PWA penuh dan data lebih lengkap**: service worker, mode offline, prompt instalasi, serta API browser untuk model perangkat/versi Android (UA-CH), perkiraan RAM, dan penyimpanan situs hanya aktif di HTTPS (atau `localhost`). Jika dashboard diakses lewat HTTP LAN biasa, halaman `/mobile` tetap bisa memindai dan mengirim laporan; browser hanya menyediakan shortcut "Tambahkan ke layar utama". Chrome di HTTP juga menyamarkan versi Android menjadi `Android 10; K` — SpecLens menampilkan OS `Android` dan nama default `HP Android`, bukan `Linux PC`.
- **Yang tidak bisa dibaca browser**: RAM total, model CPU, dan daftar disk fisik sengaja ditandai “— / Tidak dapat diakses browser”, bukan dikira-kira. IPv4 HP diisi server dari alamat koneksi. Lihat bagian [Agent Mobile](#agent-mobile-browserpwa).

Data tersimpan di `data/speclens.db` (SQLite, dibuat otomatis). Dashboard melakukan auto-refresh sehingga perangkat baru muncul tanpa perlu reload manual.

## Yang Dikumpulkan Agent

| Kategori | Field | Catatan |
| :--- | :--- | :--- |
| Identitas | `device_id` | SHA-256 dari machine-id / MachineGuid / UUID platform (stabil per mesin, tidak sensitif) |
| | `hostname` | Nama host |
| Sistem Operasi | `os`, `kernel`, `arch`, `uptime_seconds` | Nama distro/versi, kernel, arsitektur, uptime |
| CPU | `cpu.model`, `cpu.cores`, `cpu.threads`, `cpu.physical_cores` | Model, jumlah thread logis & core fisik |
| Memori | `memory_mib` | Total RAM dalam MiB |
| GPU | `gpu` | Satu atau lebih model GPU (dipisah `; `) |
| Penyimpanan | `disks[]` | `name`, `size`, `model`, `type` (`nvme`/`ssd`/`hdd`/`emmc`/`disk`), `rotational`, `removable` |
| Jaringan | `ipv4`, `ipv6` (opsional) | IP lokal utama |
| Motherboard | `board.vendor`, `board.model`, `board.bios_version` | Dari DMI/SMBIOS |
| Metadata | `timestamp`, `agent`, `scan_duration_ms`, `virtualization` | Waktu pindai, versi agent, deteksi VM/container |

Tidak dikumpulkan: password, isi file, serial number, environment variable, riwayat perintah, MAC address, daftar proses, atau data pengguna lain.

### Agent Mobile (browser/PWA)

Field tambahan (opsional) `client` diisi agent browser dan divalidasi ketat batas panjang/rentangnya:

| Field `client` | Isi |
| :--- | :--- |
| `type`, `browser`, `model`, `platform` | `"web"`, versi browser, model perangkat dari UA-CH/UA (kosong bila UA dikurangi browser), platform |
| `language`, `timezone`, `user_agent`, `pwa` | Preferensi locale, zona waktu, UA lengkap, apakah dibuka sebagai PWA/standalone |
| `screen.*` | `width`, `height`, `avail_width`, `avail_height`, `pixel_ratio`, `color_depth` |
| `touch_points`, `memory_gb` | Jumlah titik sentuh; perkiraan RAM dari `navigator.deviceMemory` bila tersedia (dibatasi & dibulatkan browser) |
| `storage.*` | Kuota & pemakaian penyimpanan situs (`navigator.storage.estimate`) |
| `network.*` | `type`, `effective_type`, `downlink_mbps`, `rtt_ms` dari Network Information API bila ada |
| `battery.*` | `level_percent`, `charging` dari Battery Status API bila ada |

Yang tidak tersedia di browser dan **tidak dikirim**: `memory_mib` (total RAM; disimpan `0`), `disks` (selalu `[]`), model CPU (diisi `"Tidak dapat diakses browser"`), uptime, motherboard. `cpu.cores` memakai `navigator.hardwareConcurrency` (jumlah thread logis). `device_id` berbentuk `web-<uuid>` yang dibuat acak dan disimpan di `localStorage` browser, bukan fingerprint perangkat.

Agent browser tidak mengirim `ipv4` (string kosong); `POST /api/report` mengisinya dari alamat IP sumber koneksi (kecuali loopback/proxy lokal) sehingga perangkat HP tetap tercatat IPv4 LAN-nya. Versi Android dan model perangkat juga bisa tidak terbaca di HTTP karena Chrome memakai UA dikurangi (`Android 10; K`) dan UA-CH hanya tersedia di konteks aman; SpecLens lalu menyimpan `os: "Android"` tanpa `client.model`, bukan menebak `Android 10` atau `Linux PC`. Di HTTPS (atau browser tanpa reduksi UA) `client.model`, versi Android sebenarnya, `arch`, `memory_gb`, dan penyimpanan situs terisi. `network.type` (`wifi`/`cellular`) ditampilkan terpisah dari `network.effective_type` (`4g` = kelas kualitas koneksi, bukan jenis jaringan).

## Konfigurasi Server (Environment Variable)

| Variabel | Default | Keterangan |
| :--- | :--- | :--- |
| `PORT` | `3000` | Port HTTP |
| `HOST` | `0.0.0.0` | Interface bind |
| `SPECLENS_DB` | `./data/speclens.db` | Lokasi file SQLite (`:memory:` untuk uji) |
| `SPECLENS_PUBLIC_URL` | dari header `Host` | URL publik dashboard untuk perintah one-liner, mis. `https://spec.example.com` (wajib di belakang reverse proxy) |
| `SPECLENS_REPORT_RATE` | `30` | Maks. `POST /api/report` per menit per IP |
| `SPECLENS_API_RATE` | `300` | Maks. request API lain per menit per IP |
| `SPECLENS_QUIET` | `0` | Set `1` untuk mematikan log laporan |

## Kontrak API

Semua respons error berbentuk `{ "error": { "code", "message", "details?" } }`.

### `POST /api/report`

Header: `Content-Type: application/json`, maksimal **100 KB**, rate limit 30/menit/IP (default).

```json
{
  "device_id": "sha256:4c5362759db84913203bed76165a915b5853ca79a512670c694727c5c5deb9f5",
  "hostname": "laptop-kerja",
  "os": "Ubuntu 24.04.1 LTS",
  "kernel": "6.8.0-45-generic",
  "arch": "x86_64",
  "cpu": { "model": "AMD Ryzen 5 5600H", "cores": 12, "threads": 12, "physical_cores": 6 },
  "memory_mib": 16384,
  "gpu": "NVIDIA GeForce RTX 3050 Mobile",
  "disks": [
    { "name": "nvme0n1", "size": "512 GiB", "model": "Samsung PM9B1", "type": "nvme", "rotational": false, "removable": false }
  ],
  "ipv4": "192.168.1.15",
  "uptime_seconds": 2909,
  "board": { "vendor": "LENOVO", "model": "82K2", "bios_version": "G9CN34WW" },
  "agent": "speclens-bash/1.0.0",
  "scan_duration_ms": 42,
  "timestamp": "2026-12-19T11:49:00+07:00"
}
```

Field wajib: `device_id`, `hostname`, `os`, `cpu.model`, `cpu.cores`. `memory_mib` wajib untuk agent terminal dan opsional untuk agent browser (bila dihilangkan disimpan `0`). Field lain opsional dan dinormalisasi; `client` hanya berisi field yang dikenal. `device_id` harus cocok `^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$`. Field asing diabaikan.

Contoh laporan agent mobile (tanpa `memory_mib`):

```json
{
  "device_id": "web-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  "hostname": "Pixel 8",
  "os": "Android 14",
  "kernel": "",
  "arch": "",
  "cpu": { "model": "Tidak dapat diakses browser", "cores": 8 },
  "gpu": "Adreno (TM) 740",
  "disks": [],
  "ipv4": "",
  "agent": "speclens-web/1.0.0",
  "client": {
    "type": "web",
    "browser": "Chrome 146",
    "platform": "Android",
    "model": "Pixel 8",
    "pwa": true,
    "memory_gb": 8,
    "screen": { "width": 1080, "height": 2400, "pixel_ratio": 2.63, "color_depth": 24 },
    "network": { "effective_type": "4g", "downlink_mbps": 10, "rtt_ms": 50 },
    "battery": { "level_percent": 87, "charging": true }
  },
  "timestamp": "2026-12-19T11:49:00+07:00"
}
```

> Contoh di atas berasal dari konteks aman (HTTPS) sehingga UA-CH memberi `Pixel 8`/`Android 14`. Lewat HTTP LAN biasa, Chrome mengirim UA dikurangi `Android 10; K`: `os` menjadi `"Android"`, `client.model` tidak disertakan, dan `ipv4` diisi server dari alamat koneksi.

Respons sukses (`200`):

```json
{
  "ok": true,
  "device_id": "sha256:...",
  "updated_at": "2026-12-19T04:49:00.000Z",
  "first_seen": "2026-12-19T04:49:00.000Z",
  "report_count": 2
}
```

Status error: `400` payload tidak valid, `413` melebihi 100 KB, `415` bukan JSON, `429` kena rate limit (header `Retry-After`).

### Endpoint lain

| Method | Path | Fungsi |
| :--- | :--- | :--- |
| `GET` | `/api/devices` | Daftar perangkat + statistik ringkas (`{ devices, stats }`; ringkasan `client` disertakan untuk kartu mobile) |
| `GET` | `/api/devices/:id` | Detail lengkap satu perangkat termasuk `client` (`{ device }`) |
| `DELETE` | `/api/devices/:id` | Hapus perangkat (`204`) |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/install-commands` | Perintah one-liner + tautan `mobile` siap pakai (varian dry-run, alamat LAN otomatis) |
| `GET` | `/api/qr.svg?text=...` | QR code SVG untuk tautan (maks. 213 byte, rate limit API) |
| `GET` | `/install.sh`, `/install.ps1` | Script agent dengan URL dashboard sudah diinjeksi |
| `GET` | `/mobile`, `/m` | Halaman agent mobile (PWA) |
| `GET` | `/manifest.webmanifest`, `/sw.js` | Manifest PWA & service worker (cache app shell, network-first) |
| `GET` | `/`, `/device/:id` | Halaman dashboard & detail |

## Agent

File sumber: `agent/speclens.sh` (Bash) dan `agent/speclens.ps1` (PowerShell). Server menyajikannya di `/install.sh` dan `/install.ps1` dengan placeholder `__SPECLENS_URL__` diganti alamat dashboard.

Opsi `speclens.sh`:

| Opsi | Fungsi |
| :--- | :--- |
| `--url <url>` | Override URL dashboard |
| `--dry-run` / `--json` | Cetak JSON ke stdout tanpa mengirim (ringkasan ke stderr) |
| `--quiet` | Hanya cetak error dan tautan hasil |
| `--no-color` | Matikan warna ANSI (atau set `NO_COLOR=1`) |
| `-h`, `--help`, `-v`, `--version` | Bantuan / versi |

Untuk Windows, atur lewat environment: `$env:SPECLENS_URL`, `$env:SPECLENS_DRY_RUN='1'`.

Catatan kompatibilitas:
- Linux: membaca `/proc`, `/sys`, `lspci`/`nvidia-smi` (opsional), `ip`/`hostname`/`ifconfig`; macOS: `sw_vers`, `sysctl`, `system_profiler`, `diskutil`, `ipconfig`.
- Windows: PowerShell 5.1+ dengan CIM (`Get-CimInstance`).
- Agent Bash diuji end-to-end di Linux Mint 22.3 (Lihat hasil pada bagian Pengujian). Script PowerShell belum dapat dieksekusi di lingkungan pengembangan Linux ini — verifikasi dilakukan lewat kontrak payload dan review kode; jalankan sekali dengan mode dry-run di Windows sebelum dipakai.

### Agent Mobile (browser/PWA)

File: `public/mobile.html`, `public/assets/mobile.js`, `public/manifest.webmanifest`, `public/sw.js`, ikon di `public/assets/icon-*.png` dan `apple-touch-icon.png`.

- **Tanpa instalasi native**: cukup buka `/mobile` di browser HP. Tidak butuh Termux, ADB, Play Store, atau App Store.
- **PWA**: tombol **Install app** muncul saat browser mengizinkan (`beforeinstallprompt`), dan petunjuk manual untuk Android Chrome, iPhone/iPad Safari, serta desktop ada di halaman. Service worker menyimpan app shell agar cepat dibuka dan tetap terbuka saat offline; laporan selalu dikirim langsung ke jaringan (tanpa cache API).
- **Deteksi**: OS/versi, model perangkat, browser, platform, arsitektur (bila UA-CH tersedia), jumlah thread logis (`hardwareConcurrency`), GPU (WebGL renderer), layar, touch points, bahasa/zona waktu, jaringan (jenis + kualitas efektif), baterai, kuota penyimpanan situs, status PWA. Deteksi murni ada di `public/assets/mobile-detect.js` (diuji unit).
- **Transparan**: semua hasil tampil di halaman sebelum dikirim, tombol **Lihat JSON** memperlihatkan payload persis, dan field yang tidak diizinkan browser ditandai jelas.
- **Nama perangkat**: default diambil dari model/OS (mis. `Pixel 8`), atau `HP Android` bila model disamarkan; bisa diubah; ID perangkat disimpan di `localStorage` agar scan berikutnya memperbarui perangkat yang sama.
- **HTTP vs HTTPS**: di HTTPS atau `localhost`, service worker, pemasangan PWA penuh, dan data model/versi Android/perkiraan RAM aktif. Di HTTP LAN biasa, pemindaian & pengiriman tetap berjalan, browser membatasi pemasangan menjadi shortcut biasa, dan halaman menampilkan catatan bahwa model/versi Android disamarkan (UA dikurangi) serta platform `Linux armv8l` adalah kernel Android. Server mengisi IPv4 dari koneksi.

## Keamanan & Batasan

Sudah diterapkan:
- Validasi skema ketat, sanitasi karakter kontrol, pembatasan panjang teks dan jumlah disk (maks. 64).
- Batas ukuran body 100 KB (streaming, tidak menunggu seluruh payload masuk).
- Rate limiting sliding-window per IP untuk `POST /api/report` dan endpoint API lain.
- Header `Content-Security-Policy` tanpa `unsafe-inline`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- Semua data perangkat dirender dengan `textContent` sehingga nama host/GPU/model/UA berisi HTML tetap tampil sebagai teks, termasuk di kartu mobile dan bagian **Browser & Perangkat**.
- Static file server memakai path normalization dan pengecekan prefix direktori (mencegah path traversal).
- `device_id` divalidasi karakternya sebelum dipakai di query SQL (prepared statement) dan URL.
- `GET /api/qr.svg` memvalidasi panjang teks (maks. 213 byte) serta terkena rate limit API; path SVG hanya dibentuk dari modul QR bernilai 0/1, bukan dari teks mentah.
- Agent mobile tidak meminta izin sensitif (kamera, lokasi, kontak, mikrofon) dan hanya mengirim metadata perangkat yang terlihat di halaman pratinjau.
- `SPECLENS_API_RATE` / `SPECLENS_REPORT_RATE` juga membatasi lonjakan laporan dari banyak HP di jaringan yang sama.

Belum ada (sesuai roadmap PRD):
- Autentikasi/API key. **Siapa pun yang dapat menjangkau server bisa membaca, menambah, dan menghapus perangkat.** Jalankan hanya di LAN tepercaya, atau letakkan di balik reverse proxy dengan autentikasi dan HTTPS.
- Tautan berbagi read-only, riwayat perubahan spesifikasi, dan mode cron/systemd timer.

## Struktur Proyek

```
.
├── server.js              # HTTP server, routing, keamanan dasar
├── src/
│   ├── db.js              # SQLite (node:sqlite), skema & query
│   ├── validate.js        # Validasi + normalisasi payload laporan (termasuk client)
│   ├── rate-limit.js      # Sliding-window rate limiter
│   ├── static.js          # Serving file statis yang aman
│   ├── agents.js          # Injeksi URL ke agent, one-liner, pemilihan alamat LAN mobile
│   └── qr.js              # Encoder QR sendiri (byte mode, EC M, versi 1-10)
├── public/
│   ├── index.html         # Dashboard (grid perangkat, modal Add Device 3 tab)
│   ├── device.html        # Halaman detail perangkat (termasuk Browser & Perangkat)
│   ├── mobile.html        # Agent mobile/PWA
│   ├── manifest.webmanifest
│   ├── sw.js              # Service worker (app shell offline)
│   └── assets/            # app.css, util.js, app.js, device.js, mobile.js, mobile-detect.js, ikon PWA, favicon
├── agent/
│   ├── speclens.sh        # Agent Linux / macOS
│   └── speclens.ps1       # Agent Windows PowerShell
├── test/
│   ├── validate.test.js   # Uji validasi payload + client
│   ├── api.test.js        # Uji API, mobile routes, QR, pengisian IPv4, keamanan, one-liner
│   ├── agents.test.js     # Uji pemilihan URL mobile LAN
│   ├── mobile-detect.test.js # Uji deteksi UA/UA-CH, UA dikurangi, format jaringan
│   └── qr.test.js         # Uji encoder QR vs matriks referensi
└── package.json           # Tanpa dependency eksternal
```

## Pengujian

```bash
npm test                   # 33 test (node --test)
bash -n agent/speclens.sh  # cek sintaks agent
```

Sudah diverifikasi juga secara nyata:
- **E2E agent terminal**: `curl /install.sh | bash` dan mode `--dry-run` terhadap server lokal (Linux Mint, 8 thread, 2 disk fisik, GPU NVIDIA, 15.946 MiB RAM).
- **QR encoder**: 80/80 matriks (versi 1–10, semua mask) cocok bit-per-bit dengan library referensi Python `qrcode`.
- **E2E agent mobile** (Firefox headless + UA Chrome Android): `/mobile` mendeteksi Android 14 / Pixel 8 / Chrome 146, menampilkan pratinjau jujur, service worker aktif dan meng-cache 10 entri app shell, mengirim laporan tanpa `memory_mib`, lalu muncul di dashboard sebagai kartu Android dengan RAM “—”; laporan tetap valid tanpa menaikkan total RAM.
- **E2E UA dikurangi via HTTP LAN** (24 cek lulus): dengan UA Chrome `Android 10; K`, halaman `/mobile` menampilkan `OS: Android`, `Model: Disamarkan browser (butuh HTTPS)`, nama default `HP Android`, dan catatan keterbatasan HTTP; laporan tersimpan dengan IPv4 `192.168.1.9` yang diisi server dari koneksi, detail menampilkan bagian **Browser & Perangkat** yang menjelaskan UA dikurangi dan bahwa `Linux armv8l` adalah kernel Android, tanpa overflow horizontal.
- **UI** (Firefox headless, 55 cek lulus): kartu & statistik, pencarian (termasuk nama browser), modal tiga tab (Linux/Windows/HP-Tablet), QR termuat dan mengarah ke alamat LAN, salin tautan, detail perangkat native & browser (bagian **Browser & Perangkat**, peringatan disk tidak tersedia), **Copy Summary**, hapus perangkat, XSS hostname aman, tanpa overflow horizontal di desktop 1280px dan viewport sempit (500px, batas minimum jendela Firefox headless).

## Deploy Singkat (opsional)

Jalankan di balik reverse proxy (Caddy/Nginx) dengan HTTPS (wajib untuk pemasangan PWA penuh di HP), lalu set:

```bash
SPECLENS_PUBLIC_URL=https://spec.example.com PORT=3000 npm start
```

Contoh systemd unit:

```ini
[Unit]
Description=SpecLens dashboard
After=network.target

[Service]
WorkingDirectory=/path/ke/project
ExecStart=/usr/bin/node server.js
Environment=PORT=3000
Environment=SPECLENS_PUBLIC_URL=https://spec.example.com
Restart=on-failure

[Install]
WantedBy=multi-user.target
```
