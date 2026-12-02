import * as pdfjsLib from "./vendor/pdf.min.mjs";
import { REGIONS, TOLL_FREE, areaInfo, regionFromCode } from "./regions.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./vendor/pdf.worker.min.mjs";

// ---------- settings ----------
// Paste your Cloudflare Worker URL here once it's deployed, or set it in the page settings.
const DEFAULT_FETCHER = "https://bag-scanner.andrewroberts.workers.dev/";
const MIN_PT = 10;
const MIN_QR_IN = 0.8;
const OCR_DPI = 250;
const FREE_MAIL = /^(gmail|outlook|hotmail|yahoo|icloud|live|aol|msn|me|shaw|telus|rogers|sympatico|bell|cogeco|protonmail)\./i;

const $ = (s) => document.querySelector(s);
const fetcherUrl = () => (localStorage.getItem("fetcher") || DEFAULT_FETCHER).trim();

// ---------- UI wiring ----------
const drop = $("#drop");
const fileInput = $("#file");
$("#fetcher").value = fetcherUrl();
$("#fetcher").addEventListener("change", (e) => {
  try { localStorage.setItem("fetcher", e.target.value.trim()); } catch {}
  renderFetcherState();
});
renderFetcherState();

drop.addEventListener("click", () => fileInput.click());
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  const f = e.dataTransfer.files[0];
  if (f) run(f);
});
fileInput.addEventListener("change", () => fileInput.files[0] && run(fileInput.files[0]));
$("#copy").addEventListener("click", copyReport);

function renderFetcherState() {
  $("#fetcher-state").textContent = fetcherUrl()
    ? "Website checks on"
    : "Website checks off: add the fetcher URL in settings";
  $("#fetcher-state").className = fetcherUrl() ? "pill ok" : "pill warn";
}

function status(msg, pct) {
  $("#status").textContent = msg;
  if (pct != null) $("#bar").style.width = `${Math.round(pct * 100)}%`;
}

// ---------- main ----------
let REPORT = null;

async function run(file) {
  $("#results").innerHTML = "";
  $("#summary").hidden = true;
  $("#progress").hidden = false;
  const bagCode = (file.name.match(/[A-Z]+(?:-[A-Z0-9]+){2,}/i) || [""])[0].toUpperCase();
  const region = regionFromCode(bagCode);
  REPORT = { file: file.name, bagCode, region, ads: [], started: Date.now() };

  status("Reading PDF", 0.02);
  let buf;
  try {
    buf = await file.arrayBuffer();
  } catch {
    status("Couldn't open that file. Drag it in again from File Explorer (not from a browser tab or the downloads bar).", 0);
    return;
  }
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  const page = await pdf.getPage(1);
  const ads = await findAds(page);
  if (!ads.length) {
    status("No placed ad images found in this PDF.", 1);
    return;
  }

  status("Loading text reader", 0.06);
  const ocr = await getOcr();

  for (let i = 0; i < ads.length; i++) {
    const ad = ads[i];
    status(`Scanning ad ${i + 1} of ${ads.length}`, 0.08 + (0.6 * i) / ads.length);
    ad.canvas = await renderRegion(page, ad.rect, OCR_DPI);
    ad.qr = readQr(ad.canvas);
    if (!ad.isPanel) {
      // tall side-panel ads are often rotated on the bag: read them both ways, keep the better read
      const tries = ad.hIn > ad.wIn * 1.8 ? [rotate(ad.canvas, 1), rotate(ad.canvas, -1), ad.canvas] : [ad.canvas];
      let best = null;
      for (const c of tries) {
        const { data } = await ocr.recognize(c, {}, { text: true, blocks: true });
        const score = data.confidence * Math.min(1, data.text.replace(/\s/g, "").length / 40);
        if (!best || score > best.score) best = { data, score };
        if (score > 70) break;
      }
      ad.ocr = best.data;
    }
    REPORT.ads.push(ad);
  }

  status("Checking info", 0.72);
  for (let i = 0; i < REPORT.ads.length; i++) {
    status(`Checking info ${i + 1} of ${REPORT.ads.length}`, 0.72 + (0.27 * i) / REPORT.ads.length);
    await checkAd(REPORT.ads[i], region);
  }

  status(`Done in ${Math.round((Date.now() - REPORT.started) / 1000)}s`, 1);
  window.__report = serializable(REPORT);
  renderReport();
}

