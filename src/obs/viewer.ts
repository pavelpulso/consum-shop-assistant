import type { RunState, Span } from '../store/user-store.ts';

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function spanRow(s: Span, t0: number, total: number): string {
  const left = ((Date.parse(s.started_at) - t0) / total) * 100;
  const width = Math.max(0.5, (s.duration_ms / total) * 100);
  const a = s.attrs as Record<string, any>;
  const detail = s.kind === 'model'
    ? `${a.input_tokens} in · ${a.output_tokens} out · ${a.cache_read_tokens} cached · $${a.cost_usd} · ${a.stop_reason}${a.tool_calls?.length ? ` → ${a.tool_calls.join(', ')}` : ''}`
    : s.kind === 'tool'
      ? `${a.permission ?? ''} ${a.input ? esc(JSON.stringify(a.input)) : ''}${a.approved !== undefined ? ` approved=${a.approved}` : ''}`
      : `${a.steps} steps · $${a.usage?.cost_usd ?? 0}${a.error ? ` · ${esc(a.error)}` : ''}`;
  return `<tr class="${s.kind} ${esc(s.status)}">
  <td>${esc(s.kind)}</td><td>${esc(s.name)}</td><td>${esc(s.status)}</td><td class="num">${Math.round(s.duration_ms)} ms</td>
  <td class="bar"><span style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></span></td>
  <td class="detail">${detail}${s.kind === 'tool' && a.output ? `<details><summary>output</summary><pre>${esc(a.output)}</pre></details>` : ''}</td></tr>`;
}

export function renderTraces(runs: { run: RunState; spans: Span[] }[], title = 'Agent traces'): string {
  const sections = runs.map(({ run, spans }) => {
    const t0 = Date.parse(run.created_at);
    const end = Math.max(t0 + 1, ...spans.map(s => Date.parse(s.started_at) + s.duration_ms));
    const u = run.usage;
    return `<section>
<h2>${esc(run.id)} <small>${esc(run.status)} · ${esc(run.created_at)} · session ${esc(run.session_id)}</small></h2>
<p class="sum">${u.model_calls} model calls · ${u.tool_calls} tool calls · ${u.input} in / ${u.output} out tokens · ${u.cache_read} cache read · <b>$${u.cost_usd.toFixed(4)}</b> · ${((end - t0) / 1000).toFixed(1)} s</p>
${run.reply ? `<blockquote>${esc(run.reply)}</blockquote>` : ''}
<table><thead><tr><th>kind</th><th>name</th><th>status</th><th>duration</th><th>timeline</th><th>details</th></tr></thead>
<tbody>${spans.map(s => spanRow(s, t0, end - t0)).join('')}</tbody></table></section>`;
  }).join('\n');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1d2330;background:#f7f7f4}
h1{font-size:20px}h2{font-size:15px;margin:0 0 4px}h2 small{font-weight:400;color:#667}
section{background:#fff;border:1px solid #e3e3dc;border-radius:8px;padding:14px 16px;margin:0 0 16px}
.sum{color:#445;margin:4px 0 8px}blockquote{margin:6px 0 10px;padding:6px 10px;border-left:3px solid #f58220;background:#fff8f1;white-space:pre-wrap}
table{border-collapse:collapse;width:100%}td,th{padding:4px 6px;border-top:1px solid #eee;text-align:left;vertical-align:top}
th{font-weight:600;color:#556}.num{text-align:right;white-space:nowrap}
.bar{width:22%;position:relative}.bar span{position:absolute;top:7px;height:8px;border-radius:2px;background:#6b8afd}
tr.tool .bar span{background:#2bb673}tr.run .bar span{background:#c4c4c4}tr.denied td,tr.error td{color:#b42318}tr.declined td{color:#946200}
.detail{font-family:ui-monospace,monospace;font-size:12px;word-break:break-word}pre{white-space:pre-wrap;max-height:240px;overflow:auto;background:#f4f4f0;padding:6px}
</style></head><body><h1>${esc(title)}</h1>${sections || '<p>No runs yet.</p>'}</body></html>`;
}
