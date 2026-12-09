# Changelog

Semua perubahan penting pada Abux dicatat di sini.

## 1.6.1 (keamanan)

Hasil tinjauan keamanan manual:
- **Impor cadangan lebih aman:** berkas cadangan dari pihak lain tidak lagi bisa mengubah sumber pembaruan aplikasi (`updateRepo`, `updateAutoCheck` tidak ikut diekspor/diimpor), snippet impor tidak pernah `autoRun`, known host hanya diterima untuk host yang ikut diimpor, dan Abux memperingatkan bila ada host dengan "perintah awal".
- **Key CI/CD** dipasang di `authorized_keys` dengan batasan `no-port-forwarding,no-agent-forwarding,no-X11-forwarding`.
- **SQL:** komentar eksekusi MySQL/MariaDB (`/*! ... */`) tidak lagi lolos dari mode hanya-baca, konfirmasi perintah berbahaya, maupun pemblokiran impor (GRANT, DROP DATABASE, INTO OUTFILE, dst.).
- **Electron:** panggilan IPC hanya diterima dari halaman aplikasi sendiri, pemeriksaan izin perangkat ditolak, dan paket dibangun dengan fuse yang mematikan `RunAsNode`, `NODE_OPTIONS`, dan `--inspect`.
- Validasi nama repositori pembaruan menolak segmen `.` dan `..`; folder cadangan database dibuat dengan izin 700.

## 1.6.0

- **Server demo**: tombol "Coba server demo" (layar awal / daftar host kosong) membuat host latihan yang login otomatis. Server SSH mini berjalan hanya di 127.0.0.1 dan **tidak menjalankan perintah sungguhan**: terminal mendukung perintah dasar (`ls`, `cat`, `cd`, `mkdir`, `touch`, `rm`, `echo`, `uptime`, `free`, `df`, ...) dan tab Berkas (SFTP) bekerja pada folder khusus aplikasi yang terkurung. Fitur yang butuh Linux sungguhan (dashboard, Docker, layanan, cron) belum tersedia di demo.
- Perbaikan: pembuatan key uji/SSH diulang bila hasil tidak terbaca (tes flaky), paket .deb mendapat email penulis.

## 1.5.0

- **Pembaruan dalam aplikasi**: Pengaturan → Pembaruan memeriksa rilis GitHub (otomatis harian bila diaktifkan), mengunduh installer sesuai sistem operasi, dan memverifikasi SHA-256 sebelum tombol buka aktif. URL dibatasi ke aset rilis repo, ukuran dibatasi, unduhan bisa dibatalkan, dan berkas yang checksum-nya tidak cocok dihapus. Installer dibuka manual (tidak ada pemasangan senyap).
- **Workflow Release** baru: build macOS, Windows, dan Linux, membuat `SHA256SUMS.txt`, lalu menyiapkan rilis **draft** untuk Anda periksa dulu.
- Cadangan DB → **Pulihkan…**: periksa isi berkas lalu pulihkan ke database baru (default, aman) atau timpa database asli dengan konfirmasi mengetik nama; butuh koneksi tidak hanya-baca.
- Server → tab **Terowongan**: aturan port-forward lokal tersimpan per server (127.0.0.1 saja), mulai/hentikan, deteksi port bentrok, berhenti otomatis saat sesi putus.
- Bantuan: topik Terowongan port, bagian Memulihkan pada Cadangan database.

## 1.4.0