// ---------- PDF: find placed ad images ----------
async function findAds(page) {
  const ops = await page.getOperatorList();
  const O = pdfjsLib.OPS;
  const vp = page.getViewport({ scale: 1 });
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const found = [];
  const mul = pdfjsLib.Util.transform;

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const a = ops.argsArray[i];
    if (fn === O.save) stack.push(ctm);
    else if (fn === O.restore) ctm = stack.pop() || ctm;
    else if (fn === O.transform) ctm = mul(ctm, a);
    else if (fn === O.paintFormXObjectBegin) { stack.push(ctm); if (a && a[0]) ctm = mul(ctm, a[0]); }
    else if (fn === O.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === O.paintImageXObject || fn === O.paintInlineImageXObject || fn === O.paintImageMaskXObject) {
      const w = fn === O.paintImageXObject ? a[1] : a[0]?.width;
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [ctm[0] * u + ctm[2] * v + ctm[4], ctm[1] * u + ctm[3] * v + ctm[5]]);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const r = vp.convertToViewportRectangle([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      const rect = { x: Math.min(r[0], r[2]), y: Math.min(r[1], r[3]), w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]) };
      const rotated = Math.abs(ctm[1]) > Math.abs(ctm[0]);
      const longPx = w || 0;
      const longIn = (rotated ? rect.h : rect.w) / 72;
      found.push({ rect, ppi: longIn ? Math.round(longPx / longIn) : 0 });
    }
  }

  // keep ad-sized images, drop duplicates and tiny marks
  const ads = [];
  for (const f of found) {
    const wIn = f.rect.w / 72, hIn = f.rect.h / 72;
    if (Math.min(wIn, hIn) < 1.4) continue;
    if (ads.some((a) => overlap(a.rect, f.rect) > 0.8)) continue;
    const isPanel = Math.max(wIn, hIn) > 15 || (wIn > 12 && hIn > 12);
    ads.push({ ...f, wIn, hIn, isPanel });
  }
  ads.sort((a, b) => (a.isPanel - b.isPanel) || (a.rect.x - b.rect.x) || (a.rect.y - b.rect.y));
  ads.forEach((a, i) => (a.n = i + 1));
  return ads;
}

function overlap(a, b) {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (x * y) / Math.min(a.w * a.h, b.w * b.h);
}

async function renderRegion(page, rect, dpi) {
  const s = dpi / 72;
  const vp = page.getViewport({ scale: s });
  const c = document.createElement("canvas");
  c.width = Math.round(rect.w * s);
  c.height = Math.round(rect.h * s);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -rect.x * s, -rect.y * s] }).promise;
  return c;
}

