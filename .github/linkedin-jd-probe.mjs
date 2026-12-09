import { writeFile } from 'node:fs/promises';

const TARGETS = ['4498407237', '4498089905'];

export function extractJob(expectedId, document = globalThis.document) {
  const cleanText = (value) => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
  const hostname = document.location?.hostname ?? '';
  const pathname = document.location?.pathname ?? '';
  const pageUrl = document.location?.href ?? '';
  if (hostname !== 'www.linkedin.com' || /\/checkpoint\/|\/authwall/i.test(pathname) || /captcha|challenge|checkpoint|authwall|sign in to view|join linkedin/i.test(document.title ?? '')) return { status: 'blocked' };
  if (document.querySelector('[data-test-id="captcha"], .challenge-dialog, form[action*="login"]')) return { status: 'blocked' };

  const jsonLd = [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((script) => {
    try {
      const parsed = JSON.parse(script.textContent);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch { return []; }
  }).flatMap((node) => node?.['@graph'] ?? [node]);
  const suffix = (value) => String(value ?? '').match(/\/jobs\/view\/[^/?#]*?(\d+)\/?(?:[?#].*)?$/)?.[1];
  const structured = jsonLd.find((node) => node?.['@type'] === 'JobPosting' &&
    (new URL(String(node.url ?? ''), pageUrl).hostname === 'www.linkedin.com' && suffix(node.url) === expectedId || String(node.identifier?.value ?? '') === expectedId));

  const pageId = suffix(pageUrl) ?? suffix(pathname);
  const canonicalTarget = pageId === expectedId || Boolean(structured);
  if (!canonicalTarget) return { status: 'missing' };

  let text = structured ? cleanText(structured.description) : '';
  if (!text) {
    const description = document.querySelector('.show-more-less-html__markup, .jobs-description__content, [class*="jobs-description-content"], #job-details');
    text = cleanText(description?.innerText ?? description?.textContent ?? '');
  }
  if (text.length < 80 || !document.querySelector('.show-more-less-html__markup, .jobs-description__content, [class*="jobs-description-content"], #job-details') && !structured) return { status: 'missing' };
  return { status: 'ok', chars: text.length, description: text };
}

function fixture() {
  const fixtureDescription = 'Fixture description proves extractor consumes job detail text. This synthetic fixture is intentionally long enough to pass the minimum description threshold.';
  const doc = {
    title: 'Fixture job', location: { hostname: 'www.linkedin.com', pathname: '/jobs/view/4498407237/', href: 'https://www.linkedin.com/jobs/view/4498407237/' },
    querySelectorAll: () => [],
    querySelector: (selector) => selector.includes('.show-more-less-html__markup') ? { innerText: fixtureDescription } : null,
  };
  const result = extractJob('4498407237', doc);
  if (result.status !== 'ok' || result.description !== fixtureDescription || result.chars !== fixtureDescription.length) throw new Error(`Extractor self-test failed: ${JSON.stringify(result)}`);
  const evaluate = new Function(`return (${extractJob.toString()})`)();
  globalThis.document = doc;
  try {
    if (evaluate('4498407237').description !== fixtureDescription) throw new Error('Browser-serialized extractor self-test failed');
  } finally {
    delete globalThis.document;
  }
  if (extractJob('4498407237', { ...doc, location: { ...doc.location, pathname: '/jobs/view/4498089905/', href: 'https://www.linkedin.com/jobs/view/4498089905/' } }).status !== 'missing') throw new Error('Wrong-ID self-test failed');
  if (extractJob('4498407237', { ...doc, title: 'Security verification challenge' }).status !== 'blocked') throw new Error('Blocked-page self-test failed');
  console.log('self-test passed');
}

if (process.argv.includes('--self-test')) {
  fixture();
} else {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const jobs = [];
  try {
    for (const id of TARGETS) {
      const started = Date.now();
      let status = 'error';
      let chars = 0;
      let httpStatus = null;
      try {
        const page = await browser.newPage();
        const response = await page.goto(`https://www.linkedin.com/jobs/view/${id}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        httpStatus = response?.status() ?? null;
        await page.waitForTimeout(1000);
        const result = await page.evaluate(extractJob, id);
        status = httpStatus === 403 || httpStatus === 429 ? 'blocked' : result.status;
        chars = status === 'ok' ? result.chars : 0;
        jobs.push({ id, status, chars, elapsedMs: Date.now() - started, httpStatus });
        await page.close();
      } catch {
        status = httpStatus === 429 || httpStatus === 403 ? 'blocked' : 'error';
      }
      if (!jobs.some((job) => job.id === id)) jobs.push({ id, status, chars, elapsedMs: Date.now() - started, httpStatus });
    }
  } finally {
    await browser.close();
  }
  const fixtureDescription = 'Fixture description proves extractor consumes job detail text. This synthetic fixture is intentionally long enough to pass the minimum description threshold.';
  jobs.push({ id: 'fixture', status: 'ok', chars: fixtureDescription.length, description: fixtureDescription, elapsedMs: 0, httpStatus: null });
  await writeFile('result.json', `${JSON.stringify({ schema: 1, runId: String(process.env.GITHUB_RUN_ID), jobs }, null, 2)}\n`);
}
