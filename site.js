// Sends the site's forms to /api/contact without leaving the page.
{
const all = (s) => [...document.querySelectorAll(s)];
all('form[action="/api/contact"]').forEach((f) => {
  const out = f.querySelector('output'), b = f.querySelector('button'), label = b.textContent;
  const say = (t, bad) => { out.textContent = t; out.classList.toggle('err', !!bad); };
  f.addEventListener('submit', (e) => {
    e.preventDefault(); say('');
    if (!f.elements.name.value.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.elements.email.value.trim())) return say('Please add your name and a full email address.', true);
    b.disabled = true; b.textContent = 'Sending';
    fetch('/api/contact', { method: 'POST', headers: { Accept: 'application/json' }, body: new FormData(f) })
      .then((r) => r.json().then((j) => { if (!r.ok || !j.ok) throw 0; }))
      .then(() => { f.reset(); say(f.dataset.done || 'Got it. We answer within 1 business day.'); })
      .catch(() => say('That did not go through. Please try again, or email byron@listingcontentco.com.', true))
      .finally(() => { b.disabled = false; b.textContent = label; });
  });
});
// Buttons that ask for one thing pre-fill the form.
all('[data-want]').forEach((a) => a.addEventListener('click', () => { const w = document.getElementById('want'); if (w) w.value = a.dataset.want;
  const m = document.getElementById('mail'); if (m) { m.href = 'mailto:byron@listingcontentco.com?subject=' + encodeURIComponent(a.dataset.want); document.getElementById('reach-h').textContent = 'Email us for ' + a.dataset.want.replace(/^A /, 'a '); } }));
// Back from a send without JavaScript.
const sent = new URLSearchParams(location.search).get('sent'), out = document.querySelector('#ask output');
if (sent && out) out.textContent = sent === '1' ? 'Got it. We answer within 1 business day.' : 'That did not go through. Please email byron@listingcontentco.com.';
}