function rotate(src, dir) {
  const c = document.createElement("canvas");
  c.width = src.height;
  c.height = src.width;
  const ctx = c.getContext("2d");
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((dir * Math.PI) / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

// ---------- OCR ----------
let OCR = null;
async function getOcr() {
  if (OCR) return OCR;
  OCR = await Tesseract.createWorker("eng", 1, {
    workerPath: "./vendor/tess/worker.min.js",
    corePath: "./vendor/tess/core",
    langPath: "./vendor/tess/lang",
    gzip: true,
    workerBlobURL: false,
  });
  await OCR.setParameters({ preserve_interword_spaces: "1" });
  return OCR;
}

// ---------- QR ----------
function readQr(canvas) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let q = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
  if (!q) return null;
  const L = q.location;
  const side = (dist(L.topLeftCorner, L.topRightCorner) + dist(L.topLeftCorner, L.bottomLeftCorner)) / 2;
  return { data: q.data, sizeIn: side / OCR_DPI };
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// ---------- checks ----------
const PHONE_RE = /(?:\+?1[\s.\-]?)?\(?([2-9]\d{2})\)?[\s.\-]{0,2}(\d{3})[\s.\-]{1,2}(\d{4})(?:\s*(?:x|ext\.?)\s*\d+)?/g;
const EMAIL_RE = /[a-z0-9._%+\-]+\s?@\s?[a-z0-9.\-]+\.[a-z]{2,}/gi;
const URL_RE = /(?<![@\w.])(?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9\-]*(?:\.[a-z0-9\-]+)*\.(?:com|ca|org|net|us|info|biz|co|coop|law|realty|homes|io|shop|store)(?:\/[^\s]*)?(?![a-z])/gi;
const STREET_RE = /\b(\d{1,6})\s+((?:[NSEW]\.?\s+)?[A-Za-z][A-Za-z'.]+(?:\s+[A-Za-z][A-Za-z'.]+){0,3})\s+(St|Street|Rd|Road|Ave|Avenue|Dr|Drive|Blvd|Boulevard|Hwy|Highway|Way|Ln|Lane|Ct|Court|Pl|Place|Pkwy|Parkway|Cres|Crescent|Crt|Trail|Trl|Sq|Square|Cir|Circle|Terrace|Ter)\b\.?/gi;
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DATE_RE = new RegExp(`\\b(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d{2})\\b|\\b(\\d{1,2})[/.](\\d{1,2})[/.](20\\d{2})\\b`, "gi");
const PROMO_RE = /\b(limited[\s-]time|for a limited|offer (?:ends|expires|valid)|expires?\b|valid (?:until|thru|through|till)|while supplies last|sale ends|ends (?:soon|on)|this (?:week|month|weekend) only|only until|book by|until (?:the end of )?(?:${MONTHS}))/gi;

async function checkAd(ad, region) {
  const F = (ad.findings = []);
  const add = (level, text) => F.push({ level, text });
  ad.passed = [];

  // QR
  if (ad.qr) {
    if (ad.qr.sizeIn < MIN_QR_IN) add("check", `QR ${ad.qr.sizeIn.toFixed(2)}" (spec is ${MIN_QR_IN}" min)`);
    else ad.passed.push(`QR ${ad.qr.sizeIn.toFixed(2)}"`);
  }
  if (ad.isPanel) {
    if (!ad.qr) ad.passed.push("Panel, no ad text checked");
    return;
  }

  const text = (ad.ocr?.text || "").replace(/[‐-―]/g, "-");
  ad.text = text;
  const flat = text.replace(/\s+/g, " ");

  // phones
  const phones = [...flat.matchAll(PHONE_RE)].map((m) => ({ raw: m[0].trim(), ac: m[1], digits: m[1] + m[2] + m[3] }));
  ad.phones = dedupe(phones, (p) => p.digits);
  for (const p of ad.phones) {
    if (TOLL_FREE.has(p.ac) || !region) continue;
    const home = REGIONS[region];
    if (home[2].split(" ").includes(p.ac)) continue;
    const where = areaInfo(p.ac);
    if (!where.length) add("check", `${fmt(p.digits)}: ${p.ac} isn't a real area code (could be a misread)`);
    else if (where.every((w) => w.country !== home[1])) add("fix", `${fmt(p.digits)}: ${p.ac} is ${where[0].name}, bag is in ${home[0]}`);
    else add("check", `${fmt(p.digits)}: ${p.ac} is ${where.map((w) => w.name).join("/")}, bag is in ${home[0]} (fine if it's their cell or a neighbour area)`);
  }

  // emails + urls
  let emails = dedupe([...flat.matchAll(EMAIL_RE)].map((m) => m[0].replace(/\s/g, "").toLowerCase()), (x) => x);
  // a web icon read as "@" turns "bobmariano.com" into "4@bobmariano.com"
  const iconUrls = emails.filter((e) => e.split("@")[0].length <= 2).map((e) => e.split("@")[1]);
  emails = emails.filter((e) => e.split("@")[0].length > 2);
  const urls = dedupe(
    [...flat.replace(EMAIL_RE, " ").matchAll(URL_RE)].map((m) => m[0].toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[.,;:)]+$/, "")),
    (u) => u.split("/")[0]
  );
  for (const u of iconUrls) if (!urls.includes(u)) urls.push(u);
  // OCR often drops the @: "INFOK9INESECURITY.CA" -> info@k9inesecurity.ca
  const MAILBOX = /^(info|office|sales|contact|hello|admin|support|service|team|mail|bookings?|orders|reception|inquiries)[a-z]?(?=[a-z0-9-]{4,}\.)/;
  for (let i = urls.length - 1; i >= 0; i--) {
    const m = urls[i].match(MAILBOX);
    if (m && urls.length > 1) {
      emails.push(`${m[1]}@${urls[i].slice(m[0].length)}`);
      urls.splice(i, 1);
    }
  }
  ad.emails = emails;
  ad.urls = urls;
  const domains = urls.map((u) => u.split("/")[0]);
  for (const e of emails) {
    const ed = e.split("@")[1];
    if (FREE_MAIL.test(ed) || !domains.length) continue;
    if (domains.includes(ed)) continue;
    const near = domains.map((d) => [d, lev(base(d), base(ed))]).sort((a, b) => a[1] - b[1])[0];
    if (near && near[1] > 0 && near[1] <= 3) add("fix", `Website ${near[0]} and email @${ed} don't match. One is likely a typo`);
    else add("check", `Email domain @${ed} differs from website ${domains.join(", ")}`);
  }

  // dates and promos
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const dates = [...flat.matchAll(DATE_RE)].map((m) => {
    const d = m[1] ? new Date(`${m[1]} ${m[2]} ${m[3]}`) : new Date(+m[6], +m[4] - 1, +m[5]);
    return { raw: m[0], d, idx: m.index };
  }).filter((x) => !isNaN(x.d));
  for (const x of dates) {
    if (x.d < today) add("fix", `"${x.raw}" has already passed`);
  }
  const range = flat.match(new RegExp(`(?:(?:${MONTHS})\\.?\\s+\\d{1,2},?\\s+)?20\\d{2}\\s*[-–to]+\\s*((?:${MONTHS})\\.?\\s+\\d{1,2},?\\s+)?(20\\d{2})`, "i"));
  if (range) {
    const end = range[1] ? new Date(`${range[1]} ${range[2]}`) : new Date(+range[2], 11, 31);
    if (end > today) add("check", `"${range[0].trim()}" ends in the future. Fine for a promo, wrong for a stat or claim based on that period`);
  }
  const promo = [...flat.matchAll(PROMO_RE)].map((m) => m[0]);
  if (promo.length) add("check", `Time-limited promo ("${promo[0]}"). Not evergreen, suggest removing the time frame`);

  // type size
  const small = smallLines(ad);
  ad.smallest = small.all.slice(0, 4);
  if (small.under.length) add("check", `Type under ${MIN_PT}pt (est.): ${small.under.slice(0, 3).map((l) => `"${clip(l.text)}" ~${l.pt.toFixed(1)}pt`).join(", ")}`);
  else ad.passed.push(`Type ${MIN_PT}pt+ (est.)`);

  // spelling
  const typos = await spellcheck(ad, domains);
  for (const t of typos.slice(0, 3)) add("check", `Possible typo: "${t.word}"${t.sugg ? ` (${t.sugg}?)` : ""}`);

  // website + QR target checks
  await siteChecks(ad, domains, add);

  if (!F.length) ad.passed.unshift("No issues found");
}

