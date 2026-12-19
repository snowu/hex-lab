import { newPage } from './helpers.mjs';
// Offline: after one online visit every non-AI feature works with the network off.
// The third-party part (code editor, Python runtime) needs those CDNs to be reachable while online; when they
// are not (a locked-down sandbox), those checks are reported as not run unless REQUIRE_CDN=1.
export default async function ({ url, browser, ok, section }) {
  const page = await newPage(browser, { serviceWorkers: 'allow' });
  const context = page.context();
  section('first online visit prepares the offline copy');
  await page.goto(url + '#/');
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 30000 });
  ok(true, 'the service worker controls the page after the first visit');
  await page.waitForFunction(() => { const t = document.getElementById('offline')?.textContent || ''; return t && !/downloading|setting up/.test(t); }, null, { timeout: 300000 });
  const label = await page.locator('#offline').innerText();
  const check = await page.evaluate(async () => {
    const m = await (await fetch('offline-files.json')).json(), cache = await caches.open('hex-lab-files-' + m.version);
    const files = [...Object.keys(m.core), ...Object.keys(m.extra)], missing = [];
    for (const f of files) if (!(await cache.match(new URL(f, location.href).href))) missing.push(f);
    return { total: files.length, missing };
  });
  ok(check.total > 500 && check.missing.length === 0, `every app file and kata bundle is cached (${check.total} files, missing: ${check.missing.slice(0, 3).join(', ') || 'none'})`);
  const cdnReady = /offline: ready/.test(label);
  console.log(`  (footer says "${label}")`);

  section('with the network off');
  await context.setOffline(true);
  await page.reload();
  await page.locator('#app h1, #app h2').first().waitFor({ timeout: 10000 });
  ok(await page.locator('header.top').count() === 1, 'the app loads offline');
  await page.go(url, '#/design', 600);
  ok(await page.locator('.dcard').count() > 5, 'design reps list works offline');
  await page.go(url, '#/design-questions', 600);
  ok(await page.locator('#qstart').isVisible(), 'design lab question drill works offline');
  await page.go(url, '#/plan', 600);
  ok((await page.locator('#app').innerText()).length > 200, 'plan works offline');
  await page.go(url, '#/review', 600);
  ok((await page.locator('#app').innerText()).length > 50, 'flashcards work offline');
  const lesson = await page.evaluate(() => TRACKS[0].lessons[0].id);
  await page.go(url, '#/lesson/' + lesson, 800);
  ok((await page.locator('#app').innerText()).length > 500, 'a lesson renders offline');
  await page.go(url, '#/kata/two-fer', 1500);
  ok((await page.locator('.kd-body').innerText().catch(() => '')).includes('One for you, one for me'), 'a kata loads its lazily fetched bundle offline');

  const requireCdn = process.env.REQUIRE_CDN === '1';
  if (cdnReady || requireCdn) {
    section('editor and Python offline');
    ok(cdnReady, 'third-party files (editor, fonts, Python) were downloaded: ' + label);
    ok(await page.locator('.CodeMirror').count() === 1, 'the code editor loads offline');
    ok(await page.evaluate(async () => (await (await caches.open('hex-lab-cdn-v1')).keys()).some((r) => /\/sqlite3[^/]*\.(zip|whl)$/.test(r.url))), 'the sqlite3 package for SQL exercises is cached');
    await page.locator('.run').click();
    await page.waitForSelector('.res', { timeout: 90000 }).catch(() => {});
    ok(await page.locator('.res').count() > 0, 'Python runs the kata tests offline');
  } else console.log('  (not run: editor and Python checks, the CDNs were unreachable while online)');
  await context.setOffline(false);
  ok(page.errors.filter((e) => !/CodeMirror|pyodide|Failed to fetch|offline and not cached/i.test(e) || cdnReady).length === 0, 'no unexpected browser errors: ' + page.errors.slice(0, 3).join('; '));
  await context.close();
}
