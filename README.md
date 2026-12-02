# Bag proof scanner

A free machine proofread for BagVertising bag layouts. It's the second pass after a human proofread: drop in the bag PDF and it checks every ad in the browser. Nothing is uploaded.

## What it checks

- Phone area codes against the bag's province or state (read from the file name, e.g. BAG-FM-CONC-NH-US-1)
- Website loads and matches the email domain
- Phone, email and address appear on the client's own site
- QR codes scan, land on a live page, and are at least 0.8"
- Type under 10pt (an estimate from the proof)
- Expired dates, time-limited promos, and claims based on a period that hasn't ended
- Possible typos

## Website checks (one-time setup, free)

Browsers block pages from reading other websites, so the scanner uses a tiny free Cloudflare Worker to fetch client sites.

1. Sign up free at dash.cloudflare.com.
2. Go to Workers & Pages, then Create, then Create Worker. Name it `bag-scanner` and click Deploy.
3. Click Edit code, delete what's there, paste in everything from `worker/worker.js`, and click Deploy.
4. Copy the worker's address (this one is `https://bag-scanner.andrewroberts.workers.dev`).
5. Paste it into `DEFAULT_FETCHER` at the top of `app.js` so it's on for everyone. Anyone can also paste it under Settings on the page.

The free plan covers 100,000 requests a day. One bag uses about 30 to 60.

## Running it locally

Any static server works, e.g. `python3 -m http.server` in this folder, then open http://localhost:8000.

Libraries are bundled in `vendor/` (pdf.js, tesseract.js, jsQR, Typo.js with an English dictionary), so it works without any CDN.
