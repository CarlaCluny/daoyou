import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import puppeteer from '/root/.npm/_npx/4b4c857f6efdfb61/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js';

const root = '/data/projects/daoyou';
const origin = 'http://localhost:38209';
const out = path.join(root, 'output/npc-actors');
const fixtures = JSON.parse(
  await fs.readFile(path.join(root, 'output/admin-ui-fixtures.json'), 'utf8'),
);
assert.equal(
  fixtures.testOnly,
  true,
  'Only isolated test fixtures are allowed',
);
assert.equal(
  fixtures.origin,
  origin,
  'Fixture must belong to the isolated preview',
);
assert.equal(typeof fixtures.admin?.cookie, 'string');
await fs.mkdir(out, { recursive: true });

const report = {
  passed: false,
  origin,
  startedAt: new Date().toISOString(),
  checks: [],
  screenshots: [],
  skipped: [
    'No NPC creation, scheduler tick, live actor changes or successful settings writes',
    'Successful mutations are covered by the separate isolated backend verification',
  ],
};
const viewports = [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];
let browser;
let page;
let stage = 'initialization';
let fault = null;
let mockedConflicts = 0;
let apiReads = 0;
const heldRequests = new Set();
const unexpectedMutations = [];
const pageErrors = [];
const check = (name, detail = {}) =>
  report.checks.push({ name, passed: true, ...detail });

async function waitText(value, timeout = 30_000) {
  await page.waitForFunction(
    (text) => document.body.innerText.includes(text),
    { timeout },
    value,
  );
}

async function clickText(value, scope = '', prefix = false) {
  const handle = await page.evaluateHandle(
    ({ value, scope, prefix }) =>
      [...document.querySelectorAll(scope + ' button')].find((element) => {
        const text = element.textContent.trim();
        return (
          element.getClientRects().length > 0 &&
          !element.disabled &&
          (prefix ? text.startsWith(value) : text === value)
        );
      }),
    { value, scope, prefix },
  );
  const element = handle.asElement();
  assert.ok(element, 'Available button: ' + value);
  await element.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await element.click();
  await handle.dispose();
}

async function waitIdle() {
  await page.waitForFunction(
    () =>
      !document.querySelector('.admin-form-page [aria-busy="true"]') &&
      !document.querySelector('dialog[open][aria-busy="true"]'),
    { timeout: 30_000 },
  );
}

async function waitReady() {
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.admin-form-page button')].some(
        (button) =>
          button.textContent.trim() === '配置行动' && !button.disabled,
      ),
    { timeout: 30_000 },
  );
  await waitIdle();
}

async function closeDrawer() {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
}

async function openSettings() {
  await clickText('配置行动');
  await page.waitForSelector('dialog[open] input[type="number"]');
}

async function saveSettings() {
  const handle = await page.evaluateHandle(() =>
    [...document.querySelectorAll('dialog[open] button')].find(
      (button) =>
        !button.disabled && button.textContent.trim().startsWith('确认保存'),
    ),
  );
  const element = handle.asElement();
  assert.ok(element, 'Settings confirmation button is visible');
  await element.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await element.click();
  await handle.dispose();
}

async function setSearch(value) {
  await page.$eval(
    '.admin-form-page input[type="search"]',
    (element, value) => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      ).set.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    },
    value,
  );
}

async function actorButton(actorName, buttonText) {
  const handle = await page.evaluateHandle(
    ({ actorName, buttonText }) => {
      const article = [
        ...document.querySelectorAll('.admin-form-page article'),
      ].find(
        (article) => article.querySelector('h3')?.textContent === actorName,
      );
      return [...(article?.querySelectorAll('button') ?? [])].find(
        (button) =>
          button.textContent.trim() === buttonText && !button.disabled,
      );
    },
    { actorName, buttonText },
  );
  const element = handle.asElement();
  assert.ok(element, 'Actor action is available: ' + buttonText);
  await element.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await element.click();
  await handle.dispose();
}

