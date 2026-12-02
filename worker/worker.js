// Bag Proof Scanner site fetcher (Cloudflare Worker, free tier).
// GET /?url=https://example.com  ->  { ok, status, finalUrl, text }
// Lets the scanner page read client websites without browser CORS blocks.

const MAX_CHARS = 300000;

export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Content-Type": "application/json",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    const target = new URL(request.url).searchParams.get("url");
    if (!target) return json({ ok: false, error: "missing url" }, cors, 400);

    let u;
    try {
      u = new URL(target);
    } catch {
      return json({ ok: false, error: "bad url" }, cors, 400);
    }
    if (!/^https?:$/.test(u.protocol) || /^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)) {
      return json({ ok: false, error: "blocked url" }, cors, 400);
    }

    try {
      const res = await fetch(u.toString(), {
        redirect: "follow",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36",
          Accept: "text/html,application/xhtml+xml",
        },
        cf: { cacheTtl: 600 },
      });
      const type = res.headers.get("content-type") || "";
      let text = "";
      if (type.includes("text") || type.includes("html")) {
        text = (await res.text()).slice(0, MAX_CHARS);
      }
      return json({ ok: res.ok, status: res.status, finalUrl: res.url, text }, cors);
    } catch (e) {
      return json({ ok: false, status: 0, error: String(e) }, cors);
    }
  },
};

function json(obj, headers, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers });
}
