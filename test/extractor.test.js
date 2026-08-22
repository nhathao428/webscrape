import { describe, expect, it } from 'vitest';

import {
    assessFair, brandLabel, buildRecord, decodeObfuscatedEmails, emailMatchesSite,
    findEmails, isRoleMailbox, monthWindow, parseDateRange, Reject, registrableDomain, Verdict,
} from '../src/extractor.js';

const NOW = new Date('2026-08-22T00:00:00Z');
const SEPT = monthWindow(2026, 9);
const ORGANISER = ['nuernbergmesse.de', 'galabau-messe.com'];

describe('registrableDomain', () => {
    it('strips scheme, www and path', () => {
        expect(registrableDomain('https://www.ACO.com/de/produkte')).toBe('aco.com');
        expect(registrableDomain('aco.com')).toBe('aco.com');
    });

    it('handles multi-part TLDs', () => {
        expect(registrableDomain('https://shop.example.co.uk/x')).toBe('example.co.uk');
        expect(registrableDomain('https://a.b.congty.com.vn')).toBe('congty.com.vn');
    });

    it('rejects IPs and junk', () => {
        expect(registrableDomain('http://192.168.1.1/')).toBeNull();
        expect(registrableDomain('localhost')).toBeNull();
        expect(registrableDomain('')).toBeNull();
        expect(registrableDomain(null)).toBeNull();
    });
});

describe('brandLabel', () => {
    it('ignores the suffix so TLD variants match', () => {
        expect(brandLabel('wuerth.de')).toBe('wuerth');
        expect(brandLabel('wuerth.com')).toBe('wuerth');
        expect(brandLabel('example.co.uk')).toBe('example');
    });
});

describe('email / site matching', () => {
    it('accepts an address on the company domain', () => {
        expect(emailMatchesSite('info@aco.com', 'https://www.aco.com')).toBe(true);
        expect(emailMatchesSite('info@de.aco.com', 'https://aco.com')).toBe(true);
    });

    it('rejects the fair organiser address — the case that matters', () => {
        expect(emailMatchesSite('galabau@nuernbergmesse.de', 'https://www.aco.com')).toBe(false);
    });

    it('rejects lookalike domains', () => {
        expect(emailMatchesSite('info@aco-group.com', 'https://aco.com')).toBe(false);
        expect(emailMatchesSite('info@evilaco.com', 'https://aco.com')).toBe(false);
    });

    it('recovers TLD variants only when brand matching is on', () => {
        expect(emailMatchesSite('info@wuerth.com', 'https://wuerth.de', true)).toBe(true);
        expect(emailMatchesSite('info@wuerth.com', 'https://wuerth.de', false)).toBe(false);
    });

    it('distinguishes role mailboxes from named individuals', () => {
        expect(isRoleMailbox('info@x.com')).toBe(true);
        expect(isRoleMailbox('sales.eu@x.com')).toBe(true);
        expect(isRoleMailbox('kontakt@x.de')).toBe(true);
        expect(isRoleMailbox('thomas.mueller@x.de')).toBe(false);
        expect(isRoleMailbox('t.mueller@x.de')).toBe(false);
    });

    it('ignores asset filenames that look like addresses', () => {
        expect(findEmails('write to Info@ACO.com or see logo@2x.png')).toEqual(['info@aco.com']);
    });
});

describe('decodeObfuscatedEmails', () => {
    const ENCODED = 'aW5mb0BrZW1waXNjaGRvbWVpbi5jb20=';

    it('decodes base64 mailto payloads', () => {
        expect(decodeObfuscatedEmails([ENCODED])).toEqual(['info@kempischdomein.com']);
    });

    it('passes plaintext through', () => {
        expect(decodeObfuscatedEmails(['galabau@nuernbergmesse.de']))
            .toEqual(['galabau@nuernbergmesse.de']);
    });

    it('does not silently decode a lowercased payload — base64 is case-sensitive', () => {
        expect(decodeObfuscatedEmails([ENCODED.toLowerCase()])).toEqual([]);
    });
});

describe('parseDateRange', () => {
    it('handles a European range with the year only on the end date', () => {
        const r = parseDateRange('15.09. - 18.09.2026');
        expect(r.start.toISOString().slice(0, 10)).toBe('2026-09-15');
        expect(r.end.toISOString().slice(0, 10)).toBe('2026-09-18');
    });

    it('handles single and ISO dates', () => {
        expect(parseDateRange('24.09.2026').start.toISOString().slice(0, 10)).toBe('2026-09-24');
        expect(parseDateRange('2026-09-15').start.toISOString().slice(0, 10)).toBe('2026-09-15');
    });

    it('returns null on prose rather than guessing', () => {
        expect(parseDateRange('Autumn 2026 — dates to be announced')).toBeNull();
        expect(parseDateRange('')).toBeNull();
    });
});

