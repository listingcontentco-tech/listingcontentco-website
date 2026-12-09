// Cloudflare Pages Function: builds one contractor's weekly bid report.
// Called by the Make scenario "LCC - Weekly bid reports" with a customer profile.
// It reads public bid postings from local government bid pages (CivicEngage
// "Bid Postings" pages), keeps the open bids that match the customer's trades,
// opens each match for closing time, pre-bid meeting and how to get the packet,
// and returns the email (subject, HTML and plain text). It sends nothing itself.

const KEY = "lcc-bids-7f3a9c2e"; // shared with the Make scenario

// Public bid pages this service reads. Add more CivicEngage sites the same way.
const SOURCES = [
  { id: "ws-forsyth", agency: "Winston-Salem / Forsyth County", base: "https://www.cityofws.org" },
  { id: "high-point", agency: "City of High Point", base: "https://www.highpointnc.gov" },
  { id: "davidson-county", agency: "Davidson County", base: "https://www.co.davidson.nc.us" },
  { id: "clemmons", agency: "Village of Clemmons", base: "https://www.clemmons.org" },
  { id: "burlington", agency: "City of Burlington", base: "https://www.burlingtonnc.gov" },
];

// Words that mark a bid as fitting a trade. A customer can add their own.
const TRADES = {
  cleaning: ["janitorial", "custodial", "cleaning", "carpet clean", "pressure wash", "power wash", "window wash", "sanitiz", "housekeeping"],
  mowing: ["mowing", "landscap", "grounds maintenance", "lawn", "turf", "right-of-way maintenance", "right of way maintenance", "tree trim", "tree removal", "vegetation"],
  painting: ["painting", "paint ", "repaint", "coating"],
  roofing: ["roof"],
  fencing: ["fence", "fencing"],
  flooring: ["flooring", "floor coating", "carpet", "tile", "vinyl floor"],
  hvac: ["hvac", "heating", "air handler", "air conditioning", "chiller", "boiler", "mechanical"],
  "general repairs": ["repair", "renovation", "alterations", "maintenance services", "handyman", "construction services"],
  plumbing: ["plumbing", "backflow", "water heater"],
  electrical: ["electrical", "lighting", "generator"],
};

const UA = "Mozilla/5.0 (compatible; ListingContentCoBidFinder/1.0; +https://listingcontentco.com)";

// North Carolina's statewide bid site (eVP). Cities, counties, school systems,
// colleges and state agencies all post here. "nc-evp" keeps the Piedmont Triad
// buyers below; "nc-evp-statewide" (opt-in per customer) keeps every NC buyer.
const EVP = "https://evp.nc.gov";
const TRIAD_BUYERS = [
  "ALAMANCE COMMUNITY COLLEGE", "ALAMANCE COUNTY TRANSPORTATION AUTHORITY", "ALAMANCE-BURLINGTON SCHOOL SYSTEM",
  "ASHEBORO CITY SCHOOLS", "CASWELL COUNTY SCHOOLS", "CITY OF ASHEBORO", "CITY OF BURLINGTON", "CITY OF EDEN",
  "CITY OF GRAHAM", "CITY OF GREENSBORO", "CITY OF HIGH POINT", "CITY OF LEXINGTON", "CITY OF MEBANE",
  "CITY OF MOUNT AIRY", "CITY OF REIDSVILLE", "CITY OF THOMASVILLE", "CITY OF WINSTON-SALEM", "COUNTY OF ALAMANCE",
  "COUNTY OF CASWELL", "COUNTY OF DAVIDSON", "COUNTY OF DAVIE", "COUNTY OF FORSYTH", "COUNTY OF GUILFORD",
  "COUNTY OF RANDOLPH", "COUNTY OF ROCKINGHAM", "COUNTY OF STOKES", "COUNTY OF SURRY", "COUNTY OF YADKIN",
  "DAVIDSON COUNTY BOARD OF EDUCATION", "DAVIDSON-DAVIE COMMUNITY COLLEGE", "DAVIE COUNTY BOARD OF EDUCATION",
  "ELKIN CITY SCHOOLS", "FORSYTH TECHNICAL COMMUNITY COLLEGE", "GREENSBORO ABC BOARD", "GUILFORD COUNTY SCHOOLS",
  "GUILFORD TECHNICAL COMMUNITY COLLEGE", "GUILFORD TECHNICAL DESIGN CONSTRUCTION", "HIGH POINT MARKET AUTHORITY",
  "HOUSING AUTHORITY OF THE CITY OF WINSTON-SALEM", "LEXINGTON CITY SCHOOLS", "MOUNT AIRY CITY SCHOOLS",
  "NORTH CAROLINA AGRICULTURE AND TECHNICAL STATE UNIVERSITY", "PIEDMONT AUTHORITY FOR REGIONAL TRANSPORTATION",
  "PIEDMONT TRIAD REGIONAL COUNCIL", "PIEDMONT TRIAD REGIONAL WATER AUTHORITY", "RANDOLPH COMMUNITY COLLEGE",
  "RANDOLPH COUNTY BOARD OF EDUCATION", "RANDOLPH COUNTY SCHOOLS CHILD NUTRITION DEPT", "ROCKINGHAM COMMUNITY COLLEGE",
  "ROCKINGHAM COUNTY SCHOOLS", "STOKES COUNTY BOARD OF EDUCATION", "SURRY COMMUNITY COLLEGE",
  "SURRY COUNTY BOARD OF EDUCATION", "THE EXPERIENTIAL SCHOOL OF GREENSBORO", "THOMASVILLE CITY SCHOOLS",
  "TOWN OF KERNERSVILLE", "TOWN OF MOCKSVILLE", "TOWN OF STOKESDALE", "TOWN OF SUMMERFIELD", "TOWN OF WALKERTOWN",
  "UNC - GREENSBORO", "VILLAGE OF ALAMANCE", "VILLAGE OF CLEMMONS", "WINSTON SALEM STATE UNIVERSITY",
  "WINSTON-SALEM/FORSYTH COUNTY SCHOOLS", "YADKIN COUNTY BOARD OF EDUCATION", "TOWN OF JAMESTOWN", "TOWN OF OAK RIDGE",
  "TOWN OF LEWISVILLE", "TOWN OF KING", "CITY OF ARCHDALE", "CITY OF TRINITY", "TOWN OF GIBSONVILLE", "TOWN OF WHITSETT",
];
// State offices that post for many places: keep their bids when the text names a Triad place.
const TRIAD_PLACES = /\b(greensboro|winston-salem|winston salem|high point|kernersville|guilford|forsyth|alamance|burlington|lexington|thomasville|asheboro|randolph|davidson county|davie|rockingham county|reidsville|eden|mebane|stokes|surry|yadkin|clemmons|jamestown|oak ridge|summerfield|archdale|uncsa|unc school of the arts|uncg|unc greensboro|a&t|winston-salem state)\b/i;
const titleCase = (s) => String(s || "").toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bOf\b/g, "of").replace(/\bUnc\b/g, "UNC").replace(/\bAbc\b/g, "ABC").replace(/\bNc\b/g, "NC");

