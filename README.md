# SpecLens — Device Spec Agent & Web Dashboard

Agent ringan (Linux/macOS/Windows) + agent mobile berbasis browser (PWA) untuk HP/tablet + dashboard web untuk memindai dan membagikan spesifikasi perangkat secara lengkap dan transparan. Dibangun sesuai PRD `prd_device_spec_agent_web_dashboard.md`, sekarang siap dipakai multi-akun dan di-deploy global lewat HTTPS.

- **Zero dependency**: hanya butuh Node.js (>= 22.13, disarankan 24). Server memakai `node:http` + `node:sqlite` bawaan, frontend memakai HTML/CSS/JS murni tanpa build step. Encoder QR ditulis sendiri di `src/qr.js`.
- **Akun & data terpisah**: setiap pengguna mendaftar dengan username + password; perangkat, statistik, perintah agent, dan token ingest hanya terlihat oleh akun pemiliknya.
- **Untuk komputer**: satu perintah dari dashboard (token akun sudah tertanam) — `curl -fsSL "https://HOST/install.sh?token=..." | bash` (Linux/macOS) dan `irm "https://HOST/install.ps1?token=..." | iex` (Windows).
- **Untuk HP/tablet tanpa terminal**: pindai QR di modal **Add New Device** → tab **HP / Tablet**, atau salin tautan `/mobile#t=<token>`. Tanpa Termux, tanpa APK.
- **Transparan**: agent terminal mencetak ringkasan sebelum mengirim dan mendukung `--dry-run`; agent mobile menampilkan pratinjau data + tombol **Lihat JSON** sebelum mengirim. Tidak ada password, isi file, serial number, environment variable, atau riwayat perintah yang dibaca.
- **Aman**: password di-hash scrypt, sesi cookie `HttpOnly` + `SameSite=Lax` (+ `Secure` di HTTPS), validasi skema + batas payload 100 KB, rate limiting, sanitasi teks, CSP ketat, dan rendering aman-XSS (data perangkat tidak pernah dimasukkan lewat `innerHTML`).

## Mulai Cepat (Lokal / Pengembangan)

```bash
cd project
npm start              # default: http://localhost:3000 (bind 0.0.0.0)
```

Buka `http://localhost:3000`, daftar akun di `/register` (atau `/login`), lalu klik **Add New Device** dan salin perintah yang ditampilkan. Perintah dari dashboard sudah memuat token akun; perintah tanpa token akan ditolak `401`.

```bash
# Linux / macOS — pindai dan kirim (salin persis dari dashboard)
curl -fsSL "http://localhost:3000/install.sh?token=TOKEN" | bash

# Linux / macOS — pratinjau saja (JSON dicetak ke stdout, tidak dikirim)
curl -fsSL "http://localhost:3000/install.sh?token=TOKEN" | bash -s -- --dry-run

# Windows PowerShell — pindai dan kirim
irm "http://localhost:3000/install.ps1?token=TOKEN" | iex

# Windows PowerShell — pratinjau saja
$env:SPECLENS_DRY_RUN='1'; irm "http://localhost:3000/install.ps1?token=TOKEN" | iex
```

