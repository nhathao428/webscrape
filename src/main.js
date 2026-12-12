// Crawlee - web scraping and browser automation library (https://crawlee.dev)
import { CheerioCrawler } from '@crawlee/cheerio';
// Apify SDK - toolkit for building Apify Actors (https://docs.apify.com/sdk/js/)
// `log` is exported separately — there is no Actor.log in SDK v3.
import { Actor, log } from 'apify';

import { assessFair, monthWindow, Verdict } from './extractor.js';
import { createRouter } from './routes.js';

await Actor.init();

/** Hosts belonging to the fair itself. Anything from here is not an exhibitor. */
const DEFAULT_ORGANISER_DOMAINS = [
    'nuernbergmesse.de', 'galabau-messe.com', 'messefrankfurt.com',
    'koelnmesse.de', 'messe-muenchen.de', 'fieramilano.it',
];

const {
    startUrls = [],
    maxRequestsPerCrawl = 100,
    organiserDomains = DEFAULT_ORGANISER_DOMAINS,
    roleMailboxesOnly = true,
    allowBrandMatch = true,
    country = null,
    fairName = null,
    fairDateText = null,
    targetMonth = null,
    useProxy = false,
    followCompanySite = true,
} = (await Actor.getInput()) ?? {};

if (startUrls.length === 0) {
    log.warning('No startUrls provided — nothing to do.');
    await Actor.exit();
}

// ── Fair gate ────────────────────────────────────────────────────────────────────────────
// Decide from the dates whether this event is worth crawling at all. Fair sites
// keep past editions online indefinitely, and an archived edition extracts just
// as cleanly as a live one — the output is simply worthless. Checking first
// means a dead fair costs zero requests.

if (fairDateText) {
    const now = new Date();
    const [year, month] = (targetMonth ?? `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`)
        .split('-')
        .map(Number);

    const verdict = assessFair(
        { name: fairName ?? 'unnamed fair', dateText: fairDateText, url: startUrls[0]?.url ?? startUrls[0] },
        monthWindow(year, month),
        now,
    );

    log.info(`Fair check: ${verdict.verdict} — ${verdict.reason}`);

    if (verdict.verdict !== Verdict.ELIGIBLE) {
        await Actor.setValue('FAIR_REJECTED', verdict);
        log.warning('Fair is not eligible; no exhibitors extracted.');
        await Actor.exit();
    }
}

// ── Crawl ────────────────────────────────────────────────────────────────────────────

const stats = { delivered: 0, withheld: 0, reasons: {} };

const proxyConfiguration = useProxy
    ? await Actor.createProxyConfiguration({ checkAccess: true })
    : undefined;

const router = createRouter(
    { organiserDomains, roleMailboxesOnly, allowBrandMatch, country, followCompanySite },
    stats,
);

const crawler = new CheerioCrawler({
    proxyConfiguration,
    maxRequestsPerCrawl,
    requestHandler: router,
    failedRequestHandler: ({ request, log: reqLog }) => router.onFailed(request, reqLog),
});

await crawler.run(startUrls);
router.finalize(log);

// ── Report ───────────────────────────────────────────────────────────────────────────
// The yield rate is the number worth watching. A run that succeeds but returns
// far fewer usable rows than usual is the failure mode that hides best, so it
// gets reported explicitly rather than inferred from the dataset size.

const total = stats.delivered + stats.withheld;
const yieldPct = total ? Math.round((stats.delivered / total) * 100) : 0;

log.info(
    `Done: ${stats.delivered}/${total} delivered (${yieldPct}%) — ${JSON.stringify(stats.reasons)}`,
);
await Actor.setValue('RUN_SUMMARY', { ...stats, total, yieldPct });

await Actor.exit();
