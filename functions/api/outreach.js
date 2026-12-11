// Cloudflare Pages Function: the brain of LCC's automated prospect outreach.
// Called only by Byron's Make scenarios (shared key). It sends nothing itself:
//   mode "plan"  -> which first emails and follow-ups go out today, with their text
//   mode "reply" -> what to do with one prospect's reply (approved templates only)
// Every message comes from a fixed, approved template. Before anything is returned
// for sending, check() makes sure it only names approved prices and makes no other
// offer; if a check fails, the reply goes to Byron instead.

import { KEY, buildReport, loadBoards, expand, wantsScbo, SOURCES } from "./bid-report.js";

// ---------- Byron's approved settings (Dec 8, 2026) ----------
const SCHEDULE = [
  // [from (inclusive, YYYY-MM-DD), new first emails per weekday]
  ["2026-12-08", 20],
  ["2026-12-22", 0], // holiday pause: no new emails and no follow-ups Dec 22 - Jan 2
  ["2027-01-05", 30],
];
const PAUSE = [["2026-12-22", "2027-01-04"]]; // nothing at all goes out on these dates (end exclusive)
const FU1_DAYS = 3;   // follow-up 1: 3 days after the first email
const FU2_DAYS = 7;   // follow-up 2: a week after follow-up 1
const FU3_DAYS = 17;  // follow-up 3: a short last note, 17 days after the first email
const FU_DAILY_MAX = 40; // Byron, Dec 11: at most 40 follow-ups a weekday, oldest first; the rest roll to the next weekday
// Byron's yes to the new follow-up 2 opener and follow-up 3 text (asked Dec 8). Until then follow-up 3
// doesn't go out and follow-up 2 keeps the wording he already saw.
const NEW_FU_TEXT_APPROVED = true; // Dec 8: Byron said to follow what the data says
const LATER_DAYS = 30;     // "not now": check back once after 30 days
const WEEKLY_ASK_DAYS = 5; // "want this every week?": 5 days after their free list, if they went quiet
const PRICES = ["$99", "$199", "$349", "$49.50", "$99.50", "$174.50"]; // plan prices and 50%-off first months
// Byron's mailing address (required in marketing email). PMB: his box number at the store, once he gives it.
const PMB = "";
const ADDRESS = `5164 Reidsville Rd${PMB ? " PMB " + PMB : ""}, Walkertown, NC 27051`;
// Zero-width spaces between the parts, so Gmail is less likely to turn the address into a map link.
// They don't show, so it still reads as the full address.
const ADDRESS_NOLINK = ADDRESS.replace(/ /g, "\u200b \u200b").replace(/(\d)(\d)/g, "$1\u200b$2").replace(/,/g, "\u200b,");
const SIGN = "BJ Thomas\nListingContent Co";
const STOP_LINE = 'Reply "stop" and I won\'t email you again.';
const FOOT = `${SIGN}\n\n${STOP_LINE}\n${ADDRESS_NOLINK}`;
const BYRON = "byron@listingcontentco.com";
const ACC = "6343690000000008002"; // Zoho Mail account of byron@listingcontentco.com
// Ready-made Zoho Mail API request bodies, so Make only passes them through.
const zohoMail = (to, subject, content, format = "plaintext", reply = false) =>
  JSON.stringify({ fromAddress: BYRON, toAddress: to, subject, content, mailFormat: format, ...(reply ? { action: "reply" } : {}) });
// Make adds the API paths and these JSON strings to its calls.
function wire(x, msgId) {
  if (x.values) x.valuesJson = JSON.stringify({ values: [x.values] });
  if (x.dne) x.dneJson = JSON.stringify({ values: [x.dne] });
  if (x.confirmBody) x.confirmZoho = zohoMail(x.cancelEmail, x.confirmSubject, x.confirmBody, "plaintext", true);
  if (x.action === "cancel") x.replyPath = `/accounts/${ACC}/messages/${msgId}`;
  if (x.waitlist) x.waitlistJson = JSON.stringify({ values: [x.waitlist] });
  if (x.notify) x.notifyZoho = zohoMail(BYRON, x.notify.subject, x.notify.body);
  if (x.action === "reply") { x.replyPath = `/accounts/${ACC}/messages/${msgId}`; x.replyZoho = zohoMail(x.from, x.replySubject, x.replyBody, x.format === "html" ? "html" : "plaintext", true); }
  return x;
}

// Sheet "Outreach" columns, 0-based here.
// A email, B greeting, C company, D trade, E region (nc, sc or both), F status, G first_sent,
// H first_msg_id, I first_subject, J fu1_sent, K fu2_sent, L last_reply, M notes
const C = { email: 0, greeting: 1, company: 2, trade: 3, region: 4, status: 5, first_sent: 6, first_msg_id: 7, first_subject: 8, fu1_sent: 9, fu2_sent: 10, last_reply: 11, notes: 12, city: 13 };

const TRADE_WORD = { cleaning: "cleaning", mowing: "mowing and grounds", roofing: "roofing", hvac: "HVAC", electrical: "electrical", plumbing: "plumbing", painting: "painting", flooring: "flooring", fencing: "fencing", "general repairs": "repair and renovation" };
const REGION = {
  nc: { sources: "nc", short: "NC", long: "North Carolina" },
  sc: { sources: "sc", short: "SC", long: "South Carolina" },
  both: { sources: "nc,sc", short: "the Carolinas", long: "North and South Carolina" },
};

const lc = (s) => String(s || "").trim().toLowerCase();
const cell = (r, k) => String((r || [])[C[k]] || "").trim();
const regionOf = (r) => { const v = lc(cell(r, "region")); return REGION[/both|nc.*sc|sc.*nc|carolinas/.test(v) ? "both" : v === "sc" ? "sc" : "nc"]; };
const tradeOf = (r) => { const t = lc(cell(r, "trade")); return TRADE_WORD[t] ? t : (t.includes("mow") || t.includes("lawn") || t.includes("ground") ? "mowing" : t.includes("clean") || t.includes("janitor") ? "cleaning" : t); };
const greetingOf = (r) => cell(r, "greeting") || "Hi there";
const nameOf = (r) => { const g = greetingOf(r).replace(/^hi\s+/i, ""); return / team$/i.test(g) || !g ? "there" : g; };
const day = (s) => { const m = String(s || "").match(/(\d{4})-(\d{2})-(\d{2})/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; };
const daysBetween = (a, b) => Math.round((day(b) - day(a)) / 86400000);

function etToday(now = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now);
  const g = (t) => (p.find((x) => x.type === t) || {}).value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, weekday: g("weekday") };
}
const paused = (d) => PAUSE.some(([a, b]) => d >= a && d < b);
const dailyNew = (d) => SCHEDULE.filter(([from]) => d >= from).map(([, n]) => n).pop() || 0;