// Federal bids (SAM.gov). Needs a free SAM.gov public API key saved in Cloudflare
// as the secret SAM_API_KEY. A personal key allows about 10 calls a day, so the
// week's notices are fetched once (at most 4 calls) and cached for 20 hours.
// Each trade's usual NAICS codes, so federal notices match even when the title is vague.
const TRADE_NAICS = {
  cleaning: ["561720", "561790"], mowing: ["561730"], painting: ["238320"], roofing: ["238160"],
  fencing: ["238990"], flooring: ["238330"], hvac: ["238220"], plumbing: ["238220"], electrical: ["238210"],
  "general repairs": ["236220", "236118", "238990"],
};
const mdy = (d) => String(d.getUTCMonth() + 1).padStart(2, "0") + "/" + String(d.getUTCDate()).padStart(2, "0") + "/" + d.getUTCFullYear();

async function loadSam(key, now) {
  // SAM.gov allows a personal key only ~10 calls a day. If today's pull fails,
  // fall back to the last good pull (kept up to 7 days) rather than dropping federal bids.
  const lastKey = new Request("https://listingcontentco.com/__cache/sam-last");
  const c = typeof caches !== "undefined" ? caches.default : null;
  try { return await loadSamFresh(key, now, lastKey); }
  catch (e) { const last = c && await c.match(lastKey); if (last) return last.json(); throw e; }
}
async function loadSamFresh(key, now, lastKey) {
  if (!key) throw new Error("no SAM.gov key yet");
  const day = now.toISOString().slice(0, 10);
  const cacheKey = new Request("https://listingcontentco.com/__cache/sam-week?d=" + day);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) { const hit = await cache.match(cacheKey); if (hit) return hit.json(); }
  const from = mdy(new Date(now - 7 * 86400000)), to = mdy(now);
  const notes = [];
  for (let page = 0; page < 4; page++) {
    const q = new URLSearchParams({ api_key: key, postedFrom: from, postedTo: to, ptype: "o,k", limit: "1000", offset: String(page) });
    const r = await fetch("https://api.sam.gov/opportunities/v2/search?" + q, { headers: { "User-Agent": UA, Accept: "application/json" } });
    if (r.status === 429) throw new Error("SAM.gov daily limit reached; try again tomorrow");
    if (!r.ok) throw new Error("SAM.gov " + r.status);
    const data = await r.json();
    const list = data.opportunitiesData || [];
    for (const o of list) {
      if (o.active && String(o.active).toLowerCase() === "no") continue;
      const pop = o.placeOfPerformance || {};
      const st = (pop.state && pop.state.code) || "", city = (pop.city && pop.city.name) || "";
      const agency = String(o.fullParentPathName || o.department || "Federal").split(".").filter(Boolean).slice(-1)[0] || "Federal";
      notes.push({
        kind: "sam", source: "federal", state: st.toUpperCase(), agency: titleCase(agency) + " (federal)", id: o.noticeId,
        url: "https://sam.gov/opp/" + o.noticeId + "/view", title: decode(o.title), number: decode(o.solicitationNumber),
        naics: String(o.naicsCode || ""), status: "Open",
        closes: o.responseDeadLine ? new Date(o.responseDeadLine).toLocaleString("en-US", { timeZone: "America/New_York", month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).replace(",", "") : "",
        summary: [o.type, city && st ? `Work in ${city}, ${st}` : st ? `Work in ${st}` : "", o.typeOfSetAsideDescription ? `Set-aside: ${o.typeOfSetAsideDescription}` : ""].filter(Boolean).join(". "),
      });
    }
    if (list.length < 1000) break;
  }
  if (cache) await cache.put(cacheKey, new Response(JSON.stringify(notes), { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=72000" } }));
  if (cache) await cache.put(lastKey, new Response(JSON.stringify(notes), { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=604800" } }));
  return notes;
}

async function loadEvp() {
  const jar = {};
  const take = (r) => {
    const list = typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie()
      : String(r.headers.get("set-cookie") || "").split(/,(?=\s*[^;,=\s]+=)/);
    for (const c of list) { const kv = c.split(";")[0]; const i = kv.indexOf("="); if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); }
  };
  const cookie = () => Object.entries(jar).map(([k, v]) => k + "=" + v).join("; ");
  const hdr = (extra) => ({ "User-Agent": UA, "Cookie": cookie(), ...(extra || {}) });

  let r = await fetch(EVP + "/solicitations/?status=0", { headers: hdr({ Accept: "text/html" }) });
  if (!r.ok) throw new Error("evp page " + r.status);
  take(r);
  const page = await r.text();
  const lay = page.match(/data-view-layouts="([^"]+)"/);
  const getUrl = page.match(/data-get-url="([^"]+)"/);
  if (!lay || !getUrl) throw new Error("evp grid not found");
  const layouts = JSON.parse(atob(decode(lay[1])));
  const conf = layouts[0];

  r = await fetch(EVP + "/_layout/tokenhtml?_=" + Date.now(), { headers: hdr({ Accept: "text/html" }) });
  take(r);
  const tok = (await r.text()).match(/value="([^"]+)"/);
  if (!tok) throw new Error("evp token not found");

  const rows = [];
  for (let pageNo = 1; pageNo <= 12; pageNo++) {
    r = await fetch(EVP + decode(getUrl[1]), {
      method: "POST",
      headers: hdr({ "Content-Type": "application/json; charset=utf-8", "Accept": "application/json", "X-Requested-With": "XMLHttpRequest", "__RequestVerificationToken": tok[1] }),
      body: JSON.stringify({ base64SecureConfiguration: conf.Base64SecureConfiguration, sortExpression: conf.SortExpression || "evp_posteddate DESC",
        search: null, page: pageNo, pageSize: 50, pagingCookie: "", filter: null, metaFilter: "3=0", nlSearchFilter: null, timezoneOffset: 300, customParameters: [] }),
    });
    take(r);
    if (!r.ok) throw new Error("evp grid " + r.status);
    const data = await r.json();
    const recs = data.Records || [];
    for (const rec of recs) {
      const a = {};
      for (const at of rec.Attributes || []) a[at.Name] = at.DisplayValue != null ? at.DisplayValue : (at.Value && at.Value.Name) || at.Value;
      rows.push({ id: rec.Id, ...a });
    }
    if (!data.MoreRecords || !recs.length) break;
  }
  const out = [];
  for (const x of rows) {
    const dept = String(x.owningbusinessunit || "").toUpperCase().trim();
    const title = decode(x.evp_name), desc = decode(x.evp_description);
    const triad = TRIAD_BUYERS.includes(dept) || ((/SYSTEM OFFICE|CONSTRUCTION OFFICE|DEPARTMENT OF|STATE OF NC/.test(dept)) && TRIAD_PLACES.test(title + " " + desc));
    out.push({
      kind: "evp", source: triad ? "nc-evp" : "nc-evp-statewide", agency: titleCase(dept) || "NC eVP", id: x.id,
      url: EVP + "/solicitations/details/?id=" + x.id, title, number: decode(x.evp_solicitationnbr),
      summary: desc.slice(0, 400), description: desc, status: decode(x.statuscode), closes: decode(x.evp_opendate),
    });
  }
  return out;
}

// South Carolina Business Opportunities (SCBO): the state's daily bid paper.
// State agencies, counties, cities, school districts and colleges all post here.
// Each day's edition lists every running ad by category as plain HTML.
const SCBO = "https://scbo.sc.gov";
const SCBO_CATS = ["11", "8", "9", "3"]; // Services, Maintenance/Repair, Minor Construction, Construction
const MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
function scDate(s) {
  // "December 15, 2026 - 10:00am" -> "12/15/2026 10:00 AM"
  const m = String(s || "").match(/([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s*-\s*(\d{1,2}):(\d{2})\s*([ap])\.?m)?/i);
  if (!m || !MONTHS[m[1].toLowerCase()]) return decode(s);
  return `${MONTHS[m[1].toLowerCase()]}/${+m[2]}/${m[3]}` + (m[4] ? ` ${+m[4]}:${m[5]} ${m[6].toUpperCase()}M` : "");
}
const shorten = (s, n) => s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, "") + "...";
function scField(block, label) {
  const re = new RegExp("<b>\\s*" + label + "[^<]*<\\/b>(?:\\s*<\\/div>)+\\s*<div class=\"adata_itm[^\"]*\"[^>]*>(?:\\s*<div[^>]*>)?([\\s\\S]*?)<\\/div>", "i");
  const m = block.match(re);
  return m ? decode(m[1]) : "";
}
async function loadScbo() {
  const front = await getText(SCBO + "/online-edition");
  const out = [];
  const seen = new Set();
  for (const cat of SCBO_CATS) {
    const link = front.match(new RegExp("online-edition\\?c=" + cat + "-(\\d{4}-\\d{2}-\\d{2})"));
    if (!link) continue;
    const html = await getText(SCBO + "/online-edition?c=" + cat + "-" + link[1]);
    for (const block of html.split(/<b>\s*Ad Title:\s*<\/b>/i).slice(1)) {
      const t = block.match(/^(?:\s*<\/div>)+\s*<div class="adata_itm[^"]*"[^>]*>(?:\s*<div[^>]*>)?([\s\S]*?)<\/div>/i);
      const id = (block.match(/printad\?a=(\d+)/i) || [])[1];
      if (!t || !id || seen.has(id)) continue;
      seen.add(id);
      const desc = scField(block, "Description");
      const pre = scField(block, "Pre-Bid Information");
      const full = (block.match(/Full Details[\s\S]*?<a href="(https?:\/\/[^"]+)"/i) || [])[1] || "";
      out.push({
        kind: "scbo", source: "sc-scbo", id, state: "SC",
        agency: scField(block, "Purchasing Agent/Entity") || "South Carolina",
        url: SCBO + "/printad?a=" + id, title: shorten(decode(t[1]), 110), number: scField(block, "Solicitation #"),
        summary: desc.slice(0, 400), description: desc, status: "Open",
        closes: scDate(scField(block, "Bid/Submittal Due Date")),
        prebid: /^(see bid|n\/?a|none|no)\.?$/i.test(pre) ? "" : shorten(pre, 300),
        howToGet: full ? "Full details and documents: " + full.replace(/\s+/g, "") : "",
      });
    }
  }
  return out;
}

const decode = (s) => String(s || "")
  // Cloudflare hides emails on some city sites; point to the posting instead of "[email protected]".
  .replace(/<a[^>]*__cf_email__[^>]*>[\s\S]*?<\/a>/gi, "the email listed on the official posting")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&rsquo;|&lsquo;/g, "'")
  .replace(/&ldquo;|&rdquo;|&quot;/g, '"').replace(/&ndash;|&mdash;/g, "-").replace(/&#39;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function parseDate(s) {
  // "1/13/2027 12:00 PM" -> Date (Eastern time, close enough for day counts)
  const m = String(s || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM))?/i);
  if (!m) return null;
  let h = m[4] ? (+m[4] % 12) + (/pm/i.test(m[6]) ? 12 : 0) : 17;
  return new Date(Date.UTC(+m[3], +m[1] - 1, +m[2], h + 5, m[5] ? +m[5] : 0));
}

