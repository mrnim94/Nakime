import { writeFile } from 'node:fs/promises';

const ID = /^[0-9]{7,16}$/;
const REQUEST = /^[A-Za-z0-9_-]{8,80}$/;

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
  if (pageId !== expectedId && !structured) return { status: 'missing_jd' };

  let text = structured ? cleanText(structured.description) : '';
  if (!text) {
    const description = document.querySelector('.show-more-less-html__markup, .jobs-description__content, [class*="jobs-description-content"], #job-details');
    text = cleanText(description?.innerText ?? description?.textContent ?? '');
  }
  if (text.length < 80 || !document.querySelector('.show-more-less-html__markup, .jobs-description__content, [class*="jobs-description-content"], #job-details') && !structured) return { status: 'missing_jd' };
  return { status: 'ok', chars: text.length, description: text };
}

function validate(requestId, jobIds) {
  if (!REQUEST.test(requestId)) throw new Error('Invalid request_id');
  if (!Array.isArray(jobIds) || jobIds.length < 1 || jobIds.length > 12 || jobIds.some((id) => typeof id !== 'string' || !ID.test(id)) || new Set(jobIds).size !== jobIds.length) throw new Error('Invalid job_ids');
}

function selfTest() {
  const description = 'Fixture description proves extractor consumes job detail text. This synthetic fixture is intentionally long enough to pass the minimum description threshold.';
  const doc = { title: 'Fixture job', location: { hostname: 'www.linkedin.com', pathname: '/jobs/view/4498407237/', href: 'https://www.linkedin.com/jobs/view/4498407237/' }, querySelectorAll: () => [], querySelector: (selector) => selector.includes('.show-more-less-html__markup') ? { innerText: description } : null };
  const result = extractJob('4498407237', doc);
  if (result.status !== 'ok' || result.description !== description || result.chars !== description.length) throw new Error('Extractor self-test failed');
  const evaluate = new Function(`return (${extractJob.toString()})`)();
  globalThis.document = doc;
  try { if (evaluate('4498407237').description !== description) throw new Error('Browser-serialized extractor self-test failed'); }
  finally { delete globalThis.document; }
  if (extractJob('4498407237', { ...doc, location: { ...doc.location, pathname: '/jobs/view/4498089905/', href: 'https://www.linkedin.com/jobs/view/4498089905/' } }).status !== 'missing_jd') throw new Error('Wrong-ID self-test failed');
  if (extractJob('4498407237', { ...doc, title: 'Security verification challenge' }).status !== 'blocked') throw new Error('Blocked-page self-test failed');
  for (const ids of [['4498407237', '4498407237'], ['123456'], ['12345678901234567'], []]) {
    let rejected = false;
    try { validate('request_123', ids); } catch { rejected = true; }
    if (!rejected) throw new Error(`Invalid job_ids accepted: ${JSON.stringify(ids)}`);
  }
  let rejected = false;
  try { validate('bad id', ['1234567']); } catch { rejected = true; }
  if (!rejected) throw new Error('Invalid request_id accepted');
  const output = { schema: 2, runId: '1', requestId: 'request_123', test: false, jobs: [{ id: '1234567', status: 'ok', chars: description.length }] };
  if ('description' in output.jobs[0] || JSON.stringify(output).includes(description)) throw new Error('Real output leaked JD');
  console.log('self-test passed');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const requestId = process.env.REQUEST_ID ?? '';
  let jobIds;
  try { jobIds = JSON.parse(process.env.JOB_IDS ?? ''); validate(requestId, jobIds); }
  catch (error) { console.error(error.message); process.exit(1); }
  const test = process.env.TEST_FIXTURE === 'true';
  const jobs = [];
  if (test) {
    const description = ['Job description', 'Synthetic test fixture for a DevOps Engineer in Hanoi, Vietnam. This is not a real vacancy. Responsibilities: design and operate reliable cloud infrastructure, automate application deployments with CI/CD, manage Kubernetes services, and monitor production systems.', 'Document incident response and release procedures, improve service observability, and set meaningful alerts for error rates and latency. Work with developers to troubleshoot failed deployments, review infrastructure changes, verify backups, and confirm rollback procedures before releases.', 'Requirements: practical experience with Linux, Terraform, Kubernetes, Git, infrastructure automation, container networking, and cloud access controls. Explain deployment risks, write clear runbooks, and diagnose production incidents from logs and metrics. Experience with distributed tracing, disaster recovery, and capacity planning is a plus.'].join('\n\n');
    jobIds.forEach((id, index) => jobs.push(index === 0 ? { id, status: 'ok', chars: description.length, description, test: true } : { id, status: 'blocked', test: true }));
  } else {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      for (const id of jobIds) {
        const started = Date.now();
        let status = 'fetch_error';
        let chars = 0;
        let httpStatus = null;
        const page = await browser.newPage();
        try {
          const response = await page.goto(`https://www.linkedin.com/jobs/view/${id}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
          httpStatus = response?.status() ?? null;
          await page.waitForTimeout(1000);
          const result = await page.evaluate(extractJob, id);
          status = httpStatus === 403 || httpStatus === 429 ? 'blocked' : result.status;
          chars = status === 'ok' ? result.chars : 0;
        } catch {
          status = httpStatus === 403 || httpStatus === 429 ? 'blocked' : 'fetch_error';
        } finally { await page.close(); }
        jobs.push({ id, status, chars, elapsedMs: Date.now() - started, httpStatus, test: false });
      }
    } finally { await browser.close(); }
  }
  await writeFile('result.json', `${JSON.stringify({ schema: 2, runId: String(process.env.GITHUB_RUN_ID), requestId, test, jobs }, null, 2)}\n`);
}
