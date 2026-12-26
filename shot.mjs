import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' });
const p = await b.newPage({ viewport: { width: 480, height: 760 }, deviceScaleFactor: 2 });
await p.goto(`file://${process.argv[2]}`);
await p.waitForTimeout(900);
await p.screenshot({ path: process.argv[3], fullPage: true });
await b.close();