describe('assessFair — the stale-event problem', () => {
    const REAL = [
        ['INDIA FENCE EXPO', '10.09. - 12.09.2026'],
        ['IBC Amsterdam', '11.09. - 14.09.2026'],
        ['GaLaBau', '15.09. - 18.09.2026'],
        ['area30', '19.09. - 24.09.2026'],
        ['StB EXPO', '24.09. - 24.09.2026'],
    ];

    it.each(REAL)('keeps %s', (name, dateText) => {
        expect(assessFair({ name, dateText }, SEPT, NOW).verdict).toBe(Verdict.ELIGIBLE);
    });

    it('drops a past edition whose page is still online', () => {
        const r = assessFair({ name: 'GaLaBau 2024', dateText: '11.09. - 14.09.2024' }, SEPT, NOW);
        expect(r.verdict).toBe(Verdict.PAST);
    });

    it('drops a cancelled edition', () => {
        const r = assessFair(
            { name: 'X', dateText: '16.09. - 18.09.2026', pageText: 'the 2026 edition has been cancelled' },
            SEPT, NOW,
        );
        expect(r.verdict).toBe(Verdict.CANCELLED);
    });

    it('drops an archived page served under a stale year in the URL', () => {
        const r = assessFair(
            { name: 'X', dateText: '05.09. - 07.09.2026', url: 'https://f.com/expo-2023/exhibitors' },
            SEPT, NOW,
        );
        expect(r.verdict).toBe(Verdict.YEAR_MISMATCH);
    });

    it('drops fairs outside the target month', () => {
        expect(assessFair({ name: 'Anuga', dateText: '10.10. - 14.10.2026' }, SEPT, NOW).verdict)
            .toBe(Verdict.OUTSIDE_WINDOW);
    });

    it('refuses to guess when no date can be parsed', () => {
        expect(assessFair({ name: 'X', dateText: 'dates to be announced' }, SEPT, NOW).verdict)
            .toBe(Verdict.NO_DATE);
    });

    it('keeps a fair that straddles the month boundary', () => {
        expect(assessFair({ name: 'X', dateText: '29.09. - 02.10.2026' }, SEPT, NOW).verdict)
            .toBe(Verdict.ELIGIBLE);
    });
});

describe('buildRecord — the organiser-email trap', () => {
    const opts = { organiserDomains: ORGANISER };

    it('refuses the organiser address taken verbatim from the ACO page', () => {
        const r = buildRecord(
            { company: 'ACO GmbH', website: 'https://www.aco.com', candidateEmails: ['galabau@nuernbergmesse.de'] },
            opts,
        );
        expect(r.ok).toBe(false);
        expect(r.reason).toBe(Reject.ORGANISER_EMAIL);
    });

    it('accepts the company address alongside organiser noise', () => {
        const r = buildRecord(
            {
                company: 'ACO GmbH',
                country: 'Germany',
                website: 'https://www.aco.com',
                candidateEmails: ['galabau@nuernbergmesse.de', 'info@aco.com'],
            },
            opts,
        );
        expect(r.ok).toBe(true);
        expect(r.record.email).toBe('info@aco.com');
        expect(r.record.domain).toBe('aco.com');
        expect(r.record.website).toBe('https://aco.com');
    });

    it('prefers the most generic mailbox available', () => {
        const r = buildRecord(
            { company: 'X', website: 'https://x.com', candidateEmails: ['export@x.com', 'info@x.com'] },
            opts,
        );
        expect(r.record.email).toBe('info@x.com');
    });

    it('reports the most specific reason, not the organiser one', () => {
        const personal = buildRecord(
            { company: 'X', website: 'https://x.de', candidateEmails: ['galabau@nuernbergmesse.de', 'thomas.mueller@x.de'] },
            opts,
        );
        expect(personal.reason).toBe(Reject.PERSONAL_EMAIL);

        const third = buildRecord(
            { company: 'Y', website: 'https://y.eu', candidateEmails: ['galabau@nuernbergmesse.de', 'contact@agency.com'] },
            opts,
        );
        expect(third.reason).toBe(Reject.THIRD_PARTY_EMAIL);
    });

    it('withholds rather than inventing when the website is missing', () => {
        expect(buildRecord({ company: 'X', website: null, candidateEmails: [] }, opts).reason)
            .toBe(Reject.NO_WEBSITE);
    });

    it('accepts a named individual when policy allows it', () => {
        const r = buildRecord(
            { company: 'X', website: 'https://x.de', candidateEmails: ['thomas.mueller@x.de'] },
            { ...opts, roleMailboxesOnly: false },
        );
        expect(r.ok).toBe(true);
    });
});

describe('real captured sample — GaLaBau 2026', () => {
    const REAL_EXHIBITORS = [
        ["'T Kempisch Domein BV", 'https://www.kempischdomein.com',
            ['info@kempischdomein.com', 'galabau@nuernbergmesse.de'], true],
        ['4F Maschinentechnik GmbH', 'https://www.4-f.de',
            ['info@4-f.de', 'galabau@nuernbergmesse.de'], true],
        ['[k]nord GmbH', 'https://www.k-nord.de',
            ['info@k-nord.de', 'mlager@k-nord.de', 'galabau@nuernbergmesse.de'], true],
        ['A&Y Zauntechnik GmbH', 'https://www.ay-zauntechnik.com',
            ['info@ay-zauntechnik.com', 'vertrieb@ay-zauntechnik.com', 'galabau@nuernbergmesse.de'], true],
        ['A.P.P. Kft. - DIADEM', 'https://www.diadem.com',
            ['info@diadem.com', 'anett.perger@diadem.com', 'galabau@nuernbergmesse.de'], true],
        ['ACD nv', 'https://www.acd.eu', ['galabau@nuernbergmesse.de'], false],
        ['ACO GmbH', 'https://www.aco.com', ['galabau@nuernbergmesse.de'], false],
    ];

    it.each(REAL_EXHIBITORS)('%s', (company, website, candidateEmails, expectedOk) => {
        const r = buildRecord({ company, website, candidateEmails }, { organiserDomains: ORGANISER });
        expect(r.ok).toBe(expectedOk);
    });

    it('never delivers an organiser or personal address', () => {
        for (const [company, website, candidateEmails] of REAL_EXHIBITORS) {
            const r = buildRecord({ company, website, candidateEmails }, { organiserDomains: ORGANISER });
            if (r.ok) {
                expect(r.record.email).not.toContain('nuernbergmesse');
                expect(isRoleMailbox(r.record.email)).toBe(true);
            }
        }
    });
});