async function getText(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept": "text/html" }, cf: { cacheTtl: 900 } });
  if (!r.ok) throw new Error(url + " -> " + r.status);
  return r.text();
}

function parseList(html, src) {
  const out = [];
  const parts = html.split(/<div class="listItemsRow bid/).slice(1);
  for (const p of parts) {
    const a = p.match(/<a href="([^"]*bidID=(\d+))">([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const no = p.match(/Bid No\.<\/strong>\s*([^<]+)/i);
    const spans = [...p.matchAll(/<span>([\s\S]*?)<\/span>/gi)].map((m) => m[1]);
    // spans: [title link wrapper..., summary, status, closes]
    const statusIdx = spans.findIndex((s) => /^\s*(Open|Closed|Awarded|Cancel)/i.test(decode(s)));
    const status = statusIdx >= 0 ? decode(spans[statusIdx]) : "";
    const closes = statusIdx >= 0 ? decode(spans[statusIdx + 1]) : "";
    const titleDiv = (p.split('<div class="bidStatus">')[0] || "");
    const plain = [...titleDiv.matchAll(/<span>((?:(?!<span>)[\s\S])*?)<\/span>\s*(?:<\/div>|$)/gi)];
    const sum = plain.length ? plain[plain.length - 1] : null;
    out.push({
      kind: "civic", source: src.id, agency: src.agency, id: a[2],
      url: src.base + "/bids.aspx?bidID=" + a[2],
      title: decode(a[3]), number: no ? decode(no[1]) : "",
      summary: sum ? decode(sum[1]).replace(/\.\.\.\s*\[\s*Read on.*$/is, "...").trim() : "",
      status, closes,
    });
  }
  return out;
}

function detailField(html, label) {
  const re = new RegExp('BidListHeader">\\s*' + label + '[^<]*<\\/span>[\\s\\S]*?<span class="BidDetail">([\\s\\S]*?)<\\/span>\\s*<\\/tr>', "i");
  const m = html.match(re);
  return m ? decode(m[1]) : "";
}

function matchWords(customer) {
  const words = [];
  for (const t of customer.trades || []) {
    const k = String(t).toLowerCase().trim();
    if (TRADES[k]) words.push(...TRADES[k]); else if (k) words.push(k);
  }
  for (const k of customer.keywords || []) if (String(k).trim()) words.push(String(k).toLowerCase().trim());
  return [...new Set(words)];
}

function note(b, now) {
  const notes = [];
  const close = parseDate(b.closes);
  if (close) {
    const days = Math.ceil((close - now) / 86400000);
    if (days <= 7) notes.push(`Tight timeline: closes in ${days} day${days === 1 ? "" : "s"}.`);
    else notes.push(`${days} days to put a bid together.`);
  }
  if (b.prebid) {
    if (/(^|[^-\w])(mandatory|required)/i.test((b.prebid + " " + b.description).replace(/non[- ]?mandatory/gi, ""))) notes.push("Pre-bid meeting looks mandatory: miss it and you can't bid.");
    else notes.push("There's a pre-bid meeting. Going is the best way to see the job and meet the buyer.");
  }
  if (/insurance|bond/i.test(b.description)) notes.push("Mentions insurance or bonding: check you have it.");
  return notes.join(" ");
}

async function loadBoards(wanted, withEvp = true, samKey = "", now = new Date(), withSam = true, withScbo = false) {
  const checked = [], failed = [];
  const jobs = wanted.map(async (s) => {
    try { const l = parseList(await getText(s.base + "/bids.aspx"), s); checked.push(s.agency); return l; }
    catch (e) { failed.push(s.agency); return []; }
  });
  if (withEvp) jobs.push(loadEvp().then((l) => { checked.push("NC statewide bid site (eVP)"); return l; })
    .catch((e) => { failed.push("NC statewide bid site (eVP)"); return []; }));
  if (withSam) jobs.push(loadSam(samKey, now).then((l) => { checked.push("Federal bids (SAM.gov)"); return l; })
    .catch((e) => { if (samKey) failed.push("Federal bids (SAM.gov)"); return []; }));
  if (withScbo) jobs.push(loadScbo().then((l) => { checked.push("South Carolina bid site (SCBO)"); return l; })
    .catch((e) => { failed.push("South Carolina bid site (SCBO)"); return []; }));
  const lists = await Promise.all(jobs);
  // A board can list one bid under several categories, so keep each bid once.
  const seen = new Set();
  const all = lists.flat().filter((b) => { const k = b.source + ":" + b.id; if (seen.has(k)) return false; seen.add(k); return true; });
  return { all, checked, failed };
}

const details = new Map();
async function getDetail(b) {
  if (!details.has(b.url)) details.set(b.url, getText(b.url).catch(() => ""));
  return details.get(b.url);
}

async function buildReport(c, boards, now) {
  const words = matchWords(c);
  const srcIds = Array.isArray(c.sources) && c.sources.length ? c.sources : null;
  const { checked, failed } = boards;
  // Boards column: blank = local boards + all of NC on eVP + federal work in NC.
  // List "nc-evp" (Triad buyers only) instead of blank to keep a customer local.
  // Tokens: a board id, "nc-evp", "nc-evp-statewide", "federal" (NC), "federal-VA" (one state), "federal-all",
  // "sc-scbo" (South Carolina's state bid site). Shortcuts: "nc" = all NC sources, "sc" = all SC sources.
  const fedStates = srcIds ? srcIds.filter((x) => /^federal/.test(x)).map((x) => x === "federal" ? "NC" : x.slice(8).toUpperCase()) : ["NC"];
  const fedOk = (b) => fedStates.includes("ALL") || fedStates.includes(b.state);
  const all = boards.all.filter((b) => b.source === "federal" ? fedOk(b)
    : srcIds ? srcIds.includes(b.source) || (b.source === "nc-evp" && srcIds.includes("nc-evp-statewide"))
    : true).map((b) => ({ ...b }));
  const naics = new Set((c.trades || []).flatMap((t) => TRADE_NAICS[String(t).toLowerCase().trim()] || []));
  const open = all.filter((b) => /open/i.test(b.status) && (!parseDate(b.closes) || parseDate(b.closes) > now));
  const hits = open.filter((b) => {
    const hay = (" " + b.title + " " + b.summary + " ").toLowerCase();
    if (b.kind === "sam" && naics.has(b.naics)) return true;
    return words.some((w) => hay.includes(w));
  });
  // Exclude what this customer said to skip (e.g. "truck", "software").
  const DEFAULT_SKIP = ["landscape architect", "synthetic turf", "design services", "engineering services", "architectural services", "consulting services", "software", "truck", "vehicle"];
  const skip = DEFAULT_SKIP.concat((c.exclude || []).map((x) => String(x).toLowerCase()));
  // The same bid can be on a city's own board and on eVP: keep the city's copy.
  const norm = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(rfp|rfq|ifb|bid|no|number|request for (proposals?|qualifications|bids?)|invitation (for|to) bid)\b/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  const seenT = new Set();
  const bids = hits.filter((b) => !skip.some((x) => (b.title + " " + b.summary).toLowerCase().includes(x)))
    .sort((x, y) => (x.kind === "civic" ? 0 : 1) - (y.kind === "civic" ? 0 : 1))
    .filter((b) => { const k = norm(b.title); if (k && seenT.has(k)) return false; seenT.add(k); return true; })
    .sort((x, y) => (parseDate(x.closes) || 0) - (parseDate(y.closes) || 0))
    .slice(0, 25);

  await Promise.all(bids.map(async (b) => {
    if (b.kind !== "civic" || c.noDetails) { b.note = note(b, now); return; }
    try {
      const h = await getDetail(b);
      b.description = detailField(h, "Description") || b.summary;
      b.closes = detailField(h, "Closing Date/Time") || b.closes;
      b.prebid = detailField(h, "Pre-bid Meeting");
      b.howToGet = detailField(h, "Plan &(?:amp;)? ?Spec Available");
    } catch (e) { b.description = b.summary; }
    b.note = note(b, now);
  }));
  bids.sort((x, y) => (parseDate(x.closes) || 0) - (parseDate(y.closes) || 0));

  const name = c.contact_name || c.name || "there";
  const tradeText = (c.trades || []).join(", ") || "your trade";
  const week = now.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" });
  const subject = bids.length
    ? `${bids.length} open government bid${bids.length === 1 ? "" : "s"} for ${tradeText}, week of ${week}`
    : `No new bids for ${tradeText} this week (${week})`;

  const fmtCloses = (s) => s ? s.replace(/\s+/g, " ") : "See posting";
  const card = (b, i) => `
<tr><td style="padding:0 0 18px 0">
 <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3dce6;border-left:5px solid #DA0074;border-radius:8px">
  <tr><td style="padding:16px 18px">
   <div style="font:600 12px Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#7a6a80">${esc(b.agency)}${b.number ? " &middot; " + esc(b.number) : ""}</div>
   <div style="font:700 18px Arial,sans-serif;color:#3F1F46;margin:6px 0 10px">${i + 1}. ${esc(b.title)}</div>
   <table role="presentation" cellpadding="0" cellspacing="0" style="font:14px Arial,sans-serif;color:#222">
    <tr><td style="padding:2px 12px 2px 0;color:#7a6a80;white-space:nowrap">Closes</td><td style="padding:2px 0"><b>${esc(fmtCloses(b.closes))}</b></td></tr>
    ${b.prebid ? `<tr><td style="padding:2px 12px 2px 0;color:#7a6a80;white-space:nowrap">Pre-bid meeting</td><td style="padding:2px 0">${esc(b.prebid)}</td></tr>` : ""}
   </table>
   <p style="font:14px/1.55 Arial,sans-serif;color:#333;margin:12px 0 0"><b>What it is:</b> ${esc((b.description || b.summary || "See the posting.").slice(0, 600))}</p>
   ${b.howToGet ? `<p style="font:14px/1.55 Arial,sans-serif;color:#333;margin:8px 0 0"><b>How to get the bid packet:</b> ${esc(b.howToGet.replace(/\n/g, " ").slice(0, 400))}</p>` : ""}
   ${b.note ? `<p style="font:14px/1.55 Arial,sans-serif;color:#3F1F46;margin:8px 0 0;background:#f6f1f7;padding:8px 10px;border-radius:6px"><b>Our note:</b> ${esc(b.note)}</p>` : ""}
   <p style="margin:12px 0 0"><a href="${esc(b.url)}" style="font:600 14px Arial,sans-serif;color:#DA0074">Open the official posting &rarr;</a></p>
  </td></tr>
 </table>
</td></tr>`;

  const html = `<!doctype html><html><body style="margin:0;background:#f4f1f5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1f5"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:10px">
 <tr><td style="background:#3F1F46;border-radius:10px 10px 0 0;padding:22px 24px">
  <div style="font:700 20px Arial,sans-serif;color:#ffffff">ListingContent Co</div>
  <div style="font:13px Arial,sans-serif;color:#e8d8ec;margin-top:4px">Your bid list &middot; ${esc(tradeText)} &middot; week of ${esc(week)}</div>
 </td></tr>
 <tr><td style="padding:22px 24px 6px">
  <p style="font:16px/1.5 Arial,sans-serif;color:#222;margin:0">Hi ${esc(name)},</p>
  <p style="font:16px/1.5 Arial,sans-serif;color:#222;margin:10px 0 18px">${bids.length
    ? `We found <b>${bids.length} open bid${bids.length === 1 ? "" : "s"}</b> that fit ${esc(tradeText)}. They're sorted by closing date, soonest first.`
    : `We didn't find any open bids for ${esc(tradeText)} on the boards we checked this week. We'll keep looking and send next week's list as usual.`}</p>
 </td></tr>
 <tr><td style="padding:0 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${bids.map(card).join("")}</table></td></tr>
 <tr><td style="padding:6px 24px 22px">
  <p style="font:12px/1.5 Arial,sans-serif;color:#7a6a80;margin:0">Boards checked: ${esc(checked.join(", ") || "none")}${failed.length ? `. Couldn't reach: ${esc(failed.join(", "))}.` : "."}</p>
  <p style="font:12px/1.5 Arial,sans-serif;color:#7a6a80;margin:8px 0 0">Summaries are for convenience. Always check the official posting and its addenda before you bid. Questions? Just reply to this email.</p>
  <p style="font:12px/1.5 Arial,sans-serif;color:#7a6a80;margin:8px 0 0">ListingContent Co &middot; listingcontentco.com</p>
 </td></tr>
</table></td></tr></table></body></html>`;

  const text = [`Hi ${name},`, "", bids.length ? `${bids.length} open bid${bids.length === 1 ? "" : "s"} that fit ${tradeText}, soonest closing first:` : `No open bids for ${tradeText} this week.`, "",
    ...bids.map((b, i) => `${i + 1}. ${b.title} (${b.agency}${b.number ? ", " + b.number : ""})\n   Closes: ${fmtCloses(b.closes)}${b.prebid ? "\n   Pre-bid: " + b.prebid : ""}\n   ${b.note || ""}\n   ${b.url}`),
    "", "Always check the official posting and its addenda before you bid."].join("\n");

  return { ok: true, count: bids.length, subject, html, text, checked, failed,
    bids: bids.map(({ title, agency, number, closes, prebid, url, note, source, state, kind }) => ({ title, agency, number, closes, prebid, url, note, source, state, kind })) };
}

const list = (v) => Array.isArray(v) ? v : String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
// "nc" and "sc" in the Boards column stand for every source in that state.
const STATE_SOURCES = { nc: () => SOURCES.map((x) => x.id).concat(["nc-evp-statewide", "federal"]), sc: () => ["sc-scbo", "federal-SC"] };
const expand = (arr) => [...new Set(arr.flatMap((x) => STATE_SOURCES[String(x).toLowerCase()] ? STATE_SOURCES[String(x).toLowerCase()]() : [x]))];
const wantsScbo = (srcs) => srcs.some((x) => x === "sc-scbo");

export async function onRequestPost({ request, env }) {
  const samKey = (env && (env.SAM_API_KEY || env.sam_api_key)) || "";
  let body = {};
  const type = request.headers.get("content-type") || "";
  try {
    if (type.includes("application/json")) body = await request.json();
    else { const f = Object.fromEntries(await request.formData()); body = { key: f.key, customer: f }; }
  } catch (e) {}
  if (body.key !== KEY) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const now = new Date();

  // Batch mode: rows straight from the "Customers" sheet (first row is the header).
  if (Array.isArray(body.rows)) {
    const rows = body.rows.slice(1).filter((r) => r && r[2] && /^true|yes|y|1$/i.test(String(r[8] || "").trim()));
    const customers = rows.map((r) => ({ name: r[0], contact_name: r[1], email: String(r[2]).trim(), trades: list(r[3]), keywords: list(r[4]), exclude: list(r[5]), sources: expand(list(r[6])), plan: r[7] }))
      .filter((c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) && (c.trades.length || c.keywords.length));
    const boards = await loadBoards(SOURCES, true, samKey, now, true, customers.some((c) => wantsScbo(c.sources)));
    const reports = [];
    for (const c of customers) {
      const r = await buildReport(c, boards, now);
      reports.push({ email: c.email, business: c.name || "", count: r.count, subject: r.subject, html: r.html, text: r.text });
    }
    return Response.json({ ok: true, customers: customers.length, reports, checked: boards.checked, failed: boards.failed });
  }

  // Single mode: one customer profile.
  const c = body.customer || {};
  c.trades = list(c.trades); c.keywords = list(c.keywords); c.exclude = list(c.exclude); c.sources = expand(list(c.sources));
  if (!matchWords(c).length) return Response.json({ ok: false, error: "customer has no trades or keywords" }, { status: 400 });
  const wanted = c.sources.length ? SOURCES.filter((s) => c.sources.includes(s.id)) : SOURCES;
  const useEvp = !c.sources.length || c.sources.some((x) => /^nc-evp/.test(x));
  const useSam = !c.sources.length || c.sources.some((x) => /^federal/.test(x));
  const r = await buildReport(c, await loadBoards(wanted, useEvp, samKey, now, useSam, wantsScbo(c.sources)), now);
  return Response.json(r);
}

// Owner check: GET ?key=...&probe=evp shows what the eVP reader sees.
export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  if (u.searchParams.get("key") !== KEY) return new Response("Method not allowed", { status: 405 });
  if (u.searchParams.get("probe") === "report") {
    // Dry run for one made-up profile: returns the matches, sends nothing.
    const c = { name: u.searchParams.get("name") || "Test", contact_name: u.searchParams.get("contact") || "there", trades: list(u.searchParams.get("trades")), keywords: list(u.searchParams.get("keywords")), exclude: list(u.searchParams.get("exclude")), sources: expand(list(u.searchParams.get("sources"))) };
    const wanted = c.sources.length ? SOURCES.filter((x) => c.sources.includes(x.id)) : SOURCES;
    const key = (env && (env.SAM_API_KEY || env.sam_api_key)) || "";
    const useEvp = !c.sources.length || c.sources.some((x) => /^nc-evp/.test(x));
    const useSam = !c.sources.length || c.sources.some((x) => /^federal/.test(x));
    const r = await buildReport(c, await loadBoards(wanted, useEvp, key, new Date(), useSam, wantsScbo(c.sources)), new Date());
    if (u.searchParams.get("format") === "html") return new Response(r.html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    return Response.json({ count: r.count, subject: r.subject, checked: r.checked, failed: r.failed, bids: r.bids.map(({ title, agency, closes, prebid }) => ({ title, agency, closes, prebid })) });
  }
  if (u.searchParams.get("probe") === "scbo") {
    try {
      const l = await loadScbo();
      return Response.json({ ok: true, total: l.length, sample: l.slice(0, 8).map(({ agency, title, closes, prebid, url, howToGet }) => ({ agency, title, closes, prebid, url, howToGet })) });
    } catch (e) { return Response.json({ ok: false, error: String(e && e.message || e) }); }
  }
  if (u.searchParams.get("probe") === "sam") {
    const key = (env && (env.SAM_API_KEY || env.sam_api_key)) || "";
    if (!key) return Response.json({ ok: false, error: "SAM_API_KEY is not set yet" });
    try {
      const l = await loadSam(key, new Date());
      const byState = {};
      for (const b of l) byState[b.state || "?"] = (byState[b.state || "?"] || 0) + 1;
      return Response.json({ ok: true, total: l.length, nc: l.filter((b) => b.state === "NC").length, byState,
        sample: l.slice(0, 5).map(({ agency, title, closes, state, naics }) => ({ agency, title, closes, state, naics })) });
    } catch (e) { return Response.json({ ok: false, error: String(e && e.message || e) }); }
  }
  if (u.searchParams.get("probe") === "evp") {
    try {
      const l = await loadEvp();
      const triad = l.filter((b) => b.source === "nc-evp");
      const depts = {};
      for (const b of l) depts[b.agency] = (depts[b.agency] || 0) + 1;
      return Response.json({ ok: true, total: l.length, triad: triad.length, open: l.filter((b) => /open/i.test(b.status)).length,
        triadBids: triad.map(({ agency, title, closes, status }) => ({ agency, title, closes, status })), depts });
    } catch (e) { return Response.json({ ok: false, error: String(e && e.message || e) }); }
  }
  return new Response("Method not allowed", { status: 405 });
}

// Shared with functions/api/outreach.js (Make outreach scenarios).
export { KEY, buildReport, loadBoards, expand, wantsScbo, SOURCES };
