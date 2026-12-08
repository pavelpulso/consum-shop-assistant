export const CHAT_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Basket agent · Consum demo</title>
<style>
:root{--ink:#1c2320;--muted:#66706b;--line:#e2e5df;--bg:#f5f6f2;--accent:#1f7a4d;--warn:#a15c00}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,sans-serif;color:var(--ink);background:var(--bg)}
#replay{display:none;background:#fff3cd;border-bottom:1px solid #e6c65c;color:#5c4400;padding:8px 20px;font-size:13px}
header{display:flex;gap:12px;align-items:center;padding:12px 20px;border-bottom:1px solid var(--line);background:#fff}
header h1{font-size:17px;margin:0 auto 0 0}header input{width:110px}
input,button,textarea{font:inherit}button{border:1px solid var(--line);background:#fff;border-radius:6px;padding:6px 12px;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button:disabled{opacity:.5}
main{display:grid;grid-template-columns:1fr 320px;gap:16px;padding:16px 20px;max-width:1200px;margin:0 auto}
#log{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px;min-height:60vh;max-height:72vh;overflow:auto}
.msg{margin:0 0 12px;white-space:pre-wrap}.msg b{display:block;font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.msg.agent{border-left:3px solid var(--accent);padding-left:10px}.msg.system{color:var(--muted);font-size:13px}
.confirm{border:1px solid #f0c890;background:#fff8ec;border-radius:8px;padding:10px 12px;margin:0 0 12px}
.confirm p{margin:0 0 8px}form{display:flex;gap:8px;margin-top:10px}form textarea{flex:1;height:52px;border:1px solid var(--line);border-radius:8px;padding:8px}
aside section{background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px;margin:0 0 12px}
aside h2{font-size:13px;margin:0 0 6px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
aside ul{margin:0;padding-left:18px}.muted{color:var(--muted);font-size:13px}
</style></head><body>
<div id="replay"><b>Replay mode.</b> Hand-authored model responses from fixtures, no Claude API call, no key. Tools, memory, cart and confirmation are the real code. Try: "Soy intolerante a la lactosa. Hazme la compra de la semana para 2." then "Haz el pedido."</div>
<header><h1>Basket agent <span class="muted">· Consum demo, never orders or pays</span></h1>
<label class="muted">user <input id="user" value="demo"></label>
<button id="newSession">New session</button><a id="traces" target="_blank">Traces</a></header>
<main><div><div id="log"></div>
<form id="form"><textarea id="text" placeholder="e.g. Soy intolerante a la lactosa. Hazme la compra de la semana para 2."></textarea><button class="primary" id="send">Send</button></form></div>
<aside><section><h2>Profile & memory</h2><div id="profile" class="muted">-</div></section>
<section><h2>Draft cart</h2><div id="cart" class="muted">-</div></section>
<section><h2>Past orders</h2><div id="orders" class="muted">-</div></section></aside></main>
<script>
const $ = id => document.getElementById(id);
let session = null;
const user = () => $('user').value.trim() || 'demo';
const api = (path, body) => fetch('/api/' + user() + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
function add(cls, who, text) { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = '<b>' + who + '</b>' + esc(text); $('log').append(d); $('log').scrollTop = 1e9; return d; }
async function refresh() {
  const s = await api('/state');
  $('replay').style.display = s.replay ? 'block' : 'none';
  $('traces').href = '/traces/' + user();
  const p = s.profile || {};
  $('profile').innerHTML = 'Diet: ' + (p.dietary?.join(', ') || 'none') + '<br>Budget: ' + (p.budget_eur ?? '-') + ' €' + (s.memory?.length ? '<ul>' + s.memory.map(m => '<li>' + esc(m) + '</li>').join('') + '</ul>' : '');
  $('cart').innerHTML = s.cart?.length ? '<ul>' + s.cart.map(l => '<li>' + esc(l.name) + ' — ' + l.quantity + ' × ' + l.price + ' €</li>').join('') + '</ul>' : 'empty';
  $('orders').innerHTML = s.orders?.length ? '<ul>' + s.orders.map(o => '<li>' + o.created_at.slice(0, 10) + ' · ' + o.lines.length + ' lines · ' + o.total + ' € · ' + o.status + '</li>').join('') + '</ul>' : 'none';
}
function show(run) {
  if (run.error && run.status !== 'completed') add('system', 'error', run.error);
  if (run.reply) add('agent', 'agent', run.reply);
  if (run.status === 'awaiting_confirmation') {
    const d = document.createElement('div'); d.className = 'confirm';
    d.innerHTML = '<p><b>Confirmation needed:</b> ' + esc(run.awaiting.summary) + '</p><p class="muted">Approving hands the basket over for you to pay on the Consum website. The agent cannot place orders or pay.</p>';
    for (const [label, approve] of [['Approve handoff', true], ['Decline', false]]) {
      const b = document.createElement('button'); b.textContent = label; if (approve) b.className = 'primary';
      b.onclick = async () => { d.querySelectorAll('button').forEach(x => x.disabled = true); add('system', 'you', approve ? 'approved in app' : 'declined in app'); show(await api('/runs/' + run.id + '/confirm', { approve })); };
      d.append(b, ' ');
    }
    $('log').append(d);
  }
  if (run.usage) add('system', 'run', run.usage.model_calls + ' model calls · ' + run.usage.tool_calls + ' tools · $' + run.usage.cost_usd.toFixed(4));
  refresh();
}
async function newSession() { session = (await api('/sessions', {})).session_id; $('log').innerHTML = ''; add('system', 'session', session + ' started; earlier sessions are remembered through profile, memory and orders.'); refresh(); }
$('newSession').onclick = newSession;
$('form').onsubmit = async e => {
  e.preventDefault(); const text = $('text').value.trim(); if (!text) return;
  if (!session) await newSession();
  $('text').value = ''; add('user', 'you', text); $('send').disabled = true;
  const thinking = add('system', 'agent', 'working…');
  try { const run = await api('/sessions/' + session + '/messages', { text }); thinking.remove(); show(run); } finally { $('send').disabled = false; }
};
$('user').onchange = () => { session = null; $('log').innerHTML = ''; refresh(); };
refresh();
</script></body></html>`;