- Server → tab **Cadangan DB**: ekspor database terjadwal (per jam/harian/mingguan) ke folder di komputer Anda lewat terowongan SSH, dengan verifikasi berkas (gzip utuh + penanda akhir), pembersihan cadangan lama (simpan N terakhir), jadwal terlewat dijalankan satu kali saat Abux dibuka, dan notifikasi bila selesai atau gagal. Berjalan di latar belakang tanpa dialog; hanya ke host yang host key-nya sudah dikenal.
- Server → tab **Jadwal**: editor crontab pengguna dengan terjemahan jadwal ke bahasa biasa, waktu jalan berikutnya menurut jam server, nonaktifkan tanpa menghapus, komentar dan variabel dipertahankan, cadangan otomatis sebelum simpan, dan deteksi perubahan oleh orang lain.
- Server → tab **Layanan**: daftar service systemd (yang gagal di atas), start/stop/restart, aktifkan/nonaktifkan saat boot, status dan log `journalctl`; service penting (SSH, jaringan, systemd-*) dilindungi agar tidak terkunci keluar.
- **Dashboard semua server**: satu layar kesehatan semua host (CPU, RAM, disk, beban, uptime, pembaruan tertunda, service gagal) dengan status Sehat/Perhatian/Kritis, pemeriksaan hanya-baca paralel, dan penyegaran otomatis tiap 5 menit.
- Bantuan: topik baru Cadangan database terjadwal, Jadwal (cron), Layanan (systemd), Dashboard semua server.
- Internal: koneksi latar belakang (`knownOnly`) tidak pernah memunculkan dialog host key; sesi database khusus (`dedicated`) tidak berbagi dengan UI.

## 1.3.0

- Server → tab **Sinkron**: sinkronisasi folder lokal ⇄ server (satu arah/dua arah) dengan pratinjau aksi, pengecualian, profil, penghapusan hanya bila diminta, unggah atomik, dan pembatalan.
- Server → tab **Rilis**: deploy ke folder rilis berversi (`releases/`, `shared/`, symlink `current` atomik), rollback satu klik, build gagal tidak menyentuh rilis aktif, rollback otomatis bila perintah setelah aktif gagal, pemangkasan rilis lama.
- Server → tab **.env**: tabel variabel dengan nilai rahasia disamarkan, cadangan otomatis (izin 600, 10 terakhir) dan pemulihan, deteksi konflik, peringatan izin, cek terhadap `.env.example`, perintah setelah simpan.
- Server → tab **Keamanan**: pemindai hanya-baca (SSH, port, firewall, pembaruan, akun, log login gagal, izin berkas) dengan skor, saran perbaikan, dan laporan Markdown.
- **Notifikasi desktop** untuk deploy, rilis/rollback, sinkron, pemindaian, database, dan koneksi terputus (pengaturan per kategori, bawaan hanya saat jendela tidak aktif).
- Bantuan: topik baru Sinkronisasi folder, Rilis & rollback, Pengelola .env, Pemindai keamanan, Notifikasi.

## 1.2.0

- Database: **Ekspor DB** (struktur + data, pilih tabel, opsional .gz, snapshot konsisten, aman di koneksi hanya-baca) dan **Impor SQL** (pratinjau berkas, konfirmasi, progres, batal; perintah GRANT/USER/DROP DATABASE diblokir) untuk pindah atau ganti server.

## 1.1.0

- Deploy otomatis saat `git push` lewat GitHub Actions (tes dulu, lalu deploy via SSH; kunci CI khusus, host key dipin, secret terenkripsi).
- Panel Server: monitor CPU/RAM/disk/beban + proses, Docker (container, compose, log langsung), penampil log Laravel/Nginx/sistem dengan filter level dan pencarian.
- Editor berkas SFTP dengan deteksi konflik.
- Panel Redis (SCAN, nilai per tipe, konsol, mode hanya baca).
- Cadangan/impor pengaturan (opsional terenkripsi) dan pemeriksa pembaruan rilis GitHub.
- Izin GitHub `workflow` ditambahkan; login ulang diperlukan untuk fitur deploy otomatis.

## 1.0.0

Rilis pertama oleh ABUL MAHASIN.

- Terminal bertab dengan salin/tempel, pencarian, dan tema.
- Manajer host: uji koneksi, grup, warna tab, jump host, verifikasi host key.
- Vault SSH key (Ed25519/RSA), impor key, pasang public key ke server.
- SFTP: jelajah, unggah, unduh, buat folder, ganti nama, hapus.
- Integrasi GitHub (Device Flow): repo, clone, SSH key akun, deploy key.
- Deploy: pipeline, template Laravel / Node + PM2 / Docker Compose, progres beranimasi, batal, riwayat, rollback.
- Database MySQL/MariaDB lewat terowongan SSH: penjelajah tabel, edit data, struktur, editor SQL, ekspor, mode hanya baca.
- Menu Bantuan dengan tutorial lengkap (F1).
- Installer macOS, CI GitHub Actions, workflow rilis otomatis.
