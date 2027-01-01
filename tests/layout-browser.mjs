// The display is an immersive canvas with its widgets in icon-launched pop-ups.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import puppeteer from 'puppeteer-core';

const root = resolve('web');
const types = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.wasm':'application/wasm','.json':'application/json'};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (!url.pathname.startsWith('/dolphin_web/')) { response.writeHead(404).end(); return; }
    const file = resolve(root, decodeURIComponent(url.pathname.slice('/dolphin_web/'.length)) || 'index.html');
    if (!file.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    const body = await readFile(file);
    response.writeHead(200, {
      'content-type': types[extname(file)] || 'application/octet-stream',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
    });
    response.end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}/dolphin_web/`;
const catalog = ['The Legend of Zelda - Twilight Princess (Europe).iso', 'Xenoblade Chronicles (Europe).iso',
  'Super Mario Galaxy 2 (USA).iso', 'Wii Sports (USA).iso', 'Metroid Prime 3 - Corruption (Japan).iso']
  .map((name, i) => ({name, size:4.3e9 + i * 1e8}));

let browser;
const errors = [];
try {
  browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless:true, args:['--enable-unsafe-webgpu', ...(process.env.CI ? ['--no-sandbox'] : [])]});
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', request => request.url() === 'https://archive.org/metadata/Wii_ISO'
    ? request.respond({status:200, headers:{'access-control-allow-origin':'*','content-type':'application/json'}, body:JSON.stringify({files:catalog})})
    : request.continue());
  page.on('pageerror', error => errors.push(error.message));

  for (const viewport of [{width:1440,height:900}, {width:800,height:1000}, {width:390,height:844}]) {
    await page.setViewport(viewport);
    await page.goto(origin);
    await page.waitForFunction(() => window.DolphinLayout && document.querySelector('.library-section')?.dataset.catalogLoaded === 'true'
      && document.querySelectorAll('#libraryRows tr[data-name]').length === 5, {timeout:60000});

    const layout = await page.evaluate(() => {
      if (innerWidth >= 1440) document.querySelector('.play-area').classList.add('is-full-row');
      const bar = document.querySelector('.crt-footer').getBoundingClientRect();
      const screen = document.querySelector('.screen-viewport').getBoundingClientRect();
      return {
        width: document.documentElement.scrollWidth,
        innerWidth,
        height: innerHeight,
        bar: {left:bar.left, right:bar.right, bottom:bar.bottom, height:bar.height},
        screen: {width:screen.width, height:screen.height},
        background: getComputedStyle(document.body).backgroundColor,
        font: getComputedStyle(document.body).fontFamily
      };
    });
    assert.ok(layout.width <= layout.innerWidth, `${viewport.width}px: page should not scroll sideways`);
    assert.ok(layout.bar.left >= 0 && layout.bar.right <= viewport.width, `${viewport.width}px: toolbar fits viewport`);
    assert.ok(layout.bar.bottom <= viewport.height, `${viewport.width}px: toolbar stays on screen`);
    assert.ok(Math.abs(layout.screen.width / layout.screen.height - 4 / 3) < .02, `${viewport.width}px: default screen aspect ratio is preserved`);
    if (viewport.width >= 1440) assert.ok(layout.screen.width > 804, 'wide full-row display should grow beyond the old 804px cap');
    assert.match(layout.background, /rgb\(0, 0, 0\)/);
    assert.match(layout.font, /DM Sans/);

    for (const [button, popup, widgets] of [
      ['#openDiscButton', 'open-disc', ['game', 'library']],
      ['#saveStatesButton', 'save-states', ['savestates']],
      ['#inputSettingsButton', 'input', ['input']],
      ['#lanButton', 'lan', ['lanplay', 'lansaves']],
      ['#settingsButton', 'settings', ['settings']]
    ]) {
      await page.click(button);
      await page.waitForFunction(name => document.querySelector('#controlPanel').dataset.popup === name, {}, popup);
      const panel = await page.$eval('#controlPanel', element => {
        const box = element.getBoundingClientRect();
        return {left:box.left, right:box.right, top:box.top, bottom:box.bottom};
      });
      assert.ok(panel.left >= 0 && panel.right <= viewport.width, `${viewport.width}px: ${popup} pop-up fits horizontally`);
      assert.ok(panel.top >= 0 && panel.bottom <= viewport.height, `${viewport.width}px: ${popup} pop-up fits vertically`);
      for (const widget of widgets) {
        assert.equal(await page.$eval(`[data-widget="${widget}"]`, element => getComputedStyle(element).display !== 'none'), true,
          `${popup} pop-up shows ${widget}`);
      }
      if (popup === 'settings') {
        assert.equal(await page.$eval('#aspectSelect', element => element.closest('#settingsForm') !== null), true,
          'aspect ratio is available inside Settings');
      }
      if (popup === 'open-disc') {
        const library = await page.$eval('.library-section', element => {
          const box = element.getBoundingClientRect();
          return {left:box.left, right:box.right, tableFits:element.querySelector('.library-table-scroll').scrollWidth <= element.querySelector('.library-table-scroll').clientWidth + 1};
        });
        assert.ok(library.left >= panel.left && library.right <= panel.right + 1, `${viewport.width}px: library fits its pop-up`);
        assert.ok(library.tableFits, `${viewport.width}px: library table fits its pop-up`);
      }
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#controlPanel', element => element.classList.contains('popup-open')), false,
        'Escape closes the active pop-up');
    }
  }

  assert.deepEqual(errors, []);
  console.log('PASS: black display, DM Sans, bottom icon bar and all widget pop-ups fit desktop, tablet and phone viewports.');
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
}
