import { createCheerioRouter } from '@crawlee/cheerio';

import { buildRecord, decodeObfuscatedEmails, findEmails, registrableDomain, Reject } from './extractor.js';

/** Links that are never the exhibitor's own site. */
const SOCIAL_RE = /facebook|linkedin|instagram|youtube|twitter|x\.com|whatsapp|xing|google|apple|schema\.org|w3\.org/i;

/**
 * Collect `mailto:` payloads, encoded or not.
 *
 * Directories frequently base64-encode the exhibitor's real address to defeat
 * naive scrapers while leaving the *organiser's* address in plain text — so
 * reading only plain mailto links collects exactly the wrong one.
 */
export function extractMailtos($) {
    const raw = [];
    $('a[href^="mailto:"]').each((_, el) => {
        const href = $(el).attr('href') ?? '';
        const payload = href.slice('mailto:'.length).split('?')[0].trim();
        if (payload) raw.push(payload);
    });
    return decodeObfuscatedEmails(raw);
}

/** The first external link that is neither the fair's own site nor a social profile. */
export function extractCompanySite($, selfDomain) {
    let found = null;
    $('a[href^="http"]').each((_, el) => {
        if (found) return;
        const href = $(el).attr('href') ?? '';
        const domain = registrableDomain(href);
        if (!domain || domain === selfDomain || SOCIAL_RE.test(href)) return;
        found = href;
    });
    return found;
}

/** Pages on a company site that usually carry the official address. */
const CONTACT_RE = /impressum|imprint|kontakt|contact|legal|mentions-legales|colofon|about|ueber-uns|uber-uns/i;

/**
 * Up to `max` same-domain links that look like a contact, imprint or about page.
 * German and EU companies are legally required to publish an Impressum, which is
 * the most reliable place for the official company address.
 */
export function extractContactLinks($, baseUrl, siteDomain, max = 3) {
    const out = [];
    const seen = new Set();
    $('a[href]').each((_, el) => {
        if (out.length >= max) return;
        const href = ($(el).attr('href') ?? '').trim();
        const text = $(el).text().trim();
        if (!href || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('#')) return;
        if (!CONTACT_RE.test(href) && !CONTACT_RE.test(text)) return;
        let abs;
        try {
            abs = new URL(href, baseUrl);
        } catch {
            return;
        }
        if (!/^https?:$/.test(abs.protocol)) return;
        if (registrableDomain(abs.href) !== siteDomain) return;
        abs.hash = '';
        if (seen.has(abs.href)) return;
        seen.add(abs.href);
        out.push(abs.href);
    });
    return out;
}

/** All addresses on a page: mailto links (decoded) plus anything in the markup. */
function pageEmails($) {
    return [...new Set([...extractMailtos($), ...findEmails($.html())])];
}

/** Withhold reasons that a visit to the company's own site can fix. */
const RECOVERABLE = new Set([Reject.ORGANISER_EMAIL, Reject.NO_EMAIL]);

/**
 * Build the router. Config is injected rather than read from globals so the
 * handler stays testable.
 */
export function createRouter(config, stats) {
    const router = createCheerioRouter();
    const options = {
        organiserDomains: config.organiserDomains,
        roleMailboxesOnly: config.roleMailboxesOnly,
        allowBrandMatch: config.allowBrandMatch,
    };

    // Exhibitors waiting on a company-site lookup, keyed by directory URL.
    // A row is counted as withheld only once every page queued for it has
    // been tried, so the summary never double-counts a company.
    const pending = new Map();

    function withhold(reason, label, log) {
        stats.withheld += 1;
        stats.reasons[reason] = (stats.reasons[reason] ?? 0) + 1;
        log.info(`withheld [${reason}] ${label}`);
    }

    function settle(key, log) {
        const state = pending.get(key);
        if (!state || state.done) return;
        state.remaining -= 1;
        if (state.remaining <= 0) {
            state.done = true;
            withhold(state.reason, state.company, log);
        }
    }

    router.addDefaultHandler(async ({ request, $, log, pushData, addRequests }) => {
        const selfDomain = registrableDomain(request.loadedUrl ?? request.url);

        const company = $('title').text().replace(/\s*\|.*$/, '').trim();
        const website = extractCompanySite($, selfDomain);
        const emails = extractMailtos($);
        const candidateEmails = emails.length ? emails : findEmails($.html());

        const result = buildRecord({ company, website, candidateEmails, country: config.country }, options);

        if (result.ok) {
            stats.delivered += 1;
            await pushData({ ...result.record, sourceUrl: request.loadedUrl, emailFoundOn: request.loadedUrl });
            return;
        }

        // The directory only showed the organiser's address, or none at all.
        // The company's own site (home page, then Impressum/contact) usually
        // publishes the real one.
        if (config.followCompanySite !== false && website && RECOVERABLE.has(result.reason)) {
            const key = request.loadedUrl ?? request.url;
            pending.set(key, {
                company, website, reason: result.reason, remaining: 1, done: false,
                sourceUrl: request.loadedUrl ?? request.url,
            });
            await addRequests([{
                url: website,
                label: 'SITE',
                uniqueKey: `site:${key}:${website}`,
                userData: { key, step: 'home' },
            }]);
            return;
        }

        // Withheld rows are counted and logged, never silently dropped. A gap
        // the client can see beats a plausible address that goes nowhere.
        withhold(result.reason, company || request.loadedUrl, log);
    });

    router.addHandler('SITE', async ({ request, $, log, pushData, addRequests }) => {
        const { key, step } = request.userData;
        const state = pending.get(key);
        if (!state || state.done) return;

        const result = buildRecord(
            { company: state.company, website: state.website, candidateEmails: pageEmails($), country: config.country },
            options,
        );

        if (result.ok) {
            state.done = true;
            stats.delivered += 1;
            await pushData({ ...result.record, sourceUrl: state.sourceUrl, emailFoundOn: request.loadedUrl });
            return;
        }

        // Keep the most informative reason: "only a named person's inbox" or
        // "a different domain" says more than "nothing found".
        if (result.reason !== Reject.NO_EMAIL) state.reason = result.reason;

        if (step === 'home') {
            const siteDomain = registrableDomain(request.loadedUrl ?? request.url);
            const links = extractContactLinks($, request.loadedUrl ?? request.url, siteDomain);
            if (links.length) {
                state.remaining += links.length;
                await addRequests(links.map((url) => ({
                    url,
                    label: 'SITE',
                    uniqueKey: `site:${key}:${url}`,
                    userData: { key, step: 'contact' },
                })));
            }
        }

        settle(key, log);
    });

    /** Called by the crawler when a request fails for good. */
    router.onFailed = (request, log) => {
        if (request.label === 'SITE') settle(request.userData.key, log);
        else withhold('fetch_failed', request.url, log);
    };

    /** After the crawl: anything still waiting hit the request cap. Count it. */
    router.finalize = (log) => {
        for (const state of pending.values()) {
            if (state.done) continue;
            state.done = true;
            withhold('request_limit', state.company, log);
        }
    };

    return router;
}