// "1/12/2027 2:00 PM" -> "Jan 12 at 2 PM"
function shortClose(s) {
  const m = String(s || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM))?/i);
  if (!m) return "";
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m[1] - 1];
  if (!m[4]) return `${mon} ${+m[2]}`;
  const t = m[5] === "00" ? `${+m[4]} ${m[6].toUpperCase()}` : `${+m[4]}:${m[5]} ${m[6].toUpperCase()}`;
  return `${mon} ${+m[2]} at ${t === "12 PM" ? "noon" : t}`;
}
const tidy = (t) => String(t || "").replace(/\s+/g, " ").replace(/^(rfp|rfq|ifb|itb|bid)\s*#?\s*[\w-]*\d[\w-]*\s*[-:–]?\s*/i, "").trim().slice(0, 90);

// Every outgoing message passes this check. Returns "" when fine, or why not.
function check(body) {
  const amounts = String(body).match(/\$\s?\d[\d,]*(\.\d+)?/g) || [];
  const bad = amounts.filter((a) => !PRICES.includes(a.replace(/\s/g, "")));
  if (bad.length) return "names a price that isn't approved: " + bad.join(", ");
  if (/\b\d{3}[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(body)) return "contains a phone number";
  if (/\b(guarantee|guaranteed|promise you|refund|free forever|lifetime)\b/i.test(body)) return "makes a promise that isn't approved";
  if (/% off/i.test(body) && !/50% off your first month/i.test(body)) return "names a discount that isn't approved";
  if (!/ListingContent Co/.test(body)) return "is missing the sign-off";
  return "";
}

// How many open bids this week's report finds for their trade and region (0 if it can't tell).
async function countBids(r, now, boardsCache) {
  try {
    const trade = tradeOf(r), reg = regionOf(r), sources = expand(reg.sources.split(","));
    const key = sources.join(",");
    if (!boardsCache[key]) {
      const wanted = SOURCES.filter((s) => sources.includes(s.id));
      boardsCache[key] = loadBoards(wanted, sources.some((x) => /^nc-evp/.test(x)), boardsCache.__samKey, now, sources.some((x) => /^federal/.test(x)), wantsScbo(sources));
    }
    const rep = await buildReport({ name: cell(r, "company"), contact_name: nameOf(r), trades: [trade], keywords: [], exclude: [], sources, noDetails: true }, await boardsCache[key], now);
    return rep.bids.length;
  } catch (e) { return 0; }
}

// ---------- first email: built from this week's live bids ----------
// What kind of work a bid is, in a couple of plain words, from its title.
const WORK = [
  [/pressure ?wash|power ?wash/i, "Pressure washing"], [/window clean/i, "Window cleaning"], [/janitor|custodi|cleaning/i, "Janitorial"],
  [/mow|grass|turf|grounds|landscap/i, "Mowing and grounds"], [/tree (trim|remov|serv)/i, "Tree work"], [/roof/i, "Roofing"],
  [/hvac|heating|air condition|chiller|boiler|mechanical/i, "HVAC"], [/electric|lighting|generator/i, "Electrical"],
  [/plumb|backflow|water heater/i, "Plumbing"], [/paint/i, "Painting"], [/floor|carpet|tile/i, "Flooring"], [/fenc/i, "Fencing"],
  [/renovat|repair|upfit|construct/i, "Repairs and renovation"],
];
const workOf = (title, word) => (WORK.find(([re]) => re.test(title)) || [null, word.charAt(0).toUpperCase() + word.slice(1)])[1];
const shortAgency = (a) => String(a || "").replace(/\s*\(federal\)$/, "").replace(/^Department of /i, "Dept. of ").replace(/\bDepartment of\b/gi, "Dept. of").replace(/\s+/g, " ").trim();
const SHORT_STATE = { NC: "NC", SC: "SC" };
// "Janitorial Services Base+4 - Florence SC" -> "Florence, SC"; "Janitorial Services at Cohen Campbell" -> "Cohen Campbell"
function siteOf(title) {
  const t = tidy(title);
  const city = t.match(/\b([A-Z][a-z]+(?: [A-Z][a-z]+)?),? (SC|NC)\b/);
  if (city) return `${city[1]}, ${city[2]}`;
  const at = t.match(/\b(?:at|for the)\s+([A-Z0-9][\w.'&-]*(?:\s+[A-Z0-9][\w.'&-]*){0,4})/);
  if (at) return at[1].replace(/\s+(Svs|Svcs|Services?)$/i, "");
  const lead = t.match(/^((?:\d+\w*\s+)?[A-Z][\w.'&-]*(?:\s+[A-Z][\w.'&-]*){1,4}?)\s+(?:Janitorial|Custodial|Cleaning|Roof|HVAC|Mowing|Grounds|Electrical|Plumbing|Painting|Flooring|Fenc)/);
  return lead ? lead[1] : "";
}
function bidLine(b, word) {
  const st = b.source === "sc-scbo" ? "SC" : b.source === "federal" ? (SHORT_STATE[b.state] || b.state || "") : "NC";
  const work = workOf(b.title, word), site = siteOf(b.title), ag = shortAgency(b.agency);
  let who;
  if (b.source === "federal") who = site && /, (NC|SC)$/.test(site) ? `federal site in ${site}` : `federal site${st ? " in " + st : ""}${site ? " (" + site + ")" : ""}`;
  else {
    const agWords = ag.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 4 && !/^(county|department|services?)$/.test(w));
    const showSite = site && !agWords.some((w) => site.toLowerCase().includes(w));
    who = `${ag}${showSite ? " (" + site + ")" : ""}${/\b(NC|SC)\b/.test(ag) ? "" : ", " + st}`;
  }
  const due = shortClose(b.closes);
  return `${work}, ${who}${due ? ": due " + due.replace(" at ", ", ") : ""}`;
}
// "Dec 15" + "Dec 18" -> "Dec 15 to 18"
function dueRange(bids) {
  const ds = bids.map((b) => String(b.closes).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/)).filter(Boolean).map((m) => [+m[3], +m[1], +m[2]]).sort((x, y) => (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]));
  if (!ds.length) return "";
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [a, z] = [ds[0], ds[ds.length - 1]];
  if (a.join() === z.join()) return `due ${M[a[1] - 1]} ${a[2]}`;
  return a[1] === z[1] ? `due ${M[a[1] - 1]} ${a[2]} to ${z[2]}` : `due ${M[a[1] - 1]} ${a[2]} to ${M[z[1] - 1]} ${z[2]}`;
}
const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// A plain, personal-looking HTML email: normal-size text, no images, address in small gray print.
function plainHtml(paragraphs) {
  const p = (t) => `<p style="margin:0 0 14px">${t}</p>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#222">` +
    paragraphs.map((x) => Array.isArray(x) ? `<p style="margin:0 0 14px">${x.map(esc).join("<br>")}</p>` : p(esc(x))).join("") +
    `<p style="margin:0 0 14px">${esc("BJ Thomas")}<br>${esc("ListingContent Co")}</p>` +
    `<p style="margin:18px 0 0;font-size:12px;line-height:1.4;color:#888">${esc(STOP_LINE)}<br>${esc(ADDRESS_NOLINK)}</p></div>`;
}

