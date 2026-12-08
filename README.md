<p align="center">
  <img src="build/icon.png" alt="Abux Logo" width="120" />
</p>

<h1 align="center">Abux</h1>

<p align="center">
  <strong>Satu aplikasi untuk mengelola server Anda sendiri.</strong><br/>
  Terminal, SFTP, database, deploy, rollback, <code>.env</code>, dan pemindai keamanan, tanpa berpindah-pindah aplikasi.
</p>

<p align="center">
  <a href="https://github.com/abulmahasin/abux/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/abulmahasin/abux/actions/workflows/ci.yml/badge.svg" /></a>
  <img alt="Versi" src="https://img.shields.io/badge/versi-1.6.0-2563eb" />
  <a href="LICENSE"><img alt="Lisensi MIT" src="https://img.shields.io/badge/lisensi-MIT-22c55e" /></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-64748b" />
  <img alt="Dibangun dengan Electron" src="https://img.shields.io/badge/Electron-ssh2%20%C2%B7%20xterm.js-475569" />
</p>

<p align="center">
  <a href="#kenapa-abux">Kenapa Abux</a> ·
  <a href="#fitur-unggulan">Fitur unggulan</a> ·
  <a href="#semua-fitur">Semua fitur</a> ·
  <a href="#keamanan-dan-privasi">Keamanan</a> ·
  <a href="#mulai-cepat">Mulai cepat</a> ·
  <a href="#unduh-dan-pasang">Unduh</a>
</p>

---

## Kenapa Abux

Mengelola satu server saja biasanya butuh empat alat: terminal untuk SSH, aplikasi SFTP untuk berkas, klien database yang harus membuka port ke internet, dan skrip deploy yang ditulis sendiri. Setiap alat punya login, kebiasaan, dan celahnya masing-masing.

Abux menyatukan semuanya dalam satu aplikasi desktop yang dibuat untuk **pengembang yang mengurus servernya sendiri** (VPS, server kantor, server yayasan, server klien):

| Masalah sehari-hari | Cara Abux menanganinya |
| --- | --- |
| Deploy berisiko, kalau gagal produksi ikut mati | Rilis berversi dengan symlink atomik: build gagal **tidak menyentuh** versi yang berjalan, rollback satu klik |
| Pindah server, database harus dipindah juga | **Ekspor/impor seluruh database** lewat terowongan SSH, tanpa `mysqldump` di server |
| Edit `.env` lewat `nano`, salah ketik, tidak ada cadangan | Pengelola `.env`: nilai rahasia disamarkan, **cadangan otomatis** tiap simpan |
| Port database terbuka demi bisa diakses | Database dan Redis diakses lewat **terowongan SSH**; port tidak perlu dibuka |
| Tidak tahu server sudah aman atau belum | **Pemindai keamanan** hanya-baca dengan skor dan saran perbaikan |
| Lupa mencadangkan database sampai data hilang | **Cadangan terjadwal** ke komputer Anda, diverifikasi dan dirapikan otomatis |
| Server banyak, harus dicek satu per satu | **Dashboard** kesehatan semua server dalam satu layar |
| Pekerjaan panjang, harus menatap layar | **Notifikasi desktop** saat deploy, sinkron, atau ekspor selesai |

Semua rahasia (password, private key, token) disimpan terenkripsi oleh sistem operasi dan **tidak pernah dikirim ke lapisan antarmuka**. Tidak ada akun Abux, tidak ada telemetri.

## Fitur unggulan

### Rilis berversi dan rollback satu klik

Setiap deploy dibuat di folder rilis baru, lalu symlink `current` dipindah secara atomik. Bila build atau pemeriksaan setelah deploy gagal, Abux **otomatis kembali** ke versi sebelumnya. Mau mundur ke versi kemarin? Klik **Aktifkan (rollback)**; selesai dalam hitungan detik tanpa build ulang.

