# Keamanan Abux

## Yang sudah dijaga
- Electron: `contextIsolation`, `sandbox`, tanpa `nodeIntegration`, CSP ketat (`connect-src 'none'`), navigasi diblokir, `openExternal` hanya `https:`, izin perangkat ditolak.
- Renderer tidak memakai `innerHTML` untuk data pengguna; jalur berkas lokal hanya lewat dialog sistem.
- Rahasia (password, private key, token GitHub) dienkripsi dengan `safeStorage` OS; tidak ikut ke cadangan; berkas data berizin 600.
- Host key diverifikasi (tanya saat pertama, tolak bila berubah); sesi latar belakang tidak pernah menerima host key baru.
- Perintah jarak jauh selalu dikutip (`shq`), nama unit/container/path divalidasi; password database tidak pernah di baris perintah.
- Updater: URL harus aset rilis repositori, nama berkas divalidasi, SHA-256 diverifikasi, ukuran dibatasi.
- Server demo hanya di 127.0.0.1, tidak menjalankan perintah sungguhan, berkas terkurung.

## Batasan yang perlu diketahui
- Aplikasi belum ditandatangani Apple/Microsoft. SHA-256 dari rilis yang sama hanya melindungi dari unduhan rusak, bukan dari akun GitHub yang diambil alih.
- Perintah awal host, pipeline deploy, dan crontab sengaja menjalankan perintah milik Anda; jangan impor cadangan dari sumber yang tidak dipercaya.
- Bila `safeStorage` lemah di Linux (`basic_text`), pasang gnome-keyring atau kwallet.

## Melapor
Buka Issue privat atau hubungi pengembang. Jangan sertakan IP, password, atau kunci.
