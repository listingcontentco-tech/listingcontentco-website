// Cloudflare Pages Function: receives the website contact form and hands it to
// the private Worker "lcc-form-mailer" (service binding FORM_MAILER), which
// emails byron@listingcontentco.com. No key or password is involved.
// If the binding is missing or a send is refused, the message goes to the Make
// scenario "LCC - Website contact form to inbox" instead, so nothing is lost.
const HOOK = "https://hook.us2.make.com/ofmq1dujlyxvk3qis2lwnj24o58jlssc";
const TOKEN = "lcc-form-2026";

const clip = (v, n) => String(v ?? "").trim().slice(0, n);

async function sendEmail(env, lead) {
  if (!env.FORM_MAILER) return false;
  try {
    const r = await env.FORM_MAILER.fetch("https://form-mailer/", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(lead), signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) console.log("Form mailer said no", r.status, j.code || "");
    return j.ok === true;
  } catch (e) {
    console.log("Form mailer failed", String(e));
    return false;
  }
}

export async function onRequestPost({ request, env }) {
  const wantsJson = (request.headers.get("accept") || "").includes("application/json");
  let data = {};
  try {
    const type = request.headers.get("content-type") || "";
    if (type.includes("application/json")) data = await request.json();
    else data = Object.fromEntries(await request.formData());
  } catch (e) { data = {}; }

  const reply = (ok, msg, status) => wantsJson
    ? new Response(JSON.stringify({ ok, error: msg || undefined }), { status, headers: { "Content-Type": "application/json" } })
    : Response.redirect(new URL(ok ? "/?sent=1#contact" : "/?sent=0#contact", request.url).toString(), 303);

  // Honeypot: real people never fill this hidden field. Pretend it worked.
  if (clip(data.website, 200)) return reply(true, null, 200);

  const lead = {
    name: clip(data.name, 120),
    email: clip(data.email, 200),
    phone: clip(data.phone, 40),
    contact_by: clip(data.contact_by, 40),
    plan: clip(data.plan, 60),
    message: clip(data.message, 4000),
    page: clip(data.page, 100),
  };
  // Structured fields (Dec 13). The Make scenario only maps the fields above,
  // so these go at the top of the message the inbox email already shows.
  const yes = (v) => /^(yes|on|true|1)$/i.test(String(v || "").trim());
  const extra = [
    ["Company", clip(data.company, 160)],
    ["Web address", clip(data.web_address, 200)],
    ["Name on Google", clip(data.google_name, 200)],
    ["Can sign in to the profile", clip(data.profile_access, 40)],
    ["Trade", clip(data.trade, 80)],
    ["Other trades", clip(data.trades_other, 200)],
    ["Works from", clip(data.area, 160)],
    ["Travel radius", clip(data.radius, 60)],
    ["Job size", clip(data.job_size, 60)],
    ["Has", ["has_license", "has_insurance", "has_bonding"].filter((k) => yes(data[k]))
      .map((k) => ({ has_license: "state contractor license", has_insurance: "liability insurance", has_bonding: "bonding" })[k]).join(", ") || ""],
  ].filter(([, v]) => v);
  if (extra.length) {
    lead.message = extra.map(([k, v]) => `${k}: ${v}`).join("\n") + (lead.message ? "\n\nMessage:\n" + lead.message : "");
  }
  if (!lead.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) {
    return reply(false, "Please add your name and a valid email.", 400);
  }

  if (await sendEmail(env, lead)) return reply(true, null, 200);

  // TEST BRANCH ONLY: say so instead of falling back, so a test proves the email route.
  if (true) return reply(false, env.FORM_MAILER ? "Test: the mail helper refused." : "Test: the mail helper is not connected.", 502);

  try {
    const r = await fetch(HOOK, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: TOKEN, ...lead }) });
    if (!r.ok) return reply(false, "Something went wrong. Please email us instead.", 502);
  } catch (e) {
    return reply(false, "Something went wrong. Please email us instead.", 502);
  }
  return reply(true, null, 200);
}

// TEST BRANCH ONLY: says whether the mail helper is connected. Sends nothing.
export async function onRequestGet({ env }) {
  let helper = null;
  if (env.FORM_MAILER) {
    try { helper = (await env.FORM_MAILER.fetch("https://form-mailer/")).status; } catch (e) { helper = "no answer"; }
  }
  return Response.json({ connected: Boolean(env.FORM_MAILER), helper });
}
