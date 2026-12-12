# NadaBebas — Musik Tanpa Iklan 🎧

Web app (PWA) untuk dengerin musik **tanpa iklan, tanpa akun, tanpa install dari App Store**.
Bisa dipasang di Layar Utama iPhone seperti aplikasi biasa.

## Sumber musik (semua gratis & legal)
| Tab | Server | Isi |
|---|---|---|
| Beranda / Cari | **Audius** (`api.audius.co` + node lain, dipilih otomatis) | Jutaan lagu gratis dari musisi independen, diputar penuh |
| Radio | **Radio Browser** (`de1/de2/fi1/nl1/at1.api.radio-browser.info`) | 40.000+ radio live sedunia, termasuk radio Indonesia |
| Koleksi → Offline & Lagu di HP | Penyimpanan di HP (IndexedDB) | Lagu Audius yang kamu simpan offline (tombol ⬇ di pemutar), file MP3/M4A milikmu, atau video MP4/MOV (mis. potongan suara TikTok) |
| YT/Spotify | Player resmi YouTube, Spotify & TikTok + server pencarian di Supabase | Cari lagu YouTube/Spotify langsung, atau tekan **Tempel** untuk link YouTube/Spotify/TikTok/Audius |

### Fitur
- **Cari gabungan:** satu kotak cari menampilkan lagu Audius + radio, dan YouTube/Spotify kalau kuncinya sudah diisi. Kalau satu sumber gagal, sumber lain tetap tampil (ada tombol "Coba lagi" per bagian). Riwayat pencarian muncul sebagai tombol cepat.
- **Playlist sendiri** (Koleksi → Playlist): campur lagu Audius, offline, lagu di HP, dan radio. Urutkan dengan ↑, acak, ganti nama, hapus. Tambah lagu lewat tombol **＋ Playlist** di pemutar.
- **Simpan offline satu playlist** (⬇ Simpan offline) + info sisa penyimpanan HP.
- **Sleep timer** di pemutar: 15/30/45/60/90 menit atau "saat lagu ini selesai".
- **Lanjutkan terakhir:** buka aplikasi → lagu terakhir siap diputar dari posisi terakhir. **Riwayat** ada di Koleksi.
- **Supabase tidak tertidur:** GitHub Actions (`.github/workflows/keepalive.yml`) mem-ping database setiap 3 hari.
  Catatan: GitHub mematikan jadwal otomatis kalau repo 60 hari tanpa perubahan; aktifkan lagi di tab **Actions**.

### Tombol Tempel
Salin link dari aplikasi mana pun, buka NadaBebas → tab YT/Spotify → tekan **Tempel**:
- **YouTube / Spotify / TikTok** → langsung diputar lewat player resmi masing-masing, bisa **＋ Simpan**.
- **Audius** (`audius.co/...`) → diputar penuh dan bisa disimpan **offline** (⬇).

### Batasan (dari YouTube/Spotify/TikTok & iPhone, bukan dari aplikasi ini)
- Lagu YouTube/Spotify/TikTok **tidak bisa disimpan offline**; itu dilarang oleh aturan mereka (Spotify juga dikunci DRM).
  Yang bisa offline: lagu Audius (⬇) dan file milikmu sendiri.
- **YouTube:** iklan kadang muncul. Beberapa video musik tidak bisa diputar di luar YouTube karena dimatikan pemiliknya.
- **Spotify:** di dalam aplikasi ini hanya **30 detik**. Tekan **Buka app** untuk memutar penuh di aplikasi Spotify.
- **TikTok:** tidak ada pencarian untuk aplikasi lain, jadi cukup tempel link. Kalau videonya tidak mau main, tekan **Buka app**.
- iOS **menghentikan** player YouTube/Spotify/TikTok saat layar dikunci. Untuk dengar dengan layar terkunci, pakai Audius, Radio, atau Offline.

## Server pribadi di Supabase (sudah dibuat)
- Project: **nadabebas** (paket Free, $0, server Singapura), fungsi: `search`.
- Fungsinya: mencari di YouTube & Spotify, dan membuka link pendek TikTok. Kunci rahasia disimpan di Supabase, bukan di HP.
- Kode fungsinya ada di `supabase/functions/search/index.ts`.

### Aktifkan pencarian (sekali saja)
Buka https://supabase.com/dashboard → project **nadabebas** → **Edge Functions → Secrets** → tambahkan:

| Nama | Isi | Cara dapat |
|---|---|---|
| `YT_API_KEY` | API key YouTube | https://console.cloud.google.com → buat project → **APIs & Services → Library** → aktifkan **YouTube Data API v3** → **Credentials → Create credentials → API key** |
| `SPOTIFY_CLIENT_ID` | Client ID | https://developer.spotify.com/dashboard → **Create app** (Redirect URI isi `https://localhost`, centang **Web API**) → **Settings** |
| `SPOTIFY_CLIENT_SECRET` | Client Secret | di halaman Settings yang sama → **View client secret** |

Setelah disimpan, buka ulang aplikasinya. Kolom pencarian YouTube/Spotify langsung aktif.
Kuota gratis YouTube ±100 pencarian/hari (hasil yang sama disimpan 10 menit supaya hemat).

> Catatan: project Supabase Free akan **dijeda** kalau 7 hari tidak dipakai. Aktifkan lagi dengan tombol **Restore** di dashboard.

**Nama file jadi judul:** `Artis - Judul.mp3` otomatis terbaca sebagai artis dan judul.

Kalau satu server mati, aplikasi otomatis pindah ke server berikutnya. Bisa juga dipilih manual lewat ⚙️.

## Taruh online GRATIS (pilih salah satu)

### A. GitHub Pages (disarankan)
1. Buat akun di github.com → **New repository** → nama misalnya `nadabebas` → **Public** → Create.
2. Klik **uploading an existing file** → seret SEMUA isi folder ini (index.html, app.js, style.css, sw.js, manifest.webmanifest, folder `icons`, `.nojekyll`) → **Commit changes**.
3. Buka **Settings → Pages** → Source: **Deploy from a branch** → Branch: `main` / `(root)` → **Save**.
4. Tunggu ±1 menit. Alamatnya: `https://USERNAME.github.io/nadabebas/`

### B. Netlify Drop (paling cepat, tanpa GitHub)
Buka https://app.netlify.com/drop → seret folder `nadabebas` → langsung dapat link `https://xxxx.netlify.app`.

### C. Cloudflare Pages / Vercel
Hubungkan repo GitHub tadi → framework: **None**, build command: kosong, output folder: `/`.

> Harus pakai **https** (semua opsi di atas sudah https). Tidak perlu VPS — ini situs statis.

## Pasang di iPhone (tanpa download dari App Store)
1. Buka link-nya di **Safari**.
2. Tekan tombol **Bagikan** (kotak dengan panah ke atas).
3. Pilih **Tambah ke Layar Utama** → **Tambah**.
4. Buka dari ikon NadaBebas di Layar Utama — tampil layar penuh seperti aplikasi.

Tips:
- Musik tetap jalan saat layar dikunci; kontrol muncul di layar kunci & Control Center.
- Radio: biarkan "Hanya radio HTTPS" aktif — iPhone memblokir stream http biasa.
- Lagu di HP tersimpan di aplikasi ini saja. iOS bisa menghapusnya kalau penyimpanan penuh atau aplikasi lama tidak dibuka.

## Coba di komputer
```
python -m http.server 8765
```
lalu buka http://localhost:8765