async function logDisclosure(open) {
  const handle = await page.evaluateHandle(() =>
    [...document.querySelectorAll('.admin-form-page details')].find((details) =>
      details.querySelector('summary')?.textContent.includes('最近行动记录'),
    ),
  );
  const element = handle.asElement();
  assert.ok(element, 'Logs are in a disclosure');
  if ((await element.evaluate((node) => node.open)) !== open) {
    const summary = await element.$('summary');
    await summary.evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await summary.click();
    await summary.dispose();
  }
  await element.evaluate((node) => node.scrollIntoView({ block: 'start' }));
  await handle.dispose();
}

async function layout(name, viewport) {
  const measurements = await page.evaluate(() => {
    const measure = (node) => {
      const rect = node.getBoundingClientRect();
      return {
        width: node.clientWidth,
        scrollWidth: node.scrollWidth,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    };
    return {
      viewport: { width: innerWidth, height: innerHeight },
      document: measure(document.documentElement),
      main: document.querySelector('.admin-main')
        ? measure(document.querySelector('.admin-main'))
        : null,
      dialogs: [...document.querySelectorAll('dialog[open]')].map(measure),
    };
  });
  assert.ok(
    measurements.document.scrollWidth <= measurements.viewport.width + 1,
    name + ': document must not overflow horizontally',
  );
  if (measurements.main) {
    assert.ok(
      measurements.main.scrollWidth <= measurements.main.width + 1,
      name + ': main must not overflow horizontally',
    );
  }
  for (const dialog of measurements.dialogs) {
    assert.ok(
      dialog.scrollWidth <= dialog.width + 1,
      name + ': drawer overflow',
    );
    assert.ok(
      dialog.left >= -1 && dialog.right <= viewport.width + 1,
      name + ': drawer bounds',
    );
    assert.ok(
      dialog.top >= -1 && dialog.bottom <= viewport.height + 1,
      name + ': drawer height',
    );
  }
  check(name, { source: 'real-preview', viewport, measurements });
}

async function screenshot(name) {
  await page.screenshot({
    path: path.join(out, name + '.png'),
    fullPage: false,
  });
  report.screenshots.push(name + '.png');
}

async function blockedControls() {
  const blocked = await page.evaluate(() => {
    const names = [
      '配置行动',
      '生成修士',
      '立即调度一次',
      '启用自动行动',
      '暂停全部',
    ];
    return [...document.querySelectorAll('.admin-form-page button')]
      .filter((button) => names.includes(button.textContent.trim()))
      .every((button) => button.disabled);
  });
  assert.equal(
    blocked,
    true,
    'Mutations must be disabled while data is unavailable',
  );
}

async function recover() {
  fault = null;
  for (const request of heldRequests) {
    try {
      await request.abort('aborted');
    } catch {
      // The application may have already aborted its fetch.
    }
  }
  heldRequests.clear();
  await clickText('刷新核对');
  await waitReady();
}

try {
  browser = await puppeteer.launch({
    executablePath:
      '/root/.cache/puppeteer/chrome/linux-152.0.7977.75/chrome-linux64/chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  await page.setViewport(viewports[0]);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.setCookie(
    ...fixtures.admin.cookie.split('; ').map((raw) => {
      const split = raw.indexOf('=');
      assert.ok(split > 0);
      return {
        name: raw.slice(0, split),
        value: raw.slice(split + 1),
        url: origin,
        httpOnly: true,
      };
    }),
  );
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    try {
      const url = new URL(request.url());
      if (
        url.origin !== origin ||
        !url.pathname.startsWith('/api/admin/npc-actors')
      ) {
        return await request.continue();
      }
      if (request.method() === 'GET') {
        apiReads += 1;
        if (fault === 'timeout') {
          heldRequests.add(request);
          return;
        }
        if ([401, 403, 503].includes(fault)) {
          return await request.respond({
            status: fault,
            contentType: 'application/json',
            body: JSON.stringify({
              error: 'Isolated browser verification error fixture',
            }),
          });
        }
        return await request.continue();
      }
      if (
        fault === 'conflict' &&
        request.method() === 'PATCH' &&
        url.pathname.endsWith('/settings')
      ) {
        const body = JSON.parse(request.postData());
        assert.ok(Number.isInteger(body.version) && body.version > 0);
        assert.ok(Number.isInteger(body.actionsPerDay));
        mockedConflicts += 1;
        return await request.respond({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Settings changed in another administrator session',
          }),
        });
      }
      unexpectedMutations.push({
        method: request.method(),
        path: url.pathname,
      });
      return await request.respond({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'Mutation blocked by isolated read-only browser verification',
        }),
      });
    } catch (error) {
      pageErrors.push('Interception: ' + error.message);
      try {
        await request.abort('failed');
      } catch {
        /* already resolved */
      }
    }
  });

  stage = 'authenticated dashboard';
  await page.goto(origin + '/admin/npc-actors', {
    waitUntil: 'domcontentloaded',
  });
  await waitReady();
  await waitText('游历修士');
  const dashboard = await page.evaluate(async () => {
    const response = await fetch('/api/admin/npc-actors', {
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('Preview dashboard request failed');
    return response.json();
  });
  assert.ok(
    Array.isArray(dashboard.actors) && dashboard.actors.length > 0,
    'Create isolated actor fixtures first',
  );
  assert.ok(dashboard.actors.length <= 20);
  const actor = dashboard.actors[0];
  check('authenticated dashboard and fixture scope', {
    source: 'real-preview',
    actorCount: dashboard.actors.length,
    logsAvailable: dashboard.logs.length,
    mutationWritesAllowed: false,
  });

  for (const viewport of viewports) {
    stage = 'responsive ' + viewport.width;
    await page.setViewport(viewport);
    await page.evaluate(() => {
      document.querySelector('.admin-main')?.scrollTo(0, 0);
      window.scrollTo(0, 0);
    });
    await layout('dashboard-' + viewport.width, viewport);
    await screenshot('dashboard-' + viewport.width);

    await openSettings();
    assert.equal(
      await page.$eval('dialog[open]', (node) =>
        node.classList.contains('admin-form-surface'),
      ),
      true,
    );
    await layout('settings-' + viewport.width, viewport);
    await screenshot('settings-' + viewport.width);
    await closeDrawer();

    await actorButton(actor.name, '查看详情');
    await page.waitForSelector('dialog[open]');
    await page.waitForFunction(
      (name) => document.querySelector('dialog[open] h2')?.textContent === name,
      {},
      actor.name,
    );
    await layout('details-' + viewport.width, viewport);
    await screenshot('details-' + viewport.width);
    await closeDrawer();

    await logDisclosure(true);
    const renderedLogs = await page.$$eval(
      '.admin-form-page details ol[aria-label="行动记录"] > li',
      (items) => items.length,
    );
    assert.equal(renderedLogs, Math.min(dashboard.logs.length, 50));
    await layout('logs-' + viewport.width, viewport);
    await screenshot('logs-' + viewport.width);
    await logDisclosure(false);
  }

  stage = 'name filtering';
  await setSearch(actor.name);
  await page.waitForFunction(
    (name) =>
      [...document.querySelectorAll('.admin-form-page article h3')].every(
        (heading) => heading.textContent.includes(name),
      ) && document.querySelectorAll('.admin-form-page article').length > 0,
    {},
    actor.name,
  );
  await setSearch('不存在的验收修士' + Date.now());
  await waitText('没有找到匹配的修士');
  assert.equal(
    await page.$$eval('.admin-form-page article', (nodes) => nodes.length),
    0,
  );
  await setSearch('');
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll('.admin-form-page article').length === count,
    {},
    dashboard.actors.length,
  );
  check('name filter, empty results and reset', { source: 'real-preview' });

  stage = 'main control confirmation';
  await clickText(dashboard.settings.enabled ? '暂停全部' : '启用自动行动');
  await page.waitForSelector('dialog[open]');
  await waitText(
    dashboard.settings.enabled ? '确认暂停后续行动' : '确认启用后续行动',
  );
  await closeDrawer();
  const pausedActor = dashboard.actors.find(
    (item) => !item.enabled && item.state !== '道身已逝',
  );
  if (pausedActor) {
    await actorButton(pausedActor.name, '核对并恢复');
    await page.waitForSelector('dialog[open]');
    await waitText('结果未确认的旧行动不会重放');
    await closeDrawer();
  }
  check('global confirmation and review-before-resume', {
    source: 'real-preview',
    pausedActorAvailable: Boolean(pausedActor),
    committed: false,
  });

  stage = 'form limits';
  await openSettings();
  await page.evaluate(() => {
    const label = [...document.querySelectorAll('dialog[open] label')].find(
      (node) => node.textContent.includes('每名每日行动上限'),
    );
    const input = label?.querySelector('input[type="number"]');
    if (!input) throw new Error('Action limit field is missing');
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    ).set.call(input, '0');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(
    () => !document.querySelector('dialog[open] form').checkValidity(),
  );
  await saveSettings();
  assert.equal(unexpectedMutations.length, 0);
  await closeDrawer();
  check('invalid daily quota does not submit', { source: 'real-preview' });

  stage = 'optimistic conflict';
  fault = 'conflict';
  await openSettings();
  await saveSettings();
  await waitText('数据已发生变化，已重新加载');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await waitReady();
  assert.equal(mockedConflicts, 1);
  fault = null;
  check('409 refreshes data and asks for review', {
    source: 'mock-error',
    successfulWrites: 0,
  });

  stage = '503 and retry';
  fault = 503;
  await clickText('刷新');
  await waitText('服务器暂时繁忙');
  await waitIdle();
  await blockedControls();
  await screenshot('error-503');
  await recover();
  check('503 ends loading, blocks writes and retries', {
    source: 'mock-error',
  });

  stage = 'offline recovery';
  await page.setOfflineMode(true);
  await waitText('当前网络已断开');
  await blockedControls();
  await screenshot('offline');
  await page.setOfflineMode(false);
  await waitReady();
  await page.waitForFunction(
    () => !document.body.innerText.includes('当前网络已断开'),
  );
  check('offline controls and automatic reconnect refresh', {
    source: 'browser-offline',
  });

  for (const status of [401, 403]) {
    stage = 'authorization ' + status;
    fault = status;
    await clickText('刷新');
    await waitText(
      status === 401
        ? '登录已过期，请重新登录后台'
        : '当前账号没有管理游历修士的权限',
    );
    await waitIdle();
    await blockedControls();
    assert.equal(
      await page.$$eval('.admin-form-page article', (nodes) => nodes.length),
      0,
    );
    await recover();
    check(status + ' clears stale actor data and blocks writes', {
      source: 'mock-error',
    });
  }

  stage = 'read timeout';
  fault = 'timeout';
  await clickText('刷新');
  await waitText('刷新中…');
  await waitText('读取超时，当前显示的数据可能已过期', 27_000);
  await waitIdle();
  await blockedControls();
  assert.ok(heldRequests.size > 0);
  await recover();
  check('20 second timeout stops loading and supports retry', {
    source: 'mock-timeout',
  });

  assert.deepEqual(unexpectedMutations, []);
  assert.deepEqual(pageErrors, []);
  report.passed = true;
  report.apiReads = apiReads;
  report.mockedConflicts = mockedConflicts;
  report.unexpectedMutations = unexpectedMutations;
  report.pageErrors = pageErrors;
} catch (error) {
  report.failure = { stage, message: error.message };
  report.pageErrors = pageErrors;
  report.unexpectedMutations = unexpectedMutations;
  if (page) {
    try {
      await screenshot('failure');
    } catch {
      /* page may have closed */
    }
  }
  process.exitCode = 1;
} finally {
  fault = null;
  for (const request of heldRequests) {
    try {
      await request.abort('aborted');
    } catch {
      /* already resolved */
    }
  }
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  await fs.writeFile(
    path.join(out, 'browser-verification.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  console.log(
    JSON.stringify({
      passed: report.passed,
      checks: report.checks.length,
      screenshots: report.screenshots.length,
      failure: report.failure ?? null,
      output: 'output/npc-actors/browser-verification.json',
    }),
  );
}
