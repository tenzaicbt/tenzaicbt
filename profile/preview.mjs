// Local preview: shows README.md in light and dark side by side at GitHub's README width.
// Run: node profile/preview.mjs  then open http://localhost:4173
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 4173);

// Swap each <picture> for the plain image of one mode, so both columns can be shown at once.
const forMode = (html, mode) =>
  html.replace(/<picture>([\s\S]*?)<img([^>]*)>\s*<\/picture>/g, (_, sources, attrs) => {
    const src = sources.match(new RegExp(`prefers-color-scheme: ${mode}\\)" srcset="([^"]+)"`))?.[1];
    return `<img${src ? attrs.replace(/src="[^"]*"/, `src="${src}"`) : attrs}>`;
  });

async function page() {
  const readme = (await readFile(path.join(ROOT, 'README.md'), 'utf8')).replace(/<!--[\s\S]*?-->/g, '');
  const col = (mode, bg, fg) => `
    <section style="background:${bg};color:${fg}">
      <h2>${mode} mode</h2>
      <div class="readme">${forMode(readme, mode)}</div>
    </section>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Profile preview</title>
<style>
  body{margin:0;font:14px system-ui,sans-serif;display:flex;flex-wrap:wrap;gap:0;background:#888}
  section{flex:1 1 880px;padding:24px;box-sizing:border-box;min-height:100vh}
  h2{margin:0 auto 16px;max-width:830px;font-weight:600;text-transform:capitalize;opacity:.7}
  .readme{max-width:830px;margin:0 auto}
  .readme p{margin:0 0 12px}
  .readme img{vertical-align:top}
  .bar{position:fixed;right:12px;bottom:12px;background:#000c;color:#fff;padding:8px 12px;border-radius:8px}
  .bar button{margin-left:8px}
</style></head><body>
${col('light', '#ffffff', '#1f2328')}
${col('dark', '#0d1117', '#e6edf3')}
<div class="bar">Cards loop every 10 to 14 seconds <button onclick="location.reload()">Restart</button></div>
</body></html>`;
}

const TYPES = { '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.md': 'text/plain; charset=utf-8' };

createServer(async (req, res) => {
  try {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(await page());
    }
    const file = path.join(ROOT, url);
    if (!file.startsWith(path.join(ROOT, 'profile'))) throw new Error('outside');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(PORT, () => console.log(`preview: http://localhost:${PORT}`));
