// NadaBebas — server pencarian YouTube & Spotify (Supabase Edge Function).
// Kunci API disimpan sebagai "secret" di Supabase, jadi tidak terlihat di HP / browser.
//   YT_API_KEY             = API key YouTube Data API v3
//   SPOTIFY_CLIENT_ID      = Client ID aplikasi Spotify for Developers
//   SPOTIFY_CLIENT_SECRET  = Client Secret aplikasi tersebut
// Pemakaian: GET /functions/v1/search?svc=yt|sp&q=kata+kunci
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

const json = (body: unknown, status = 200, cacheSec = 0) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      ...(cacheSec ? { "Cache-Control": `public, max-age=${cacheSec}` } : {}),
    },
  });

// Cache sederhana di memori (hemat kuota API)
const cache = new Map<string, { at: number; data: unknown }>();
const CACHE_MS = 10 * 60 * 1000;

let spToken: { value: string; exp: number } | null = null;
async function spotifyToken(): Promise<string> {
  if (spToken && spToken.exp > Date.now() + 30_000) return spToken.value;
  const id = Deno.env.get("SPOTIFY_CLIENT_ID");
  const secret = Deno.env.get("SPOTIFY_CLIENT_SECRET");
  if (!id || !secret) throw new HttpError(503, "Spotify belum diatur (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET).");
  const r = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + btoa(`${id}:${secret}`),
    },
    body: "grant_type=client_credentials",
  });
  if (!r.ok) throw new HttpError(502, "Login ke Spotify gagal. Cek Client ID/Secret.");
  const d = await r.json();
  spToken = { value: d.access_token, exp: Date.now() + d.expires_in * 1000 };
  return spToken.value;
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function searchYouTube(q: string) {
  const key = Deno.env.get("YT_API_KEY");
  if (!key) throw new HttpError(503, "YouTube belum diatur (YT_API_KEY).");
  const url = "https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true" +
    `&maxResults=25&q=${encodeURIComponent(q)}&key=${encodeURIComponent(key)}`;
  const r = await fetch(url);
  if (!r.ok) throw new HttpError(502, r.status === 403 ? "Kuota YouTube harian habis atau key salah." : "YouTube error " + r.status);
  const d = await r.json();
  return (d.items ?? []).map((it: any) => ({
    id: it.id.videoId,
    title: it.snippet.title,
    artist: it.snippet.channelTitle,
    art: it.snippet.thumbnails?.medium?.url ?? "",
  }));
}

async function searchSpotify(q: string) {
  const token = await spotifyToken();
  const r = await fetch(
    `https://api.spotify.com/v1/search?type=track&limit=25&market=ID&q=${encodeURIComponent(q)}`,
    { headers: { Authorization: "Bearer " + token } },
  );
  if (r.status === 401) { spToken = null; throw new HttpError(502, "Token Spotify kedaluwarsa, coba lagi."); }
  if (!r.ok) throw new HttpError(502, "Spotify error " + r.status);
  const d = await r.json();
  return (d.tracks?.items ?? []).map((t: any) => ({
    id: t.id,
    title: t.name,
    artist: (t.artists ?? []).map((a: any) => a.name).join(", "),
    art: t.album?.images?.[1]?.url ?? t.album?.images?.[0]?.url ?? "",
    duration: Math.round((t.duration_ms ?? 0) / 1000),
  }));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const u = new URL(req.url);
  const svc = u.searchParams.get("svc");
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, 120);

  if (svc === "status") {
    return json({
      yt: !!Deno.env.get("YT_API_KEY"),
      sp: !!(Deno.env.get("SPOTIFY_CLIENT_ID") && Deno.env.get("SPOTIFY_CLIENT_SECRET")),
    });
  }
  // Buka link pendek TikTok (vm./vt.tiktok.com) → link asli. Hanya domain TikTok yang diizinkan.
  if (svc === "resolve") {
    let target: URL;
    try { target = new URL((u.searchParams.get("q") ?? "").trim()); } catch { return json({ error: "Link tidak valid." }, 400); }
    if (target.protocol !== "https:" || !/^(vm|vt|www)\.tiktok\.com$/.test(target.hostname)) {
      return json({ error: "Hanya link TikTok." }, 400);
    }
    let url = target.href;
    for (let i = 0; i < 4; i++) {
      const r = await fetch(url, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0" } });
      const loc = r.headers.get("location");
      if (!loc) break;
      url = new URL(loc, url).href;
      if (/\/video\/\d+/.test(url)) break;
    }
    const m = url.match(/\/video\/(\d+)/);
    return m ? json({ id: m[1], url }, 200, 3600) : json({ error: "Video TikTok tidak ditemukan." }, 404);
  }

  if ((svc !== "yt" && svc !== "sp") || !q) return json({ error: "Parameter svc (yt/sp) dan q wajib." }, 400);

  const ck = `${svc}:${q.toLowerCase()}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < CACHE_MS) return json({ items: hit.data }, 200, 600);

  try {
    const items = svc === "yt" ? await searchYouTube(q) : await searchSpotify(q);
    cache.set(ck, { at: Date.now(), data: items });
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return json({ items }, 200, 600);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return json({ error: (e as Error).message }, status);
  }
});
