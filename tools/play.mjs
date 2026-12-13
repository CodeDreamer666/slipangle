// Usage: node tools/play.mjs <url> <scenario.mjs> [w] [h]
// The scenario exports default async ({page, snap, wait, ev}) => {...}
import { chromium } from 'playwright';
import path from 'node:path';
const [,, url, scen, w = '1280', h = '720'] = process.argv;
const browser = await chromium.launch({ executablePath: '/home/user/browsers/chrome-linux64/chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: +w, height: +h } });
const logs = [];
page.on('console', m => { const t = `[${m.type()}] ${m.text()}`; logs.push(t); if (m.type() === 'error' || m.text().startsWith('##')) console.log(t); });
page.on('pageerror', e => { logs.push(`[pageerror] ${e.message}`); console.log(`[pageerror] ${e.message}`); });
const t0 = Date.now();
await page.goto(url);
const wait = ms => new Promise(r => setTimeout(r, ms));
const ev = (fn, arg) => page.evaluate(fn, arg);
const snap = async (file) => { await page.screenshot({ path: file }); console.log('saved', file); };
try {
  const mod = await import(path.resolve(scen));
  await mod.default({ page, snap, wait, ev, t0 });
} catch (e) { console.log('SCENARIO ERROR', e.message); }
await browser.close();