<p align="center"><img src="docs/screenshots/rilis-rollback.png" alt="Rilis berversi dan rollback" width="860" /></p>

### Sinkronisasi folder dengan pratinjau

Bandingkan folder lokal dan server, lihat **persis apa yang akan terjadi** (unggah, unduh, hapus), baru jalankan. Satu arah atau dua arah, dengan pola pengecualian seperti `.gitignore`. Penghapusan hanya terjadi bila Anda mencentangnya, dan berkas dikirim secara atomik sehingga berkas setengah jadi tidak pernah menggantikan yang asli.

<p align="center"><img src="docs/screenshots/sinkron.png" alt="Sinkronisasi folder dengan pratinjau" width="860" /></p>

### Pengelola `.env` yang tidak membuat Anda cemas

Variabel tampil sebagai tabel, nilai `PASSWORD`, `KEY`, `TOKEN`, dan `SECRET` disamarkan. Setiap simpan membuat cadangan lebih dulu, perubahan orang lain tidak akan tertimpa diam-diam, dan variabel yang ada di `.env.example` tetapi hilang dari `.env` langsung ditandai. Berkas yang terlalu terbuka bisa diperbaiki izinnya dengan satu klik.

<p align="center"><img src="docs/screenshots/env.png" alt="Pengelola .env" width="860" /></p>

### Pemindai keamanan server

Satu klik memeriksa konfigurasi SSH, port yang terbuka, firewall, pembaruan tertunda, akun berisiko, percobaan login gagal, dan izin berkas web. **Hanya membaca**, tidak ada yang dipasang atau diubah. Hasilnya skor, temuan terurut dari yang terparah dengan saran perbaikan, dan laporan Markdown untuk diarsipkan.

<p align="center"><img src="docs/screenshots/keamanan.png" alt="Pemindai keamanan" width="860" /></p>

### Dashboard semua server

Satu layar berisi kesehatan setiap host: CPU, RAM, disk, beban, uptime, pembaruan tertunda, dan service yang gagal. Kartu bermasalah naik ke paling atas, dan klik kartu langsung membuka panel server itu. Pemeriksaan hanya-baca, berjalan paralel di latar belakang, dan menyegarkan diri tiap 5 menit.

<p align="center"><img src="docs/screenshots/dashboard.png" alt="Dashboard semua server" width="860" /></p>

### Cadangan database terjadwal

Atur sekali (harian, mingguan, atau per jam) dan Abux mengekspor database ke folder di komputer Anda lewat terowongan SSH. Setiap cadangan **diverifikasi** (berkas gzip dibaca sampai habis dan harus berakhir dengan penanda selesai), cadangan lama dipangkas, jadwal yang terlewat dijalankan saat Abux dibuka lagi, dan Anda mendapat notifikasi desktop bila selesai atau gagal. Cadangan berjalan selama Abux terbuka.

### Jadwal cron dan layanan, tanpa menghafal sintaks

Editor crontab menerjemahkan `0 2 * * 1-5` menjadi "Senin–Jumat pukul 02:00" dan menampilkan waktu jalan berikutnya menurut jam server. Komentar dan variabel Anda dipertahankan, crontab dicadangkan sebelum diubah, dan perubahan orang lain tidak tertimpa. Tab Layanan menampilkan service systemd (yang gagal di paling atas) lengkap dengan start, stop, restart, dan log; service penting seperti SSH dilindungi agar Anda tidak terkunci keluar.

### Pindah server tanpa drama

Ekspor seluruh database (struktur, data, view, foreign key) ke berkas `.sql` atau `.sql.gz`, lalu impor di server baru dengan pratinjau, progres, dan konfirmasi. Semuanya lewat terowongan SSH, jadi `mysqldump` tidak perlu terpasang di server. Dipadukan dengan sinkronisasi folder dan rilis berversi, pindah server menjadi alur yang jelas, bukan operasi nekat.

## Semua fitur