const WHY_TRADE = { cleaning: "cleaning", mowing: "mowing and grounds work", roofing: "roofing", hvac: "HVAC work", electrical: "electrical work", plumbing: "plumbing", painting: "painting", flooring: "flooring", fencing: "fencing", "general repairs": "repairs and renovation" };
// City from the prospect's own row: column N, or a [city:...] tag in notes. Never guessed.
function cityOf(r) {
  const raw = cell(r, "city") || (cell(r, "notes").match(/\[city:([^\]]+)\]/i) || [])[1] || "";
  const c = String(raw).replace(/<[^>]*>/g, "").replace(/[^A-Za-z .'-]/g, "").replace(/\s+/g, " ").trim();
  return c.length >= 2 && c.length <= 30 ? c : "";
}

async function firstEmail(r, now, boardsCache) {
  const trade = tradeOf(r), reg = regionOf(r), word = TRADE_WORD[trade] || trade;
  const sources = expand(reg.sources.split(","));
  const key = sources.join(",");
  if (!boardsCache[key]) {
    const wanted = SOURCES.filter((s) => sources.includes(s.id));
    boardsCache[key] = loadBoards(wanted, sources.some((x) => /^nc-evp/.test(x)), boardsCache.__samKey, now, sources.some((x) => /^federal/.test(x)), wantsScbo(sources));
  }
  const report = await buildReport({ name: cell(r, "company"), contact_name: nameOf(r), trades: [trade], keywords: [], exclude: [], sources, noDetails: true }, await boardsCache[key], now);
  // Byron, Dec 11: leave out bids that close within 7 days of the send date.
  const today = etToday(now).date;
  const soon = report.bids.filter((b) => { const m = String(b.closes).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return !m || daysBetween(today, `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`) > 7; });
  const pick = soon.slice(0, 4);
  if (pick.length < 2) return { skip: `only ${pick.length} open ${word} bid${pick.length === 1 ? "" : "s"} with time to bid` };
  const winter = [11, 12, 1, 2].includes(new Date(now).getUTCMonth() + 1) && trade === "mowing";
  const states = [...new Set(pick.map((b) => b.source === "sc-scbo" ? "SC" : b.source === "federal" ? b.state : "NC").filter((x) => x === "NC" || x === "SC"))].sort();
  const n = pick.length, where = states.length === 1 ? states[0] : "NC and SC", due = dueRange(pick);
  const subject = `${n} ${winter ? "mowing and grounds contracts" : word + " bids"} open in ${where}${due ? ", " + due : ""}`;
  const opener = winter
    ? `Most of next year's government mowing and grounds contracts get bid over the winter. These ${n} are taking bids right now:`
    : `These ${n} government ${word} jobs are taking bids right now:`;
  const lines = pick.map((b) => "• " + bidLine(b, word));
  const intro = "I'm BJ, and I run ListingContent Co here in the Triad. Every Monday I check the state, local and federal bid boards and send small contractors only the jobs in their trade, with a short summary of each.";
  const ask = `Want this week's ${word} list free? Just reply "yes."`;
  // Byron, Dec 11: one line on why them, from their own row only. No city on the row: no city in the line.
  const city = cityOf(r);
  const why = `Since your company does ${WHY_TRADE[trade] || word}${city ? " around " + city : ""}, I thought these might fit.`;
  const text = [`${greetingOf(r)},`, "", why, "", opener, "", ...lines, "", intro, "", ask, "", FOOT].join("\n");
  const html = plainHtml([`${greetingOf(r)},`, why, opener, lines, intro, ask]);
  return { subject, body: text, html };
}

function followUp(r, which, count = 0) {
  const word = TRADE_WORD[tradeOf(r)] || tradeOf(r);
  const text = which === 1
    ? `Following up on my note from earlier this week about open government ${word} bids. Would you like the full list of ${word} bids open in the Carolinas this week? It's free, with a plain-English summary of each one. Just reply "yes" and I'll send it.`
    : which === 2
    ? (count >= 2
      ? `This week I found ${count} open government ${word} bids in ${regionOf(r).long}. Want the list? It's free. Just reply "yes".`
      : `New government ${word} bids get posted in ${regionOf(r).long} every week. Want this week's list? It's free. Just reply "yes".`)
    : `Last note from me, and then I'll leave you be. If you ever want this week's open government ${word} bids in the Carolinas, just reply "yes" and I'll send the list free.`;
  return `${greetingOf(r)},\n\n${text}\n\n${FOOT}`;
}

function checkBack(r) {
  const word = TRADE_WORD[tradeOf(r)] || tradeOf(r);
  return `${greetingOf(r)},\n\nChecking back like I said I would. Would you like this week's list of open government ${word} bids in the Carolinas? It's free. Just reply "yes" and I'll send it.\n\n${FOOT}`;
}

function weeklyAsk(r) {
  return `${greetingOf(r)},\n\nHope the free bid list was useful. Would you like a list like that in your inbox every Monday? Plans start at $99 a month with no contract. Just reply "yes" and I'll send you the sign-up link.\n\n${FOOT}`;
}

// Rule 10: one email to Byron listing everyone the bot handled today.
function digest(body) {
  const date = body.today || etToday().date;
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const lines = [];
  rows.forEach((r) => {
    const lr = cell(r, "last_reply");
    if (!lr.startsWith(date) || /auto-reply ignored/.test(lr)) return;
    const what = lr.slice(11).replace(/\s*#\S*/g, "").trim();
    lines.push(`- ${cell(r, "company") || cell(r, "email")} (${lc(cell(r, "email"))}): ${what}`);
  });
  const wl = {};
  (Array.isArray(body.waitlist) ? body.waitlist : []).forEach((w) => { const st = String((w || [])[2] || "").trim(); if (st) wl[st] = (wl[st] || 0) + 1; });
  const wlLine = Object.entries(wl).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
  if (!lines.length) return { ok: true, send: false, date, count: 0 };
  const text = `The reply bot handled ${lines.length} ${lines.length === 1 ? "reply" : "replies"} today (${date}):\n\n${lines.join("\n")}\n\n` +
    (wlLine ? `Waitlist by state so far: ${wlLine}.\n\n` : "") + "Anything marked \"sent to Byron\" is waiting for you in your LCC inbox.";
  return { ok: true, send: true, date, count: lines.length, notifyZoho: zohoMail(BYRON, `LCC: reply bot daily list (${lines.length})`, text) };
}

async function plan(body, env) {
  const now = new Date();
  const { date, weekday } = body.today ? { date: body.today, weekday: body.weekday || etToday(now).weekday } : etToday(now);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const dne = new Set((body.dne || []).flat().map(lc).filter(Boolean));
  // Recent inbox mail (from the sender's own Zoho read): who has written to us.
  const unread = new Map();
  if (!Array.isArray(body.inbox) && Array.isArray(body.inboxFrom)) body.inbox = body.inboxFrom.map((f, i) => ({ fromAddress: f, messageId: (body.inboxIds || [])[i] }));
  (Array.isArray(body.inbox) ? body.inbox : []).forEach((m) => { const f = lc(m && (m.fromAddress || m.from)); const id = String((m && m.messageId) || ""); if (f && id) unread.set(f, (unread.get(f) || []).concat(id)); });
  const out = { ok: true, date, weekday, sends: [], skipped: [] };
  if (["Sat", "Sun"].includes(weekday)) { out.note = "weekend: nothing goes out"; return out; }
  if (paused(date)) { out.note = "holiday pause: nothing goes out"; return out; }
  const boardsCache = { __samKey: (env && (env.SAM_API_KEY || env.sam_api_key)) || "" };
  let newLeft = dailyNew(date);
  // An email that appears on more than one row is only ever emailed from its first row.
  const firstRowOf = {};
  rows.forEach((r, i) => { const e = lc(cell(r, "email")); if (e && !(e in firstRowOf)) firstRowOf[e] = i; });
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], rowNumber = i + 2, email = lc(cell(r, "email")), status = lc(cell(r, "status"));
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    if (dne.has(email) || firstRowOf[email] !== i) continue;
    // Byron, Dec 11: hold any send to someone whose reply is in the inbox and not handled yet.
    if (unread.has(email) && !unread.get(email).every((id) => cell(r, "last_reply").includes("#" + id))) { out.skipped.push({ rowNumber, email, why: "their reply is waiting for the reply bot" }); continue; }
    // Rule 11: five days after a free list, if they've gone quiet, ask once whether they want it every week.
    if (status === "replied" && !has(r, "weekly-ask") && !has(r, "50off")) {
      const sent = tagDate(r, "2ndweek") || tagDate(r, "freelist");
      const lastDay = (cell(r, "last_reply").match(/^\d{4}-\d{2}-\d{2}/) || [""])[0];
      if (sent && lastDay <= sent && daysBetween(sent, date) >= WEEKLY_ASK_DAYS) {
        const b = weeklyAsk(r);
        if (!check(b)) out.sends.push({ rowNumber, kind: "weekly-ask", to: email, subject: "Re: " + (cell(r, "first_subject") || "Government bids for your trade"), body: b, replyToMsgId: cell(r, "first_msg_id"),
          range: `Outreach!M${rowNumber}`, values: [(tags(r) + ` [weekly-ask:${date}]`).trim()] });
      }
      continue;
    }
    // Rule 16: "not now" gets one check-back 30 days later.
    if (status === "later") {
      const said = tagDate(r, "later");
      if (said && daysBetween(said, date) >= LATER_DAYS) {
        const b = checkBack(r);
        if (!check(b)) out.sends.push({ rowNumber, kind: "check-back", to: email, subject: "Re: " + (cell(r, "first_subject") || "Government bids for your trade"), body: b, replyToMsgId: cell(r, "first_msg_id"),
          range: `Outreach!F${rowNumber}:M${rowNumber}`, values: ["done", cell(r, "first_sent"), cell(r, "first_msg_id"), cell(r, "first_subject"), cell(r, "fu1_sent"), cell(r, "fu2_sent"), cell(r, "last_reply"), (tags(r) + ` [checkback:${date}]`).trim()] });
      }
      continue;
    }
    if (["stopped", "bounced", "replied", "done", "customer", "hold", "not a fit"].includes(status)) continue;
    if (status === "queued" && !cell(r, "first_sent")) {
      if (newLeft <= 0) continue;
      const m = await firstEmail(r, now, boardsCache);
      if (m.skip) { out.skipped.push({ rowNumber, email, why: m.skip }); continue; }
      const why = check(m.body);
      if (why) { out.skipped.push({ rowNumber, email, why: "check failed: " + why }); continue; }
      newLeft--;
      out.sends.push({ rowNumber, kind: "first", to: email, subject: m.subject, body: m.body, html: m.html, replyToMsgId: "",
        range: `Outreach!F${rowNumber}:I${rowNumber}`, values: ["sent", date, "__MSGID__", m.subject] });
    } else if (status === "sent" && weekday === "Fri") {
      continue; // Byron, Dec 8: a follow-up due on a Friday goes the next Monday
    } else if (status === "sent" && cell(r, "first_sent") && !cell(r, "fu1_sent") && daysBetween(cell(r, "first_sent"), date) >= FU1_DAYS) {
      const b = followUp(r, 1);
      if (check(b)) continue;
      out.sends.push({ rowNumber, kind: "fu1", to: email, subject: "Re: " + (cell(r, "first_subject") || "Government bids for your trade"), body: b, replyToMsgId: cell(r, "first_msg_id"),
        range: `Outreach!J${rowNumber}`, values: [date] });
    } else if (status === "sent" && cell(r, "fu1_sent") && !cell(r, "fu2_sent") && daysBetween(cell(r, "fu1_sent"), date) >= FU2_DAYS) {
      const b = followUp(r, 2, await countBids(r, now, boardsCache));
      if (check(b)) continue;
      out.sends.push({ rowNumber, kind: "fu2", to: email, subject: "Re: " + (cell(r, "first_subject") || "Government bids for your trade"), body: b, replyToMsgId: cell(r, "first_msg_id"),
        range: `Outreach!F${rowNumber}:K${rowNumber}`, values: [NEW_FU_TEXT_APPROVED ? "sent" : "done", cell(r, "first_sent"), cell(r, "first_msg_id"), cell(r, "first_subject"), cell(r, "fu1_sent"), date] });
    } else if (NEW_FU_TEXT_APPROVED && status === "sent" && cell(r, "fu2_sent") && !has(r, "fu3") && daysBetween(cell(r, "first_sent"), date) >= FU3_DAYS && daysBetween(cell(r, "fu2_sent"), date) >= 3) {
      const b = followUp(r, 3);
      if (check(b)) continue;
      out.sends.push({ rowNumber, kind: "fu3", to: email, subject: "Re: " + (cell(r, "first_subject") || "Government bids for your trade"), body: b, replyToMsgId: cell(r, "first_msg_id"),
        range: `Outreach!F${rowNumber}:M${rowNumber}`, values: ["done", cell(r, "first_sent"), cell(r, "first_msg_id"), cell(r, "first_subject"), cell(r, "fu1_sent"), cell(r, "fu2_sent"), cell(r, "last_reply"), (tags(r) + ` [fu3:${date}]`).trim()] });
    }
  }
  // Daily follow-up limit: keep the oldest (by first email date, then row), roll the rest to the next weekday.
  const isFu = (x) => ["fu1", "fu2", "fu3"].includes(x.kind);
  const fus = out.sends.filter(isFu);
  if (fus.length > FU_DAILY_MAX) {
    const firstOf = (x) => cell(rows[x.rowNumber - 2], "first_sent") || "9999";
    const keep = new Set(fus.slice().sort((a, b) => firstOf(a).localeCompare(firstOf(b)) || a.rowNumber - b.rowNumber).slice(0, FU_DAILY_MAX));
    out.sends = out.sends.filter((x) => {
      if (!isFu(x) || keep.has(x)) return true;
      out.skipped.push({ rowNumber: x.rowNumber, email: x.to, why: `daily follow-up limit (${FU_DAILY_MAX}): ${x.kind} goes next weekday` });
      return false;
    });
  }
  for (const x of out.sends) {
    x.zohoPath = x.replyToMsgId ? `/accounts/${ACC}/messages/${x.replyToMsgId}` : `/accounts/${ACC}/messages`;
    x.zohoBody = x.html ? zohoMail(x.to, x.subject, x.html, "html", !!x.replyToMsgId) : zohoMail(x.to, x.subject, x.body, "plaintext", !!x.replyToMsgId);
    x.valuesJson = JSON.stringify({ values: [x.values] });
  }
  return out;
}

