// cheerio ships with @crawlee/cheerio; importing it directly keeps the fixtures plain HTML.
// eslint-disable-next-line import-x/no-extraneous-dependencies
import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';

import { createRouter, extractContactLinks } from '../src/routes.js';

const ORGANISER = ['nuernbergmesse.de', 'galabau-messe.com'];

// Shape of a GaLaBau 2028 exhibitor page: company link + organiser mailto only.
const DIRECTORY_PAGE = `<html><head><title>4F Maschinentechnik GmbH | GaLaBau</title></head><body>
<a href="https://www.4-f.de">www.4-f.de</a>
<a href="mailto:galabau@nuernbergmesse.de">Contact</a></body></html>`;

const HOME_NO_EMAIL = `<html><body><nav>
<a href="/de/kontakt/">Kontakt</a><a href="/impressum">Impressum</a>
<a href="https://www.facebook.com/4f">fb</a><a href="https://other.com/contact">x</a></nav></body></html>`;

const IMPRESSUM = `<html><body><p>4F Maschinentechnik GmbH, Rehden</p>
<a href="mailto:info@4-f.de">info@4-f.de</a></body></html>`;

function harness(config = {}) {
    const stats = { delivered: 0, withheld: 0, reasons: {} };
    const router = createRouter({ organiserDomains: ORGANISER, roleMailboxesOnly: true, allowBrandMatch: true, ...config }, stats);
    const queue = [];
    const rows = [];
    const log = { info() {}, warning() {}, debug() {}, error() {}, exception() {} };
    async function visit(req, html) {
        await router({
            request: { label: undefined, userData: {}, loadedUrl: req.url, ...req },
            $: load(html),
            log,
            pushData: async (r) => { rows.push(r); },
            addRequests: async (reqs) => { queue.push(...reqs); },
        });
    }
    return { stats, queue, rows, visit, router, log };
}

describe('extractContactLinks', () => {
    it('keeps same-domain contact/imprint links and drops social or foreign ones', () => {
        const links = extractContactLinks(load(HOME_NO_EMAIL), 'https://www.4-f.de/', '4-f.de');
        expect(links).toEqual(['https://www.4-f.de/de/kontakt/', 'https://www.4-f.de/impressum']);
    });

    it('caps the number of links', () => {
        const html = '<a href="/kontakt">a</a><a href="/contact">b</a><a href="/impressum">c</a><a href="/legal">d</a>';
        expect(extractContactLinks(load(html), 'https://x.de/', 'x.de', 2)).toHaveLength(2);
    });
});

describe('company-site follow-up — the 2028 directory problem', () => {
    it('queues the company site instead of withholding when only the organiser address is shown', async () => {
        const h = harness();
        await h.visit({ url: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555' }, DIRECTORY_PAGE);
        expect(h.rows).toHaveLength(0);
        expect(h.stats.withheld).toBe(0);
        expect(h.queue).toHaveLength(1);
        expect(h.queue[0]).toMatchObject({ url: 'https://www.4-f.de', label: 'SITE' });
    });

    it('follows home → Impressum and delivers the verified role mailbox', async () => {
        const h = harness();
        await h.visit({ url: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555' }, DIRECTORY_PAGE);
        const home = h.queue.shift();
        await h.visit({ ...home, loadedUrl: 'https://www.4-f.de/' }, HOME_NO_EMAIL);
        expect(h.queue.map((r) => r.url)).toEqual(['https://www.4-f.de/de/kontakt/', 'https://www.4-f.de/impressum']);
        const kontakt = h.queue.shift();
        await h.visit(kontakt, '<html><body>Rufen Sie uns an</body></html>');
        const impressum = h.queue.shift();
        await h.visit(impressum, IMPRESSUM);
        expect(h.rows).toHaveLength(1);
        expect(h.rows[0]).toMatchObject({
            company: '4F Maschinentechnik GmbH', email: 'info@4-f.de', domain: '4-f.de',
            sourceUrl: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555',
            emailFoundOn: 'https://www.4-f.de/impressum',
        });
        expect(h.stats).toMatchObject({ delivered: 1, withheld: 0 });
    });

    it('withholds exactly once, with the original reason, when the site has no usable address', async () => {
        const h = harness();
        await h.visit({ url: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555' }, DIRECTORY_PAGE);
        const home = h.queue.shift();
        await h.visit({ ...home, loadedUrl: 'https://www.4-f.de/' }, HOME_NO_EMAIL);
        for (const req of h.queue.splice(0)) await h.visit(req, '<html><body>nothing</body></html>');
        expect(h.rows).toHaveLength(0);
        expect(h.stats.withheld).toBe(1);
        expect(h.stats.reasons).toEqual({ organiser_email: 1 });
    });

    it('never accepts an address from a different domain found on the company site', async () => {
        const h = harness();
        await h.visit({ url: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555' }, DIRECTORY_PAGE);
        const home = h.queue.shift();
        await h.visit({ ...home, loadedUrl: 'https://www.4-f.de/' }, '<a href="mailto:office@webagentur.de">Webdesign</a>');
        expect(h.rows).toHaveLength(0);
        expect(h.stats.reasons).toEqual({ third_party_email: 1 });
    });

    it('counts a failed company-site request as a withheld row, not a lost one', async () => {
        const h = harness();
        await h.visit({ url: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555' }, DIRECTORY_PAGE);
        const home = h.queue.shift();
        h.router.onFailed(home, h.log);
        expect(h.stats).toMatchObject({ delivered: 0, withheld: 1 });
    });

    it('counts exhibitors still waiting when the request cap is hit', async () => {
        const h = harness();
        await h.visit({ url: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555' }, DIRECTORY_PAGE);
        h.router.finalize(h.log);
        expect(h.stats.reasons).toEqual({ request_limit: 1 });
    });

    it('can be switched off', async () => {
        const h = harness({ followCompanySite: false });
        await h.visit({ url: 'https://www.galabau-messe.com/en/exhibitors/4f-2613555' }, DIRECTORY_PAGE);
        expect(h.queue).toHaveLength(0);
        expect(h.stats.reasons).toEqual({ organiser_email: 1 });
    });
});