// ---------- website checks (through the Cloudflare fetcher) ----------
async function fetchSite(url) {
  const f = fetcherUrl();
  if (!f) return null;
  try {
    const r = await fetch(`${f}${f.includes("?") ? "&" : "?"}url=${encodeURIComponent(url)}`);
    return await r.json();
  } catch {
    return { ok: false, status: 0, error: "fetcher unreachable" };
  }
}

async function siteChecks(ad, domains, add) {
  const on = !!fetcherUrl();
  if (!on) {
    if (domains.length || ad.qr) add("info", "Website and QR link not checked (fetcher not set up)");
    return;
  }

  // QR target
  if (ad.qr && /^https?:/i.test(ad.qr.data)) {
    const r = await fetchSite(ad.qr.data);
    if (!r || (!r.ok && !blocked(r))) add("fix", `QR goes to ${short(ad.qr.data)}, which doesn't load`);
    else {
      const qd = host(r.finalUrl || ad.qr.data);
      if (domains.length && !domains.some((d) => qd.endsWith(base(d)) || qd.includes(base(d)))) add("check", `QR lands on ${qd}, not the printed site ${domains[0]}`);
      ad.passed.push(`QR scans to ${short(ad.qr.data)}`);
    }
  } else if (ad.qr) {
    ad.passed.push(`QR reads "${clip(ad.qr.data)}"`);
  }

  if (!domains.length) {
    if (ad.phones.length) add("info", "No website on the ad, so contact info wasn't checked against a site");
    return;
  }

  let d = domains[0];
  let home = await loadSite(d);
  if (!home?.ok && !blocked(home)) {
    // the reader may have misread a letter: first trust the QR code's domain if it's a near match
    const qd = ad.qr && /^https?:/i.test(ad.qr.data) ? host(ad.qr.data) : null;
    const fixed = qd && lev(base(qd), base(d)) <= 2 && qd !== d ? qd : await rescueDomain(d);
    if (fixed) {
      ad.passed.push(`Website read as ${d}, actual site ${fixed} loads`);
      d = fixed;
      home = await loadSite(d);
    }
  }
  if (!home?.ok && !blocked(home) && (await resolves(d))) {
    add("info", `${d} exists but didn't open for the scanner. Check contact info manually`);
    return;
  }
  if (!home?.ok && !blocked(home)) {
    const alt = ad.emails.map((e) => e.split("@")[1]).find((ed) => !FREE_MAIL.test(ed) && ed !== d);
    const sure = wordConfidence(ad, d) >= 88;
    add(sure ? "fix" : "check", `Website reads as ${d} and doesn't load${alt ? ` (email uses ${alt})` : ""}. ${sure ? "Check the URL on the ad" : "Could be a misread, check the URL on the ad"}`);
    return;
  }
  if (blocked(home)) {
    add("info", `${d} exists but blocks scanners. Check contact info manually`);
    return;
  }

  let html = home.text || "";
  const streetsOnAd = [...ad.text.replace(/\s+/g, " ").matchAll(STREET_RE)];
  const addrOk = (h, s) => new RegExp(`\\b${s[1]}\\b[^<]{0,40}${escapeRe(s[2].split(/\s+/).pop())}`, "i").test(stripHtml(h));
  const needContact = () => ad.phones.some((p) => !sitePhones(html).has(p.digits)) || streetsOnAd.some((s) => !addrOk(html, s));
  if (needContact()) {
    for (const path of ["/contact", "/contact-us", "/contact-us/", "/about"]) {
      const r = await fetchSite(`${(home.finalUrl || `https://${d}`).replace(/\/$/, "")}${path}`);
      if (r?.ok && r.text) html += " " + r.text;
      if (!needContact()) break;
    }
  }
  const sp = sitePhones(html);
  const siteText = stripHtml(html).toLowerCase();

  let ok = 0;
  for (const p of ad.phones) {
    if (sp.has(p.digits)) { ok++; continue; }
    const close = [...sp].find((s) => hamming(s, p.digits) <= 2);
    if (close) add("check", `${fmt(p.digits)} is a digit or two off from the site's ${fmt(close)}. One of them is wrong`);
    else if (sp.size && [...sp].every((x) => TOLL_FREE.has(x.slice(0, 3)))) add("info", `${d} only lists head office numbers, so ${fmt(p.digits)} couldn't be compared`);
    else if (sp.size) add("check", `${fmt(p.digits)} isn't on ${d} (site lists ${[...sp].slice(0, 2).map(fmt).join(", ")})`);
    else add("info", `No phone number found on ${d} to compare`);
  }
  for (const e of ad.emails) {
    if (FREE_MAIL.test(e.split("@")[1])) continue;
    if (siteText.includes(e)) ok++;
  }
  const siteHasAddress = STREET_RE.test(stripHtml(html)); STREET_RE.lastIndex = 0;
  for (const s of streetsOnAd) {
    if (addrOk(html, s)) ok++;
    else if (siteHasAddress) add("check", `Address "${s[0]}" not found on ${d}`);
  }
  if (ok) ad.passed.push(`${ok} contact detail${ok > 1 ? "s" : ""} match ${d}`);
}

function wordConfidence(ad, d) {
  const key = base(d).replace(/[^a-z0-9]/g, "").slice(0, 8);
  const words = (ad.ocr?.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
  const w = words.find((x) => x.text.toLowerCase().replace(/[^a-z0-9]/g, "").includes(key));
  return w ? w.confidence : 0;
}

async function loadSite(d) {
  let r = await fetchSite(`https://${d}`);
  if (!r?.ok && !blocked(r)) r = await fetchSite(`https://www.${d}`);
  return r;
}

// DNS lookups are free and CORS-friendly through Cloudflare's resolver
async function resolves(name) {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=A`, { headers: { accept: "application/dns-json" } });
    const j = await r.json();
    return j.Status === 0 && (j.Answer || []).length > 0;
  } catch {
    return false;
  }
}

const CONFUSE = [["l", ""], ["i", ""], ["1", ""], ["ll", "l"], ["rn", "m"], ["m", "rn"], ["s", "9"], ["9", "s"], ["3", "9"], ["5", "s"], ["s", "5"], ["0", "o"], ["o", "0"], ["1", "l"], ["l", "1"], ["i", "l"], ["l", "i"], ["c", "e"], ["e", "c"], ["vv", "w"], ["u", "v"], ["v", "y"], ["y", "v"], ["a", "o"], ["o", "a"], ["n", "h"], ["h", "n"], ["e", "o"], ["o", "e"], ["c", "o"], ["t", "f"], ["f", "t"]];
async function rescueDomain(d) {
  if (await resolves(d)) return null; // it exists, it just doesn't load
  const [name, ...tld] = d.split(".");
  const seen = new Set();
  for (const [a, b] of CONFUSE) {
    let i = name.indexOf(a);
    while (i !== -1) {
      const v = name.slice(0, i) + b + name.slice(i + a.length);
      if (v.length > 2 && !seen.has(v)) seen.add(v);
      i = name.indexOf(a, i + 1);
    }
  }
  const list = [...seen].slice(0, 60).map((v) => [v, ...tld].join("."));
  for (let k = 0; k < list.length; k += 10) {
    const hits = await Promise.all(list.slice(k, k + 10).map(async (v) => ((await resolves(v)) ? v : null)));
    const hit = hits.find(Boolean);
    if (hit) {
      const r = await loadSite(hit);
      if (r?.ok || blocked(r)) return hit;
    }
  }
  return null;
}

const blocked = (r) => r && [401, 403, 406, 429, 503].includes(r.status);

function sitePhones(html) {
  const set = new Set();
  const t = html.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ");
  for (const m of t.matchAll(PHONE_RE)) set.add(m[1] + m[2] + m[3]);
  for (const m of html.matchAll(/tel:\+?1?[\s.\-]?\(?(\d{3})\)?[\s.\-]?(\d{3})[\s.\-]?(\d{4})/gi)) set.add(m[1] + m[2] + m[3]);
  return set;
}

// ---------- type size (estimate from OCR line heights) ----------
function smallLines(ad) {
  const out = [];
  const lines = (ad.ocr?.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  for (const l of lines) {
    const text = l.text.trim();
    if (l.confidence < 70 || text.replace(/[^a-z0-9]/gi, "").length < 4) continue;
    const words = l.words.filter((w) => w.confidence > 60 && /[a-z0-9]/i.test(w.text));
    if (!words.length) continue;
    const hs = words.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
    const h = hs[Math.floor(hs.length / 2)];
    const letters = text.replace(/[^a-z]/gi, "");
    const caps = letters && letters === letters.toUpperCase();
    const desc = /[gjpqy,]/.test(text);
    const ratio = caps ? (desc ? 0.85 : 0.72) : desc ? 0.95 : 0.74;
    const pt = (h / OCR_DPI) * 72 / ratio;
    if (pt > 3) out.push({ text, pt });
  }
  out.sort((a, b) => a.pt - b.pt);
  return { all: out, under: out.filter((l) => l.pt < MIN_PT - 0.5) };
}

// ---------- spelling ----------
let DICT = null;
const TRADE_WORDS = new Set("hardscaping hardscapes landscaping weatherization retrofits retrofit reno renos drywall eavestrough eavestroughs interlocking ductless minisplit minisplits furnaces septic stucco soffit soffits fascia skylights chiropractic chiropractor physio physiotherapy orthotics massage reflexology microblading lashes waxing lifecare homecare eyecare pharmacy pharmacist realty brokerage mortgages refinancing consign consignment collectibles memorabilia catering takeout brunch charcuterie poutine shawarma pizzeria taproom smokehouse barbershop salon spa detailing towing hydrovac excavating paving sealcoating powerwashing pressurewashing gutters snowplowing arborist stump decking pergolas millwork cabinetry countertops backsplash flooring upholstery alterations tailoring daycare childcare preschool tutoring wellness fitness pilates yoga crossfit veterinary grooming boarding kennel cremation crematory funeral hearing audiology optometry dental dentistry orthodontics endodontics implants denture dentures".split(" "));
async function spellcheck(ad, domains) {
  if (!DICT) {
    const [aff, dic] = await Promise.all(["./vendor/dict/index.aff", "./vendor/dict/index.dic"].map((u) => fetch(u).then((r) => r.text())));
    DICT = new Typo("en_US", aff, dic);
  }
  const skip = new Set(domains.flatMap((d) => base(d).split(/[-.]/)));
  const words = (ad.ocr?.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
  const out = [];
  for (const w of words) {
    const word = w.text.replace(/^[^a-z]+|[^a-z]+$/gi, "");
    if (w.confidence < 90 || word.length < 5 || !/^[a-z]+$/i.test(word)) continue;
    if (word !== word.toLowerCase()) continue; // names and headlines are often brand words
    const lw = word.toLowerCase();
    if (TRADE_WORDS.has(lw) || skip.has(lw) || out.some((o) => o.word.toLowerCase() === lw)) continue;
    if (DICT.check(word) || DICT.check(lw)) continue;
    const sugg = DICT.suggest(lw, 1)[0];
    if (sugg && lev(sugg, lw) <= 2) out.push({ word, sugg });
    if (out.length >= 5) break;
  }
  return out;
}

// ---------- report ----------
function renderReport() {
  const R = REPORT;
  const fix = R.ads.filter((a) => a.findings.some((f) => f.level === "fix"));
  const check = R.ads.filter((a) => !fix.includes(a) && a.findings.some((f) => f.level === "check"));
  const reg = R.region ? REGIONS[R.region][0] : "unknown region";
  $("#summary").hidden = false;
  $("#sum-code").textContent = R.bagCode || R.file;
  $("#sum-meta").textContent = `${R.ads.length} ads · ${reg}`;
  $("#n-fix").textContent = fix.length;
  $("#n-check").textContent = check.length;
  $("#n-ok").textContent = R.ads.length - fix.length - check.length;

  const order = [...fix, ...check, ...R.ads.filter((a) => !fix.includes(a) && !check.includes(a))];
  const box = $("#results");
  box.innerHTML = "";
  for (const ad of order) {
    const lvl = fix.includes(ad) ? "fix" : check.includes(ad) ? "check" : "ok";
    const el = document.createElement("article");
    el.className = `ad ${lvl}`;
    const thumb = document.createElement("img");
    thumb.src = ad.canvas.toDataURL("image/jpeg", 0.8);
    thumb.alt = `Ad ${ad.n}`;
    const body = document.createElement("div");
    body.className = "body";
    const title = (ad.urls?.[0] || (ad.ocr?.text || "").split("\n").find((l) => l.trim().length > 3) || "Panel").trim();
    body.innerHTML = `<h3><span class="tag ${lvl}">${lvl === "fix" ? "Fix" : lvl === "check" ? "Check" : "Passed"}</span> Ad ${ad.n} <span class="muted">${esc(clip(title, 40))} · ${ad.wIn.toFixed(2)} × ${ad.hIn.toFixed(2)}"</span></h3>`;
    const ul = document.createElement("ul");
    for (const f of ad.findings.sort((a, b) => rank(a.level) - rank(b.level))) {
      const li = document.createElement("li");
      li.className = f.level;
      li.textContent = f.text;
      ul.appendChild(li);
    }
    for (const p of ad.passed) {
      const li = document.createElement("li");
      li.className = "pass";
      li.textContent = p;
      ul.appendChild(li);
    }
    body.appendChild(ul);
    el.append(thumb, body);
    thumb.addEventListener("click", () => window.open(thumb.src, "_blank"));
    box.appendChild(el);
  }
}

const rank = (l) => ({ fix: 0, check: 1, info: 2 }[l] ?? 3);

function copyReport() {
  if (!REPORT) return;
  const lines = [`Machine proofread: ${REPORT.bagCode || REPORT.file}`, ""];
  for (const ad of REPORT.ads) {
    const issues = ad.findings.filter((f) => f.level !== "info");
    if (!issues.length) continue;
    lines.push(`Ad ${ad.n} (${ad.urls?.[0] || ad.emails?.[0] || "no site"})`);
    for (const f of issues) lines.push(`- ${f.level === "fix" ? "Fix" : "Check"}: ${f.text}`);
    lines.push("");
  }
  if (lines.length === 2) lines.push("No issues found.");
  navigator.clipboard.writeText(lines.join("\n"));
  $("#copy").textContent = "Copied";
  setTimeout(() => ($("#copy").textContent = "Copy report"), 1500);
}

// ---------- helpers ----------
function dedupe(arr, key) { const s = new Set(); return arr.filter((x) => (s.has(key(x)) ? false : s.add(key(x)))); }
const fmt = (d) => `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
const base = (d) => d.replace(/^www\./, "").split(".").slice(0, -1).join(".");
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
const short = (u) => clip(u.replace(/^https?:\/\/(www\.)?/, "").split("?")[0], 40);
const clip = (s, n = 32) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stripHtml = (h) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ");
function hamming(a, b) { if (a.length !== b.length) return 99; let n = 0; for (let i = 0; i < a.length; i++) n += a[i] !== b[i]; return n; }
function lev(a, b) {
  const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
  return d[m][n];
}
function serializable(R) {
  return { ...R, ads: R.ads.map(({ canvas, ocr, ...a }) => ({ ...a, text: a.text })) };
}
