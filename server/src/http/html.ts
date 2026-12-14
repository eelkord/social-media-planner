export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Social Media Planner</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:880px;margin:2rem auto;padding:0 1rem;color:#1a1a1a;line-height:1.5}
  header{display:flex;justify-content:space-between;align-items:center;margin-bottom:2rem}
  a{color:#3b5bdb} .card{border:1px solid #e3e3e3;border-radius:10px;padding:1rem 1.25rem;margin:1rem 0}
  .plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem}
  button,.btn{background:#1a1a1a;color:#fff;border:0;border-radius:8px;padding:.5rem .9rem;cursor:pointer;text-decoration:none;display:inline-block;font:inherit}
  .muted{color:#666} code{background:#f4f4f4;padding:.1rem .3rem;border-radius:4px} input{padding:.45rem;border:1px solid #ccc;border-radius:6px;font:inherit}
  .tag{font-size:.8rem;background:#eef;padding:.1rem .45rem;border-radius:999px;margin-left:.4rem}
</style></head>
<body><header><a href="/"><strong>Social Media Planner</strong></a><nav><a href="/dashboard">Dashboard</a> · <a href="/billing">Billing</a></nav></header>
${body}
</body></html>`;
}