> Untuk perangkat lain di jaringan yang sama, buka dashboard lewat IP LAN mesin (ditampilkan saat server start, mis. `http://192.168.1.9:3000`) dan salin perintah dari modal **Add New Device**. Untuk akses global, gunakan deploy HTTPS di bagian [Deploy Global](#deploy-global-https-247).

### Akun & Keamanan Data

- **Daftar**: `POST /api/auth/register` dengan `{ username, password }` (username 3–32 karakter `[A-Za-z0-9_.-]`, password minimal 8 karakter). Akun pertama yang mendaftar mewarisi perangkat lama dari database single-user (bila ada).
- **Masuk/keluar**: sesi disimpan di cookie `speclens_session` (HttpOnly, SameSite=Lax, umur 30 hari, `Secure` otomatis di HTTPS). `POST /api/auth/logout` menghapus sesi.
- **Isolasi perangkat**: kunci perangkat adalah `(user_id, device_id)`. Dua akun boleh punya `device_id` sama tanpa saling menimpa; akun lain mendapat `404` saat mengakses perangkat yang bukan miliknya.
- **Token ingest**: tiap akun punya satu token acak untuk mengirim laporan (agent terminal & mobile). Token hanya bisa menulis laporan ke akun pemiliknya, tidak bisa membaca daftar perangkat. Token bisa diganti lewat tombol **Ganti token** di modal Add New Device (`POST /api/auth/rotate-token`); tautan/perintah lama langsung tidak berlaku.
- **Pendaftaran**: terbuka secara default. Set `SPECLENS_ALLOW_REGISTRATION=0` untuk menutup pendaftaran, atau set `SPECLENS_REGISTRATION_CODE` agar pendaftaran butuh kode undangan.
- **Belum ada**: verifikasi email, reset password mandiri, 2FA, dan penghapusan akun. Simpan password dengan baik; admin server dapat menghapus baris akun di SQLite bila perlu.

### HP / tablet (tanpa terminal)

Di dashboard klik **Add New Device** → tab **HP / Tablet**, lalu pindai QR dengan kamera HP atau salin tautannya. Halaman agent mobile ada di `/mobile` (alias `/m`) dan tautannya berbentuk `https://domain-anda/mobile#t=<token>` (token di fragmen URL, tidak dikirim ke server/log akses).

- **Wajib dari dashboard**: `/mobile` tanpa token akun tetap bisa melihat pratinjau, tetapi tombol kirim dinonaktifkan dan muncul catatan untuk masuk/daftar dulu. Token disimpan di `localStorage` setelah tautan pertama dibuka.
- **QR memakai alamat publik/LAN**: di produksi dengan `SPECLENS_PUBLIC_URL=https://...`, QR berisi alamat HTTPS publik. Saat pengembangan lokal, bila dashboard dibuka lewat `localhost`/`127.0.0.1`, tautan mobile diganti ke IP LAN server (port tetap) agar bisa dijangkau HP.
- **Pasang seperti aplikasi**: di Chrome Android pilih **Instal aplikasi / Tambahkan ke layar utama**; di iPhone/iPad Safari pilih **Bagikan → Tambahkan ke Layar Utama**. Di HTTPS, service worker aktif untuk mode offline app shell; laporan selalu dikirim langsung ke jaringan.
- **Butuh HTTPS untuk PWA penuh dan data lebih lengkap**: service worker, mode offline, prompt instalasi, serta API browser untuk model perangkat/versi Android (UA-CH), perkiraan RAM, dan penyimpanan situs hanya aktif di HTTPS (atau `localhost`). Di HTTP biasa, Chrome menyamarkan versi Android menjadi `Android 10; K` — SpecLens menampilkan OS `Android`, model `Disamarkan browser (butuh HTTPS)`, dan nama default `HP Android`, bukan `Linux PC`.
- **Yang tidak bisa dibaca browser**: RAM total, model CPU, dan daftar disk fisik sengaja ditandai “— / Tidak dapat diakses browser”, bukan dikira-kira. IPv4 HP diisi server dari alamat koneksi (termasuk lewat `X-Forwarded-For` bila `SPECLENS_TRUST_PROXY=1`). Lihat bagian [Agent Mobile](#agent-mobile-browserpwa).

Data tersimpan di SQLite (`SPECLENS_DB`, default `data/speclens.db`, dibuat otomatis). Dashboard melakukan auto-refresh sehingga perangkat baru muncul tanpa perlu reload manual.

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

Agent browser tidak mengirim `ipv4` (string kosong); `POST /api/report` mengisinya dari alamat IP sumber koneksi (kecuali loopback/proxy lokal) sehingga perangkat HP tetap tercatat IPv4-nya. Versi Android dan model perangkat juga bisa tidak terbaca di HTTP karena Chrome memakai UA dikurangi (`Android 10; K`) dan UA-CH hanya tersedia di konteks aman; SpecLens lalu menyimpan `os: "Android"` tanpa `client.model`, bukan menebak `Android 10` atau `Linux PC`. Di HTTPS (atau browser tanpa reduksi UA) `client.model`, versi Android sebenarnya, `arch`, `memory_gb`, dan penyimpanan situs terisi. `network.type` (`wifi`/`cellular`) ditampilkan terpisah dari `network.effective_type` (`4g` = kelas kualitas koneksi, bukan jenis jaringan).

## Konfigurasi Server (Environment Variable)

| Variabel | Default | Keterangan |
| :--- | :--- | :--- |
| `PORT` | `3000` | Port HTTP |
| `HOST` | `0.0.0.0` | Interface bind |
| `SPECLENS_DB` | `./data/speclens.db` | Lokasi file SQLite (`:memory:` untuk uji) |
| `SPECLENS_PUBLIC_URL` | dari header `Host` | URL publik dashboard untuk perintah one-liner, QR, dan cookie Secure, mis. `https://spec.example.com` (sangat disarankan di produksi) |
| `SPECLENS_TRUST_PROXY` | `0` | Set `1` bila di belakang reverse proxy (Caddy/Nginx/Railway/Fly) agar IP klien diambil dari `X-Forwarded-For` dan protokol dari `X-Forwarded-Proto` |
| `SPECLENS_ALLOW_REGISTRATION` | `1` | Set `0` untuk menutup pendaftaran akun baru |
| `SPECLENS_REGISTRATION_CODE` | kosong | Bila diisi, pendaftaran wajib menyertakan kode ini |
| `SPECLENS_COOKIE_SECURE` | otomatis | `1` paksa atribut `Secure`, `0` paksa mati; default aktif otomatis jika publik URL/forwarded proto HTTPS |
| `SPECLENS_REPORT_RATE` | `30` | Maks. `POST /api/report` per menit per IP |
| `SPECLENS_API_RATE` | `300` | Maks. request API lain per menit per IP |
| `SPECLENS_AUTH_RATE` | `20` | Maks. register/login per menit per IP |
| `SPECLENS_QUIET` | `0` | Set `1` untuk mematikan log laporan |

## Kontrak API

Semua respons error berbentuk `{ "error": { "code", "message", "details?" } }`. Endpoint dashboard (`/api/devices*`, `/api/install-commands`, `/api/auth/me`, `/api/auth/rotate-token`, `/api/auth/logout`) memakai cookie sesi; endpoint report/install memakai token ingest lewat `Authorization: Bearer <token>`.

### Autentikasi

| Method | Path | Body / Fungsi |
| :--- | :--- | :--- |
| `GET` | `/api/auth/config` | `{ allow_registration, registration_code_required }` |
| `POST` | `/api/auth/register` | `{ username, password, code? }` → `201 { user }` + cookie sesi. `user` berisi `id`, `username`, `ingest_token`, `created_at` |
| `POST` | `/api/auth/login` | `{ username, password }` → `200 { user }` + cookie sesi |
| `POST` | `/api/auth/logout` | Hapus sesi + cookie (`200 { ok: true }`) |
| `GET` | `/api/auth/me` | `200 { user }` atau `401` |
| `POST` | `/api/auth/rotate-token` | Ganti token ingest akun; respons `{ user }` dengan token baru |

Status error auth: `400` input tidak valid, `401` kredensial salah / belum login, `403` pendaftaran ditutup / kode salah / origin tidak cocok, `409` username sudah dipakai, `429` rate limit.

### `POST /api/report`

Header: `Content-Type: application/json`, `Authorization: Bearer <ingest_token>` (atau `?token=`/`X-SpecLens-Token`), maksimal **100 KB**, rate limit 30/menit/IP (default).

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

> Contoh di atas berasal dari konteks aman (HTTPS) sehingga UA-CH memberi `Pixel 8`/`Android 14`. Lewat HTTP biasa, Chrome mengirim UA dikurangi `Android 10; K`: `os` menjadi `"Android"`, `client.model` tidak disertakan, dan `ipv4` diisi server dari alamat koneksi.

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

Status error: `400` payload tidak valid, `401` token akun tidak ada/tidak valid, `413` melebihi 100 KB, `415` bukan JSON, `429` kena rate limit (header `Retry-After`).

### Endpoint lain

| Method | Path | Fungsi |
| :--- | :--- | :--- |
| `GET` | `/api/devices` | (login) Daftar perangkat + statistik ringkas milik akun (`{ devices, stats }`) |
| `GET` | `/api/devices/:id` | (login) Detail lengkap satu perangkat milik akun (`{ device }`) |
| `DELETE` | `/api/devices/:id` | (login) Hapus perangkat milik akun (`204`) |
| `GET` | `/api/health` | Health check publik |
| `GET` | `/api/install-commands` | (login) Perintah one-liner + tautan `mobile` ber-token akun |
| `GET` | `/api/qr.svg?text=...` | QR code SVG untuk tautan (maks. 213 byte, rate limit API) |
| `GET` | `/install.sh?token=...`, `/install.ps1?token=...` | Script agent dengan URL dashboard + token akun diinjeksi; tanpa token valid → `401` |
| `GET` | `/login`, `/register` | Halaman masuk / daftar akun |
| `GET` | `/mobile`, `/m` | Halaman agent mobile (PWA) |
| `GET` | `/manifest.webmanifest`, `/sw.js` | Manifest PWA & service worker (cache app shell, network-first) |
| `GET` | `/`, `/device/:id` | Halaman dashboard & detail (butuh sesi; redirect ke `/login`) |

## Agent

File sumber: `agent/speclens.sh` (Bash) dan `agent/speclens.ps1` (PowerShell). Server menyajikannya di `/install.sh` dan `/install.ps1` hanya untuk token akun valid, mengganti placeholder `__SPECLENS_URL__` dengan alamat dashboard dan `__SPECLENS_TOKEN__` dengan token akun. Script mengirim laporan dengan header `Authorization: Bearer <token>`.

Opsi `speclens.sh`:

| Opsi | Fungsi |
| :--- | :--- |
| `--url <url>` | Override URL dashboard (token tetap dari `SPECLENS_TOKEN` bila script dijalankan manual) |
| `--dry-run` / `--json` | Cetak JSON ke stdout tanpa mengirim (ringkasan ke stderr) |
| `--quiet` | Hanya cetak error dan tautan hasil |
| `--no-color` | Matikan warna ANSI (atau set `NO_COLOR=1`) |
| `-h`, `--help`, `-v`, `--version` | Bantuan / versi |

Untuk Windows, atur lewat environment: `$env:SPECLENS_URL`, `$env:SPECLENS_TOKEN`, `$env:SPECLENS_DRY_RUN='1'`.

Catatan kompatibilitas:
- Linux: membaca `/proc`, `/sys`, `lspci`/`nvidia-smi` (opsional), `ip`/`hostname`/`ifconfig`; macOS: `sw_vers`, `sysctl`, `system_profiler`, `diskutil`, `ipconfig`.
- Windows: PowerShell 5.1+ dengan CIM (`Get-CimInstance`).
- Agent Bash diuji end-to-end di Linux Mint 22.3. Script PowerShell belum dapat dieksekusi di lingkungan pengembangan Linux ini — verifikasi dilakukan lewat kontrak payload dan review kode; jalankan sekali dengan mode dry-run di Windows sebelum dipakai.

### Agent Mobile (browser/PWA)

File: `public/mobile.html`, `public/assets/mobile.js`, `public/assets/mobile-detect.js`, `public/manifest.webmanifest`, `public/sw.js`, ikon di `public/assets/icon-*.png` dan `apple-touch-icon.png`.

- **Tanpa instalasi native**: cukup buka tautan `/mobile#t=<token>` dari dashboard di browser HP. Tidak butuh Termux, ADB, Play Store, atau App Store.
- **PWA**: tombol **Install app** muncul saat browser mengizinkan (`beforeinstallprompt`), dan petunjuk manual untuk Android Chrome, iPhone/iPad Safari, serta desktop ada di halaman. Service worker menyimpan app shell agar cepat dibuka dan tetap terbuka saat offline; laporan selalu dikirim langsung ke jaringan.
- **Token akun**: fragmen `#t=` dibaca sekali, disimpan ke `localStorage`, lalu alamat dibersihkan dari hash. Tanpa token, tombol kirim dinonaktifkan dan halaman menampilkan tautan ke `/login`. Bila token dirotasi, laporan lama ditolak `401` dan halaman meminta tautan baru.
- **Deteksi**: OS/versi, model perangkat, browser, platform, arsitektur (bila UA-CH tersedia), jumlah thread logis (`hardwareConcurrency`), GPU (WebGL renderer), layar, touch points, bahasa/zona waktu, jaringan (jenis + kualitas efektif), baterai, kuota penyimpanan situs, status PWA. Deteksi murni ada di `public/assets/mobile-detect.js` (diuji unit).
- **Transparan**: semua hasil tampil di halaman sebelum dikirim, tombol **Lihat JSON** memperlihatkan payload persis, dan field yang tidak diizinkan browser ditandai jelas.
- **Nama perangkat**: default diambil dari model/OS (mis. `Pixel 8`), atau `HP Android` bila model disamarkan; bisa diubah; ID perangkat disimpan di `localStorage` agar scan berikutnya memperbarui perangkat yang sama.
- **HTTPS vs HTTP**: di HTTPS atau `localhost`, service worker, pemasangan PWA penuh, dan data model/versi Android/perkiraan RAM aktif. Di HTTP biasa, pemindaian & pengiriman tetap berjalan, browser membatasi pemasangan menjadi shortcut biasa, dan halaman menampilkan catatan bahwa model/versi Android disamarkan (UA dikurangi) serta platform `Linux armv8l` adalah kernel Android. Server mengisi IPv4 dari koneksi.

## Keamanan & Batasan

Sudah diterapkan:
- Akun multi-pengguna: password scrypt + salt acak, sesi acak 256-bit yang di-hash di database, cookie `HttpOnly`/`SameSite=Lax`/`Secure` (HTTPS), pengecekan Origin + `Sec-Fetch-Site` untuk request bermutasi, dan rate limit register/login.
- Isolasi data: semua query perangkat dibatasi `user_id`; `device_id` unik per akun (`PRIMARY KEY (user_id, device_id)`); akses lintas akun mengembalikan `404`.
- Token ingest hanya untuk menulis laporan; bisa dirotasi kapan saja. Perintah/QR ber-token dihasilkan server hanya untuk sesi login yang sah.
- Validasi skema ketat, sanitasi karakter kontrol, pembatasan panjang teks dan jumlah disk (maks. 64).
- Batas ukuran body 100 KB (streaming, tidak menunggu seluruh payload masuk) dan 4 KB untuk body auth.
- Rate limiting sliding-window per IP untuk `POST /api/report`, auth, dan endpoint API lain (menghormati `X-Forwarded-For` bila `SPECLENS_TRUST_PROXY=1`).
- Header `Content-Security-Policy` tanpa `unsafe-inline`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- Semua data perangkat dirender dengan `textContent` sehingga nama host/GPU/model/UA berisi HTML tetap tampil sebagai teks, termasuk di kartu mobile dan bagian **Browser & Perangkat**.
- Static file server memakai path normalization dan pengecekan prefix direktori (mencegah path traversal).
- `GET /api/qr.svg` memvalidasi panjang teks (maks. 213 byte) serta terkena rate limit API; path SVG hanya dibentuk dari modul QR bernilai 0/1, bukan dari teks mentah.
- Agent mobile tidak meminta izin sensitif (kamera, lokasi, kontak, mikrofon) dan hanya mengirim metadata perangkat yang terlihat di halaman pratinjau.

Belum ada / catatan:
- Tidak ada reset password/verifikasi email/2FA. Pendaftaran terbuka bisa ditutup (`SPECLENS_ALLOW_REGISTRATION=0`) atau diberi kode undangan.
- Rate limiter disimpan di memori proses; bila menjalankan lebih dari satu instance server, gunakan penyimpanan bersama di depan (mis. rate limit di reverse proxy) dan database SQLite jangan di-mount ganda ke beberapa instance.
- Belum ada tautan berbagi read-only, riwayat perubahan spesifikasi, dan mode cron/systemd timer.
- Token ingest disimpan di database SQLite (bukan password) karena harus bisa ditampilkan ulang di dashboard; lindungi file database dan backup-nya.

## Deploy Global (HTTPS 24/7)

Cara paling sederhana dan hemat: **VPS kecil + Docker Compose + Caddy**. Caddy mengurus sertifikat HTTPS Let's Encrypt otomatis, container `restart: unless-stopped` membuat SpecLens hidup terus tanpa bergantung pada PC lokal, dan database SQLite tersimpan di volume bernama `speclens-data` yang persisten.

### 1. Siapkan VPS & domain

1. Sewa VPS Linux (mis. 1 vCPU / 512 MB–1 GB RAM) dan arahkan record DNS `A` (dan `AAAA` bila ada) domain/subdomain Anda ke IP VPS.
2. Buka port `80` dan `443` (TCP; `443/udp` opsional untuk HTTP/3) di firewall VPS/panel.
3. Install Docker Engine + plugin `docker compose` di VPS.

### 2. Jalankan SpecLens

```bash
git clone https://github.com/raffisirojudin/speclens.git
cd speclens
cp .env.example .env
nano .env    # isi DOMAIN dan SPECLENS_PUBLIC_URL dengan domain Anda
docker compose up -d --build
docker compose logs -f app
```

Contoh isi `.env`:

```dotenv
DOMAIN=speclens.example.com
SPECLENS_PUBLIC_URL=https://speclens.example.com
SPECLENS_ALLOW_REGISTRATION=1
SPECLENS_REGISTRATION_CODE=
```

Setelah container sehat, buka `https://speclens.example.com`, daftar akun pertama, lalu bagikan perintah/QR dari dashboard. Semua akses memakai HTTPS sehingga PWA penuh, UA-CH, dan cookie `Secure` aktif.

### 3. Operasional

```bash
docker compose ps                    # status app + caddy
docker compose logs -f app           # log laporan/akun
docker compose pull && docker compose up -d --build   # update setelah git pull
docker compose down                  # stop (volume data tetap aman)
docker run --rm -v speclens_speclens-data:/data -v "$PWD:/backup" alpine \
  tar czf /backup/speclens-backup-$(date +%F).tar.gz -C /data .
```

- **Update kode**: `git pull && docker compose up -d --build`.
- **Backup**: salin volume `speclens-data` (berisi `speclens.db`, `-wal`, `-shm`) secara berkala. Untuk backup konsisten, hentikan container sesaat atau pakai `sqlite3 .backup` di dalam container.
- **Tanpa Docker**: jalankan `npm start` di belakang Caddy/Nginx dengan `SPECLENS_PUBLIC_URL=https://domain`, `SPECLENS_TRUST_PROXY=1`, dan `systemd` (`Restart=always`). Contoh unit ada di bawah.
- **Platform PaaS**: Railway/Fly.io/Render juga bisa memakai repo ini. Deploy dari `Dockerfile`, mount volume persisten ke `/data`, set `SPECLENS_DB=/data/speclens.db`, `SPECLENS_PUBLIC_URL=https://domain-platform-anda`, dan `SPECLENS_TRUST_PROXY=1`. Pastikan paket tetap mendukung Node 24 (`node:sqlite`) dan volume persisten aktif (free tier tanpa disk persisten akan kehilangan data saat restart).

Contoh systemd unit (tanpa Docker):

```ini
[Unit]
Description=SpecLens dashboard
After=network.target

[Service]
WorkingDirectory=/path/ke/speclens
ExecStart=/usr/bin/node server.js
Environment=PORT=3000
Environment=SPECLENS_PUBLIC_URL=https://spec.example.com
Environment=SPECLENS_TRUST_PROXY=1
Environment=SPECLENS_DB=/var/lib/speclens/speclens.db
Restart=always
User=speclens

[Install]
WantedBy=multi-user.target
```

## Struktur Proyek

```
.
├── server.js              # HTTP server, routing API/auth, keamanan dasar
├── Dockerfile             # Image produksi Node 24 (multi-akun)
├── docker-compose.yml     # app + Caddy HTTPS otomatis + volume SQLite
├── Caddyfile              # Reverse proxy HTTPS untuk domain dari .env
├── .env.example           # Contoh konfigurasi deploy
├── src/
│   ├── db.js              # SQLite (users, sessions, devices per akun) + migrasi
│   ├── auth.js            # scrypt, token, cookie/sesi, validasi akun
│   ├── validate.js        # Validasi + normalisasi payload laporan (termasuk client)
│   ├── rate-limit.js      # Sliding-window rate limiter
│   ├── static.js          # Serving file statis yang aman
│   ├── agents.js          # Injeksi URL+token ke agent, one-liner, pemilihan alamat LAN mobile
│   └── qr.js              # Encoder QR sendiri (byte mode, EC M, versi 1-10)
├── public/
│   ├── index.html         # Dashboard (grid perangkat, modal Add Device 3 tab)
│   ├── device.html        # Halaman detail perangkat (termasuk Browser & Perangkat)
│   ├── login.html         # Halaman masuk / daftar akun
│   ├── mobile.html        # Agent mobile/PWA
│   ├── manifest.webmanifest
│   ├── sw.js              # Service worker (app shell offline)
│   └── assets/            # app.css, util.js, app.js, auth-client.js, login.js, device.js,
│                          # mobile.js, mobile-detect.js, ikon PWA, favicon
├── agent/
│   ├── speclens.sh        # Agent Linux / macOS
│   └── speclens.ps1       # Agent Windows PowerShell
├── test/
│   ├── validate.test.js   # Uji validasi payload + client
│   ├── auth.test.js       # Uji hash password, token, cookie
│   ├── db.test.js         # Uji migrasi database single-user lama
│   ├── api.test.js        # Uji akun, isolasi data, token, API, mobile, QR, IPv4, one-liner
│   ├── agents.test.js     # Uji pemilihan URL mobile LAN + token
│   ├── mobile-detect.test.js # Uji deteksi UA/UA-CH, UA dikurangi, format jaringan
│   └── qr.test.js         # Uji encoder QR vs matriks referensi
└── package.json           # Tanpa dependency eksternal
```

## Pengujian

```bash
npm test                   # 48 test (node --test)
bash -n agent/speclens.sh  # cek sintaks agent
```

Sudah diverifikasi juga secara nyata:
- **E2E agent terminal**: `curl /install.sh | bash` dan mode `--dry-run` terhadap server lokal (Linux Mint, 8 thread, 2 disk fisik, GPU NVIDIA, 15.946 MiB RAM).
- **QR encoder**: 80/80 matriks (versi 1–10, semua mask) cocok bit-per-bit dengan library referensi Python `qrcode`.
- **E2E agent mobile** (Firefox headless + UA Chrome Android): `/mobile` mendeteksi Android 14 / Pixel 8 / Chrome 146, menampilkan pratinjau jujur, service worker aktif dan meng-cache app shell, mengirim laporan tanpa `memory_mib`, lalu muncul di dashboard sebagai kartu Android dengan RAM “—”; laporan tetap valid tanpa menaikkan total RAM.
- **E2E UA dikurangi via HTTP** (reduced-UA check): dengan UA Chrome `Android 10; K`, halaman `/mobile` menampilkan `OS: Android`, `Model: Disamarkan browser (butuh HTTPS)`, nama default `HP Android`, dan catatan keterbatasan HTTP; laporan tersimpan dengan IPv4 yang diisi server, detail menjelaskan UA dikurangi dan bahwa `Linux armv8l` adalah kernel Android, tanpa overflow horizontal.
- **UI** (Firefox headless): kartu & statistik, pencarian, modal tiga tab (Linux/Windows/HP-Tablet), QR termuat, salin tautan, detail perangkat native & browser, **Copy Summary**, hapus perangkat, XSS hostname aman, tanpa overflow horizontal di desktop dan viewport sempit.