**Terminal dan koneksi**
- Terminal bertab (xterm.js): 256 warna, scrollback, pencarian teks, tautan bisa diklik
- Salin dan tempel yang benar di Windows, Linux, dan macOS; konfirmasi saat menempel teks multi-baris
- Manajer host: **Uji koneksi** sebelum menyimpan, grup, warna tab (merah untuk produksi), duplikat, perintah awal, jump host (ProxyJump)
- Autentikasi password, SSH key (dengan passphrase), dan SSH agent
- Vault SSH key: buat Ed25519/RSA, impor key lama, pasang public key ke server dengan satu klik
- Snippet perintah favorit, kirim ke terminal dengan satu klik

**Berkas**
- SFTP: jelajah, unggah, unduh, buat folder, ganti nama, hapus
- Editor berkas teks langsung di server, dengan deteksi konflik
- Sinkronisasi folder lokal ⇄ server (lihat di atas)

**Deploy**
- Pipeline per host dengan template Laravel, Node + PM2, dan Docker Compose; progres langkah demi langkah, log langsung, batal kapan saja, riwayat run, rollback ke versi git sebelumnya
- Host produksi (berwarna merah) meminta Anda mengetik nama host sebelum deploy
- **Deploy otomatis saat `git push`**: Abux membuat workflow GitHub Actions (tes dulu, deploy lewat SSH bila lulus), membuat kunci CI khusus, dan menyimpan secret terenkripsi di GitHub; host key server dipin
- Rilis berversi dan rollback (lihat di atas)

**Database dan cache**
- MySQL/MariaDB lewat terowongan SSH: penjelajah tabel, edit data langsung di grid, struktur tabel, editor SQL dengan riwayat, ekspor hasil CSV/JSON
- Ekspor dan impor seluruh database; mode **hanya baca** per koneksi; konfirmasi untuk `DELETE`/`UPDATE` tanpa `WHERE`
- Redis: jelajah key (SCAN), nilai per tipe, konsol, mode hanya baca, perintah berbahaya diblokir

**Server**
- Monitor CPU, RAM, disk, beban dengan grafik dan daftar proses
- Docker: daftar container, start/stop/restart, log langsung, `docker compose` per proyek
- Penampil log Laravel, Nginx, syslog, dan journalctl dengan pencarian, filter level, dan mode live
- Pengelola `.env` dan pemindai keamanan (lihat di atas)
- **Server demo** untuk belajar tanpa server sungguhan (terminal dan berkas, aman)
- **Pembaruan dalam aplikasi**: Pengaturan → Pembaruan memeriksa rilis GitHub, mengunduh installer dan memverifikasi SHA-256 sebelum bisa dibuka
- **Pulihkan cadangan database** (default ke database baru) dan **Terowongan port** (port-forward lokal per server)
- **Jadwal (cron)** dan **Layanan (systemd)**: editor crontab dengan deskripsi bahasa biasa; start/stop/restart/enable service, status, dan log
- **Dashboard semua server** dan **cadangan database terjadwal** (lihat di atas)

**GitHub**
- Login Device Flow (tanpa menyimpan password), daftar repo, `git clone` ke terminal aktif, tambah SSH key akun, deploy key per repo

**Kenyamanan**
- Notifikasi desktop per kategori (deploy, rilis, sinkron, pemindaian, database, koneksi terputus), bawaan hanya muncul saat jendela tidak aktif
- Bantuan lengkap di dalam aplikasi dengan contoh dan pencarian (tombol `F1`), berbahasa Indonesia
- Cadangan dan impor pengaturan (opsional dienkripsi passphrase, tanpa rahasia)
- Cek pembaruan dari rilis GitHub

## Keamanan dan privasi

Abux dirancang agar aman secara bawaan, bukan sebagai tambahan:

- **Rahasia terenkripsi oleh OS**: password, private key, passphrase, dan token GitHub disimpan lewat Keychain (macOS), DPAPI (Windows), atau libsecret (Linux) dengan `safeStorage`. Bila penyimpanan aman tidak tersedia, Abux menolak menyimpan rahasia dan meminta Anda memasukkannya tiap koneksi.
- **Antarmuka terisolasi**: `contextIsolation`, `sandbox`, dan Content Security Policy ketat. Lapisan antarmuka tidak punya akses jaringan dan **tidak pernah menerima rahasia**.
- **Verifikasi host key (TOFU)** dengan **peringatan keras bila host key berubah**; tidak ada `StrictHostKeyChecking=no`.
- **Tanpa telemetri, tanpa akun**: koneksi keluar hanya ke server Anda, ke GitHub bila Anda login, dan ke GitHub Releases bila Anda menekan "Periksa pembaruan".
- **Pengaman operasi berbahaya**: pratinjau sebelum sinkron, konfirmasi dengan mengetik nama saat menimpa data, perintah destruktif database diblokir pada impor, penghapusan hanya bila dicentang.
- **Teruji**: lebih dari 110 tes otomatis, termasuk uji pada database MariaDB dan server SSH sungguhan, dengan git sungguhan untuk rilis dan rollback.

Menemukan celah? Lihat [SECURITY.md](SECURITY.md).

## Mulai cepat

```bash
git clone https://github.com/abulmahasin/abux.git
cd abux
npm install
npm start
```

Butuh Node.js 18+. Setelah terbuka, tekan `F1` untuk tutorial lima langkah pertama.

1. Tambah host (isi alamat, port, user) lalu klik **Uji koneksi** untuk memastikan semuanya benar sebelum disimpan.
2. Buat SSH key di panel **SSH Keys**, pasang ke server dengan satu klik, lalu pindahkan autentikasi host ke key.
3. Buka panel **Server** untuk Monitor, Docker, Log, Sinkron, Rilis, `.env`, dan Keamanan.
4. Buka panel **Database** untuk menjelajah, mengedit, mengekspor, dan mengimpor.
5. Siapkan pipeline di panel **Deploy**, atau pakai **Rilis** untuk deploy dengan rollback instan.

## Unduh dan pasang