// ---------- replies ----------
const INTENTS = ["yes", "price", "second_free", "how", "trades", "state", "new_trade", "who", "bid_help", "guarantee", "later", "cancel", "call", "not_fit", "stop", "escalate", "auto_reply", "other"];
const STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "Washington DC", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming" };
// The AI's state guess -> [code, name], or null if it isn't a US state.
function stateOf(s) {
  const t = String(s || "").replace(/[^a-z ]/gi, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!t) return null;
  for (const [k, v] of Object.entries(STATES)) if (t === k.toLowerCase() || t === v.toLowerCase()) return [k, v];
  return null;
}
// Trades the weekly list can search (cleaning .. general repairs, plus a few common names for them).
const TRADE_ALIASES = { janitorial: "cleaning", custodial: "cleaning", "pressure washing": "cleaning", "power washing": "cleaning", landscaping: "mowing", lawn: "mowing", "lawn care": "mowing", grounds: "mowing", "tree service": "mowing", roof: "roofing", "heating and air": "hvac", "air conditioning": "hvac", heating: "hvac", electric: "electrical", electrician: "electrical", plumber: "plumbing", painter: "painting", floor: "flooring", carpet: "flooring", fence: "fencing", repairs: "general repairs", renovation: "general repairs", handyman: "general repairs", construction: "general repairs" };
const cleanTrade = (s) => String(s || "").toLowerCase().replace(/[^a-z &-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);
const coveredTrade = (t) => TRADE_WORD[t] ? t : TRADE_ALIASES[t] || Object.keys(TRADE_WORD).find((k) => t.includes(k)) || Object.entries(TRADE_ALIASES).find(([k]) => t.includes(k))?.[1] || "";
const OFFER = `I'll take 50% off your first month on any plan, so Starter would be $49.50 for the first month and then $99 a month, with no contract. Just reply "deal" and I'll send you the checkout link.`;
const tags = (r) => cell(r, "notes");
const has = (r, tag) => tags(r).includes("[" + tag);
const tagDate = (r, tag) => (tags(r).match(new RegExp("\\[" + tag + ":(\\d{4}-\\d{2}-\\d{2})")) || [])[1] || "";

function guard(text, aiIntent) {
  // Plain-word rules that always win over the AI's guess.
  const t = " " + lc(text).replace(/\s+/g, " ") + " ";
  // Byron, Dec 11: anyone who asks to be removed is taken off every future send, with no step from him.
  if (/\b(unsubscribe|opt ?out|remove (me|us|our|my|this)|take (me|us|our) off|off (your|the) (list|mailing)|stop (emailing|sending|contacting|messaging)|quit (emailing|sending)|do not (email|contact|send)|don'?t (email|contact|send)|no more emails?|not interested|no thanks?|no thank you|leave (me|us) alone|spam)\b/.test(t) || /^\s*(stop|no|remove)[.!]?\s*$/i.test(text.trim().split("\n")[0])) return "stop";
  // "We don't do that work": not a fit, so no more emails either.
  if (!/\?/.test(t) && /\b(we|i) (don'?t|do not|no longer) (do|offer|provide|perform|handle|work in|bid on|take on)\b|\bnot (in|our) (that|this) (line of )?(business|field|trade)\b|\bwrong (company|business|person|contractor)\b|\bnot a (good )?fit\b/.test(t)) return "not_fit";
  if (/\b(cancel|cancell?ation|end my (subscription|plan|membership)|stop (my )?(subscription|billing|payments?|charging))\b/.test(t)) return "cancel";
  if (/\b(refund|charge ?back|terms|lawyer|attorney|legal|sue|complain|complaint|scam|spam|reported)\b/.test(t) || /\b(sign|signed|signing) (a |the |your )?contract\b|\bcontract (with you|terms?|length|commitment)\b/.test(t)) return "escalate";
  if (/\b(out of (the )?office|auto(matic)? reply|autoreply|on vacation|away until|delivery (status|failure))\b/.test(t)) return "auto_reply";
  return INTENTS.includes(aiIntent) ? aiIntent : "other";
}

function replyFor(intent, r, text) {
  const hi = `${greetingOf(r)},`;
  if (intent === "price") return `${hi}\n\nFair enough. To make it easy to try, ${OFFER}\n\n${SIGN}`;
  if (intent === "second_free") return `${hi}\n\nThanks for trying it. Can I ask what's holding you back from signing up? If it's the price, ${OFFER}\n\n${SIGN}`;
  if (intent === "how") return `${hi}\n\nEvery Monday morning I read the state, local and federal bid boards in North and South Carolina, pick out only the bids that fit your trade, and email you the list. Each bid comes with a plain-English summary, the closing date, any pre-bid meeting and a link to the official posting. You decide which ones to bid on.\n\nPlans start at $99 a month with no contract at listingcontentco.com. Would you like this week's list free? Just reply "yes".\n\n${SIGN}`;
  if (intent === "trades") return `${hi}\n\nI cover North and South Carolina: North Carolina's statewide bid site, several Triad city and county boards, South Carolina's state bid site, and federal bids in both states. Trades I match include cleaning and janitorial, mowing and grounds, roofing, HVAC, electrical, plumbing, painting, flooring, fencing and general repairs, and I can add your own keywords.\n\nWould you like this week's list for your trade free? Just reply "yes".\n\n${SIGN}`;
  if (intent === "who") return `${hi}\n\nIt's me, BJ. ListingContent Co is a small company in Walkertown, North Carolina. I read the government bid boards so contractors don't have to. Would you like this week's list for your trade free? Just reply "yes".\n\n${SIGN}`;
  if (intent === "bid_help") return `${hi}\n\nNo, I don't write or submit bids. I find the open bids that fit your trade and send each one with a plain-English summary, the deadline and any pre-bid meeting, and you bid on the ones you want. Would you like this week's list free? Just reply "yes".\n\n${SIGN}`;
  if (intent === "guarantee") return `${hi}\n\nNo, nobody can say you'll win a bid. What I do is make sure you don't miss the bids that fit your trade, so you get more chances to win work. Would you like this week's list free? Just reply "yes".\n\n${SIGN}`;
  if (intent === "later") return `${hi}\n\nNo problem. I'll check back in about a month.\n\n${SIGN}`;
  if (intent === "call") {
    const hasPhone = /\b\d{3}[\s.)-]*\d{3}[\s.-]?\d{4}\b/.test(text);
    return hasPhone ? `${hi}\n\nThanks, I'll give you a call.\n\n${SIGN}` : `${hi}\n\nSure. What's the best number to reach you, and a good time to call? I'll give you a ring.\n\n${SIGN}`;
  }
  return "";
}

// Row update for columns F..L (status .. last_reply). last_reply keeps the Zoho message id,
// so Make can skip a reply it already handled.
// notes (M) keeps tags like [50off:2026-12-09], so each offer is made once per company.
const rowUpd = (r, rowNumber, status, what, msgId, tag) => ({ range: `Outreach!F${rowNumber}:M${rowNumber}`,
  values: [lc(cell(r, "status")) === "test" ? "test" : status, cell(r, "first_sent"), cell(r, "first_msg_id"), cell(r, "first_subject"), cell(r, "fu1_sent"), cell(r, "fu2_sent"), `${etToday().date} ${what} #${msgId || ""}${(cell(r, "last_reply").match(/#\d+/g) || []).filter((x) => x !== "#" + msgId).slice(0, 5).map((x) => " " + x).join("")}`,
    (tags(r) + (tag ? ` [${tag}:${etToday().date}]` : "")).trim()] });

async function replyCore(body, env) {
  const msgId = String(body.messageId || "");
  const now = new Date();
  const from = lc(body.from), text = String(body.text || "").slice(0, 6000), subject = String(body.subject || "");
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const res = { ok: true, action: "ignore", from };
  const snippet = text.split(/\n(on .{5,80} wrote:|-{2,}\s*original message|from: )/i)[0].trim().slice(0, 1500);

  // Bounces: find which prospect the bounce is about.
  if (/mailer-daemon|postmaster/.test(from)) {
    const hit = rows.findIndex((r) => cell(r, "email") && lc(text).includes(lc(cell(r, "email"))));
    if (hit >= 0 && /(permanent|550|5\.\d\.\d|does not exist|no such user|undeliverable)/i.test(text)) {
      if (lc(cell(rows[hit], "status")) === "bounced") return { ...res, note: "already marked bounced" };
      return { ...res, action: "stop", reason: "bounced", email: lc(cell(rows[hit], "email")), ...rowUpd(rows[hit], hit + 2, "bounced", "bounced", msgId), dne: [lc(cell(rows[hit], "email")), etToday(now).date, "bounced"] };
    }
    return res;
  }
  const customers = String(body.customers || "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
  const idx = rows.findIndex((r) => lc(cell(r, "email")) === from);
  // Rule 15: a paying customer who asks to cancel. Only the email on their customer record counts.
  if (customers.includes(from)) {
    const cIntent = guard(snippet || text, lc(body.intent));
    const cNote = (why) => ({ subject: `LCC: customer ${from} needs you (${why})`, body: `Your customer ${from} wrote to your LCC inbox.\n\nWhy it's coming to you: ${why}.\n\nTheir message:\n${snippet || text}\n\nSubject: ${subject}\n\nNothing was sent to them.` });
    if (cIntent === "cancel") return { ...res, action: "cancel", cancelEmail: from, intent: "cancel",
      confirmSubject: /^re:/i.test(subject) ? subject : "Re: " + subject,
      confirmBody: `Hi,\n\nDone. I've cancelled your ListingContent Co subscription, so you won't be charged again. Your weekly bid lists keep coming until the end of the month you've already paid for.\n\nThanks for giving it a try.\n\n${SIGN}`,
      notify: cNote("they asked to cancel. Cancel their monthly plan in Stripe, then set their Customers row to inactive") };
    if (idx < 0) return cIntent === "auto_reply" ? { ...res, action: "ignore", note: "automatic reply" } : { ...res, action: "escalate", intent: cIntent, notify: cNote("a customer replied and the bot only handles cancel requests from customers") };
  }
  if (idx < 0) return { ...res, note: "not a prospect on the Outreach sheet" };
  const r = rows[idx], rowNumber = idx + 2;
  // Byron's own test row is answered only by the test scenario.
  if (lc(cell(r, "status")) === "test" && !body.test) return { ...res, note: "test row: only the test scenario answers it" };
  if (msgId && cell(r, "last_reply").includes("#" + msgId)) return { ...res, note: "already handled" };
  let intent = guard(snippet || text, lc(body.intent));
  const conf = Number(body.confidence || 0);
  if (["trades", "how", "other"].includes(intent)) {
    const ai = stateOf(body.state);
    if (ai && !["NC", "SC"].includes(ai[0])) { intent = "state"; }
  }
  if (["trades", "how", "other"].includes(intent)) {
    const t = lc(snippet || text).replace(/(north|south) carolina/g, " ");
    const named = Object.values(STATES).filter((n) => n !== "Washington" && n !== "Washington DC").sort((a, b) => b.length - a.length)
      .find((n) => new RegExp("\\b" + n.toLowerCase() + "\\b").test(t.replace(/west virginia/g, n === "Virginia" ? " " : "west virginia")));
    if (named) { intent = "state"; body.state = named; }
  }
  const notify = (why) => ({ subject: `LCC: ${cell(r, "company") || from} needs you (${why})`, body: `${cell(r, "company") || from} (${from}) replied to your bid outreach.\n\nWhy it's coming to you: ${why}.\n\nTheir message:\n${snippet || text}\n\nSubject: ${subject}\n\nNothing was sent to them. Reply from your LCC inbox.` });
  const date = etToday(now).date;
  res.rowNumber = rowNumber; res.intent = intent;

  // Rule 17: out of office and other automatic replies change nothing; they stay on the follow-up schedule.
  if (intent === "auto_reply") return { ...res, action: "ignore", note: "automatic reply", ...rowUpd(r, rowNumber, cell(r, "status"), "auto-reply ignored", msgId) };
  // A prospect who isn't a customer has nothing to cancel: treat it as asking to stop.
  if (intent === "cancel") intent = "stop";
  if (intent === "stop") return { ...res, action: "stop", reason: "asked to stop", email: from, ...rowUpd(r, rowNumber, "stopped", "asked to stop", msgId), dne: [from, date, "asked to stop"] };
  if (intent === "not_fit") return { ...res, action: "stop", reason: "not a fit", email: from, ...rowUpd(r, rowNumber, "not a fit", "marked not a fit (no reply sent)", msgId), dne: [from, date, "not a fit"] };
  if (intent === "escalate" || intent === "other" || conf < 0.7) {
    return { ...res, action: "escalate", notify: notify(intent === "escalate" ? "refund, contract or complaint" : conf < 0.7 && intent !== "other" ? "the bot wasn't sure what they meant" : "the bot has no approved answer for this"), ...rowUpd(r, rowNumber, "replied", "sent to Byron", msgId) };
  }
  if (lc(snippet).replace(/[^a-z]/g, "") === "deal") {
    return { ...res, action: "escalate", notify: notify(`they said "deal" to 50% off the first month. Send them the checkout link`), ...rowUpd(r, rowNumber, "replied", "sent to Byron", msgId) };
  }
  // A free list for their trade, as an HTML reply. tag is freelist or 2ndweek.
  const freeList = async (introText, tag, what) => {
    const trade = tradeOf(r), reg = regionOf(r), sources = expand(reg.sources.split(","));
    const wanted = SOURCES.filter((s) => sources.includes(s.id));
    const samKey = (env && (env.SAM_API_KEY || env.sam_api_key)) || "";
    const rep = await buildReport({ name: cell(r, "company"), contact_name: nameOf(r), trades: [trade], keywords: [], exclude: [], sources },
      await loadBoards(wanted, sources.some((x) => /^nc-evp/.test(x)), samKey, now, sources.some((x) => /^federal/.test(x)), wantsScbo(sources)), now);
    if (!rep.count) return { ...res, action: "escalate", notify: notify("they should get a free list, but this week's list for their trade came back empty"), ...rowUpd(r, rowNumber, "replied", "sent to Byron", msgId) };
    const intro = `<p style="font:16px/1.5 Arial,sans-serif;color:#222;margin:0 0 14px">${introText}</p>`;
    const html = rep.html.replace(/(<tr><td style="padding:22px 24px 6px">)/, `<tr><td style="padding:18px 24px 0">${intro}</td></tr>$1`);
    const why = check(introText + "\nListingContent Co");
    if (why) return { ...res, action: "escalate", notify: notify("the free list didn't pass the check: " + why), ...rowUpd(r, rowNumber, "replied", "sent to Byron", msgId) };
    return { ...res, action: "reply", format: "html", replySubject: rep.subject, replyBody: html, ...rowUpd(r, rowNumber, "replied", what, msgId, tag) };
  };
  const toByron = (why) => ({ ...res, action: "escalate", notify: notify(why), ...rowUpd(r, rowNumber, "replied", "sent to Byron", msgId) });

  if (intent === "yes") {
    // Rule 11: a yes to "want this every week?" means they want to sign up.
    if (has(r, "weekly-ask")) return toByron("they said yes to getting the list every week. Send them the checkout link");
    if (has(r, "freelist")) return toByron("they said yes again after already getting their free list");
    return freeList(`Here's this week's free list, as promised. If you'd like it every Monday, plans start at $99 a month with no contract at listingcontentco.com. Reply "stop" and I won't email you again.`, "freelist", "bot sent free list");
  }
  // Rules 6 and 9: the 50% offer goes once per company; one more free week only if they still push back after it.
  if (intent === "price" || intent === "second_free") {
    if (has(r, "2ndweek")) return toByron("they're still pushing back on price after 50% off and a second free week");
    if (has(r, "50off")) {
      const out = await freeList(`Fair enough. Here's one more week free, so you can see a few more bids for your trade. If you'd like it every Monday, plans start at $99 a month with no contract at listingcontentco.com.`, "2ndweek", "bot sent 2nd free week");
      if (out.action === "reply") out.notify = notify("they still pushed back after the 50% offer, so the bot sent one more free week (the last free one)");
      return out;
    }
  }
  // Rule 7: a state we don't cover goes on the waitlist.
  if (intent === "state") {
    const st = stateOf(body.state);
    if (!st) return toByron("they asked about an area the bot couldn't place");
    if (["NC", "SC"].includes(st[0])) { intent = "trades"; res.intent = intent; }
    else {
      const b = `${greetingOf(r)},\n\nRight now I cover North and South Carolina, and ${st[1]} is coming soon. I've added you to the waitlist and I'll email you when it's ready.\n\n${SIGN}`;
      const why = check(b);
      if (why) return toByron("the reply didn't pass the check: " + why);
      return { ...res, action: "reply", format: "text", replySubject: /^re:/i.test(subject) ? subject : "Re: " + subject, replyBody: b,
        waitlist: [from, cell(r, "company"), st[1], date], ...rowUpd(r, rowNumber, "replied", "bot waitlisted " + st[0], msgId, "waitlist-" + st[0]) };
    }
  }
  // Rule 8: a trade we don't search yet: say we'll add it and tell Byron.
  if (intent === "new_trade") {
    const asked = cleanTrade(body.trade), got = coveredTrade(asked);
    if (!asked) return toByron("they asked about a trade the bot couldn't read");
    if (got) {
      const b = `${greetingOf(r)},\n\nYes, I cover ${TRADE_WORD[got]} bids in North and South Carolina. Would you like this week's list free? Just reply "yes".\n\n${SIGN}`;
      const why = check(b);
      if (why) return toByron("the reply didn't pass the check: " + why);
      return { ...res, action: "reply", format: "text", replySubject: /^re:/i.test(subject) ? subject : "Re: " + subject, replyBody: b, ...rowUpd(r, rowNumber, "replied", "bot answered trade " + got, msgId) };
    }
    const b = `${greetingOf(r)},\n\nI don't search for ${asked} bids yet, but I can add it. I'll email you when it's set up.\n\n${SIGN}`;
    const why = check(b);
    if (why) return toByron("the reply didn't pass the check: " + why);
    return { ...res, action: "reply", format: "text", replySubject: /^re:/i.test(subject) ? subject : "Re: " + subject, replyBody: b,
      notify: notify(`they want bids for a trade we don't search yet: "${asked}". The bot told them you'll add it`), ...rowUpd(r, rowNumber, "replied", "bot noted new trade", msgId, "trade-request") };
  }
  const b = replyFor(intent, r, snippet || text);
  const why = b ? check(b) : "no template";
  if (why) return toByron("the reply didn't pass the check: " + why);
  const out = { ...res, action: "reply", format: "text", replySubject: /^re:/i.test(subject) ? subject : "Re: " + subject, replyBody: b,
    ...rowUpd(r, rowNumber, intent === "later" ? "later" : "replied", "bot answered " + intent, msgId, intent === "price" || intent === "second_free" ? "50off" : intent === "later" ? "later" : "") };
  if (intent === "call" || intent === "price" || intent === "second_free") out.notify = notify(intent === "call" ? "they want a call. Call them back" : intent === "price" ? "they said the price is high. The bot offered 50% off the first month" : "they asked for another free week. The bot asked what's holding them back and offered 50% off the first month");
  return out;
}

async function reply(body, env) {
  if (typeof body.ai === "string") {
    try { const j = JSON.parse(body.ai.replace(/^```(json)?|```$/g, "").trim()); body.intent = body.intent || j.intent; body.confidence = body.confidence || j.confidence; body.state = body.state || j.state; body.trade = body.trade || j.trade; } catch (e) {}
  }
  return wire(await replyCore(body, env), String(body.messageId || ""));
}

export async function onRequestPost({ request, env }) {
  let body = {};
  try {
    const type = request.headers.get("content-type") || "";
    body = /form-urlencoded|multipart/.test(type) ? Object.fromEntries(await request.formData()) : await request.json();
  } catch (e) { return Response.json({ ok: false, error: "send JSON or a form" }, { status: 400 }); }
  // Zoho gives the message as HTML: keep its text.
  if (body.text && /<[a-z][\s\S]*>/i.test(body.text)) body.text = String(body.text)
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<blockquote[\s\S]*$/i, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  if (body.key !== KEY) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  // Make sends sheet rows as JSON text from its "Transform to JSON" module.
  for (const k of ["rows", "dne", "waitlist", "inbox", "inboxFrom", "inboxIds"]) if (typeof body[k] === "string") { try { body[k] = JSON.parse(body[k]); } catch (e) { body[k] = []; } }
  for (const k of ["rows", "dne", "waitlist", "inbox", "inboxFrom", "inboxIds"]) if (body[k] && !Array.isArray(body[k])) body[k] = Array.isArray(body[k].values) ? body[k].values : [];
  try {
    const out = body.mode === "plan" ? await plan(body, env) : body.mode === "reply" ? await reply(body, env) : body.mode === "digest" ? digest(body) : null;
    if (out) {
      // Keep the last answer of each kind for Byron's owner check (GET ?key=...&last=plan|reply).
      const c = typeof caches !== "undefined" ? caches.default : null;
      const slim = JSON.parse(JSON.stringify(out, (k, v) => ["zohoBody", "replyZoho", "notifyZoho", "replyBody"].includes(k) && typeof v === "string" && v.length > 1500 ? v.slice(0, 1500) + "..." : v));
      if (c) await c.put(new Request("https://listingcontentco.com/__cache/outreach-last-" + body.mode), new Response(JSON.stringify(slim), { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=604800" } }));
      return Response.json(out);
    }
  } catch (e) { return Response.json({ ok: false, error: String(e && e.message || e) }, { status: 500 }); }
  return Response.json({ ok: false, error: "mode must be plan or reply" }, { status: 400 });
}

export async function onRequestGet({ request }) {
  const u = new URL(request.url);
  if (u.searchParams.get("key") !== KEY) return new Response("Method not allowed", { status: 405 });
  const c = typeof caches !== "undefined" ? caches.default : null;
  const hit = c && await c.match(new Request("https://listingcontentco.com/__cache/outreach-last-" + (u.searchParams.get("last") === "reply" ? "reply" : "plan")));
  return hit ? new Response(await hit.text(), { headers: { "Content-Type": "application/json" } }) : Response.json({ ok: false, error: "nothing yet" });
}
