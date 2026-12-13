// Usage: node tools/shot.mjs <url> <out.png> [w] [h] [waitExpr]
import { chromium } from 'playwright';
const [,, url, out, w = '1280', h = '720', waitExpr = 'window.__ready === true'] = process.argv;
const browser = await chromium.launch({ executablePath: '/home/user/browsers/chrome-linux64/chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: +w, height: +h } });
const logs = [];
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
await page.goto(url);
try { await page.waitForFunction(waitExpr, null, { timeout: 180000, polling: 500 }); } catch (e) { logs.push('WAIT TIMEOUT'); }
const info = await page.evaluate(() => ({ tris: window.__tris, info: window.__info }));
await page.screenshot({ path: out });
console.log(JSON.stringify(info));
console.log(logs.filter(l => !l.includes('[verbose]')).slice(0, 40).join('\n'));
await browser.close();