Installer tersedia di halaman [Releases](https://github.com/abulmahasin/abux/releases) bila rilis sudah dipublikasikan. Untuk membuatnya sendiri:

```bash
./scripts/build-mac.sh   # macOS: .dmg + .zip sesuai chip Anda (Apple Silicon / Intel)
npm run dist:win         # Windows: .exe (NSIS)
npm run dist:linux       # Linux: AppImage + deb
```

Hasil ada di folder `dist/`. `.dmg` hanya bisa dibuat di macOS. Rilis otomatis: push tag `v*` dan workflow **Release** mengunggah installer macOS, Windows, dan Linux ke GitHub Releases.

| Platform | Format | Catatan |
| --- | --- | --- |
| macOS | `.dmg`, `.zip` (Apple Silicon dan Intel) | Belum ditandatangani Apple, lihat langkah membuka di bawah |
| Windows | `.exe` (NSIS) | Rahasia disimpan dengan DPAPI |
| Linux | AppImage, `.deb` | Disarankan memasang gnome-keyring atau kwallet |

Pengembangan dan pengujian dilakukan terutama di Linux; build macOS dan Windows dibuat lewat GitHub Actions.

<details>
<summary><strong>Membuka di macOS (aplikasi belum ditandatangani Apple)</strong></summary>

Karena belum memakai Apple Developer ID, macOS akan menolak saat pertama dibuka. Seret Abux ke **Applications**, klik kanan → **Open** → **Open**. Atau lewat Terminal:

```bash
xattr -cr /Applications/Abux.app
```

Jika muncul **"Abux is damaged and can't be opened"** (Apple Silicon, file diunduh lewat browser): aplikasinya tidak rusak. Klik **Cancel** (bukan Move to Trash), jalankan perintah `xattr` di atas, lalu buka lagi. Bila masih muncul: `codesign --force --deep --sign - /Applications/Abux.app`.
</details>

<details>
<summary><strong>Menyiapkan login GitHub</strong></summary>

1. Buka https://github.com/settings/developers, lalu **New OAuth App**.
2. Isi nama bebas dan Homepage URL bebas. Callback URL boleh `http://localhost`.
3. Setelah dibuat, centang **Enable Device Flow**.
4. Salin **Client ID** (bukan secret) ke panel GitHub di Abux, lalu klik **Masuk dengan GitHub**.
5. Masukkan kode yang tampil di halaman GitHub yang terbuka.

Scope yang diminta: `repo`, `read:user`, `admin:public_key`, `workflow` (untuk membuat berkas workflow deploy otomatis).
</details>

<details>
<summary><strong>Alur umum: dari GitHub ke server</strong></summary>

1. Panel **SSH Keys** → buat key baru.
2. Sambungkan ke server, klik ikon unggah pada key untuk memasangnya ke `authorized_keys`, lalu ubah autentikasi host menjadi **SSH Key**.
3. Untuk repo privat: panel **GitHub** → ikon kunci pada repo → **Tambah deploy key**. Key yang sama bisa dipakai di server.
4. Ikon terminal pada repo mengetik `git clone git@github.com:...` di sesi aktif.
</details>

<details>
<summary><strong>Catatan Linux</strong></summary>

Tanpa keyring (gnome-keyring / kwallet), Electron hanya menyamarkan rahasia, bukan mengenkripsinya. Abux menampilkan peringatan di sidebar dan, bila penyimpanan aman benar-benar tidak tersedia, menolak menyimpan rahasia (Anda diminta memasukkan password setiap koneksi).
</details>

## Untuk pengembang

```bash
npm run check   # sintaks semua berkas JS
npm test        # e2e + database + server + fitur + operasi
```

Tes berjalan terhadap server SSH tiruan dan, bila tersedia di mesin, MariaDB/MySQL, Redis, dan git sungguhan: vault, TOFU host key, autentikasi, shell, exec, SFTP, jump host, mesin deploy (sukses, gagal, batal, timeout, rollback), ekspor/impor database, sinkron folder, rilis dan rollback, pengelola `.env`, pemindai keamanan, dan notifikasi.

```
src/main/        proses utama: store (vault), keys, ssh-manager, github, deploy, db-manager, db-dump,
                 redis-*, server-tools, workflow, ci-setup, backup, updater, sync, releases,
                 env-manager, security-scan, notify, db-backup, cron-manager, services, fleet, IPC
src/preload.js   jembatan terbatas ke renderer
src/renderer/    antarmuka (index.html, styles.css, ui.js, app.js, deploy.js, db.js, dbdump.js, server.js,
                 syncpanel.js, release.js, envpanel.js, secscan.js, backups.js, cronpanel.js, servicespanel.js, fleet.js, redis.js, editor.js, cicd.js,
                 logview.js, help.js, help-content.js)
src/shared/      kode yang dipakai main dan renderer (env-util.js, cron-util.js)
test/            e2e.js, db.js, server.js, features.js, ops.js
docs/            tangkapan layar
build/           ikon aplikasi
scripts/         build-mac.sh, check.js
.github/         CI, release, Dependabot, template issue/PR
```

## Rencana

Ide yang sedang dipertimbangkan: firewall (ufw) dan SSL (Let's Encrypt), perintah massal ke banyak server, serta dukungan PostgreSQL. Punya usul? Buka [issue](https://github.com/abulmahasin/abux/issues).

## Kontribusi dan lisensi

Kontribusi disambut; baca [CONTRIBUTING.md](CONTRIBUTING.md) dan [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Dikembangkan oleh **ABUL MAHASIN**. Dirilis dengan lisensi [MIT](LICENSE), Copyright (c) 2026 Abul Mahasin.
