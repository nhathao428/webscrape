import { createCheerioRouter } from '@crawlee/cheerio';

import { buildRecord, decodeObfuscatedEmails, findEmails, registrableDomain } from './extractor.js';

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

/**
 * Build the router. Config is injected rather than read from globals so the
 * handler stays testable.
 */
export function createRouter(config, stats) {
    const router = createCheerioRouter();

    router.addDefaultHandler(async ({ request, $, log, pushData }) => {
        const selfDomain = registrableDomain(request.loadedUrl ?? request.url);

        const company = $('title').text().replace(/\s*\|.*$/, '').trim();
        const website = extractCompanySite($, selfDomain);
        const emails = extractMailtos($);
        const candidateEmails = emails.length ? emails : findEmails($.html());

        const result = buildRecord(
            { company, website, candidateEmails, country: config.country },
            {
                organiserDomains: config.organiserDomains,
                roleMailboxesOnly: config.roleMailboxesOnly,
                allowBrandMatch: config.allowBrandMatch,
            },
        );

        if (result.ok) {
            stats.delivered += 1;
            await pushData({ ...result.record, sourceUrl: request.loadedUrl });
            return;
        }

        // Withheld rows are counted and logged, never silently dropped. A gap
        // the client can see beats a plausible address that goes nowhere.
        stats.withheld += 1;
        stats.reasons[result.reason] = (stats.reasons[result.reason] ?? 0) + 1;
        log.info(`withheld [${result.reason}] ${company || request.loadedUrl}`);
    });

    return router;
}
