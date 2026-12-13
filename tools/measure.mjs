// Usage: node tools/measure.mjs <url>  -> bytes downloaded until the car is drivable
import { chromium } from 'playwright';
import zlib from 'node:zlib';
const url = process.argv[2];
const browser = await chromium.launch({ executablePath: '/home/user/browsers/chrome-linux64/chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const files = new Map();
page.on('response', async r => { try { const b = await r.body(); files.set(r.url(), { raw: b.length, gz: zlib.gzipSync(b, { level: 9 }).length }); } catch {} });
const t0 = Date.now();
await page.goto(url);
await page.waitForFunction('window.__ready === true', null, { timeout: 300000, polling: 100 });
const tReady = (Date.now() - t0) / 1000;
await page.click('#ttBtn');
await page.waitForTimeout(4000);
const sum = k => [...files.values()].reduce((a, f) => a + f[k], 0);
console.log(JSON.stringify({ tReady, n: files.size, rawMB: (sum('raw') / 1e6).toFixed(2), gzMB: (sum('gz') / 1e6).toFixed(2) }));
for (const [u, f] of [...files].sort((a, b) => b[1].raw - a[1].raw).slice(0, 12)) console.log((f.raw / 1e6).toFixed(2), (f.gz / 1e6).toFixed(2), u.replace(/^.*\/\/[^/]+/, ''));
await browser.close();
