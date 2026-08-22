/**
 * Extraction rules for trade-fair exhibitor directories.
 *
 * Pure functions only — no network, no Crawlee, no Apify SDK. Everything that
 * decides *what counts as a valid row* lives here so it can be unit-tested
 * without a crawler or an API token.
 *
 * Two failure modes drive nearly every rule below, and neither produces an
 * error:
 *
 *  1. Fair pages stay online for years. A search-driven crawl picks up past
 *     editions that extract perfectly cleanly and are worthless.
 *  2. Exhibitor listings expose a "contact by email" control that usually
 *     belongs to the *fair organiser*, not the exhibitor. Take it at face value
 *     and every row in the file carries the same valid, useless address.
 */

// ── Domains ─────────────────────────────────────────────────────────────────

const MULTI_PART_TLDS = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.nz', 'net.nz', 'org.nz',
    'com.br', 'com.cn', 'com.tr', 'com.tw', 'com.mx', 'com.ar',
    'co.jp', 'or.jp', 'ne.jp', 'co.kr', 'or.kr',
    'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn',
    'co.za', 'co.in', 'net.in', 'org.in',
    'com.sg', 'com.my', 'com.hk', 'co.th', 'com.ph',
]);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Reduce a URL, hostname or email host to its registrable domain.
 * `https://www.ACO.com/de/produkte` → `aco.com`
 */
export function registrableDomain(input) {
    if (typeof input !== 'string' || !input.trim()) return null;

    let candidate = input.trim().toLowerCase();
    if (!/^[a-z][a-z0-9+.-]*:\/\//.test(candidate)) candidate = `http://${candidate}`;

    let host;
    try {
        host = new URL(candidate).hostname.replace(/\.+$/, '');
    } catch {
        return null;
    }
    if (!host || !host.includes('.')) return null;

    // A literal address is never a company domain, and letting one through is
    // how a request reaches 127.0.0.1 or 169.254.169.254.
    if (IPV4.test(host) || host.includes(':')) return null;

    const parts = host.split('.');
    const take = MULTI_PART_TLDS.has(parts.slice(-2).join('.')) ? 3 : 2;
    if (parts.length < take) return null;
    return parts.slice(-take).join('.');
}

/**
 * The brand portion of a domain, ignoring the suffix.
 *
 * `wuerth.de` and `wuerth.com` share the label `wuerth`. Large companies often
 * publish a `.de` site but send mail from `.com`, so an exact-domain rule alone
 * rejects legitimate pairs.
 */
export function brandLabel(domain) {
    if (!domain) return null;
    const parts = domain.split('.');
    const generic = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu']);
    if (parts.length > 2 && generic.has(parts[parts.length - 2])) return parts[parts.length - 3];
    return parts.length >= 2 ? parts[parts.length - 2] : null;
}

export function emailHost(email) {
    if (typeof email !== 'string') return null;
    const at = email.lastIndexOf('@');
    if (at < 1 || at === email.length - 1) return null;
    return email.slice(at + 1).trim().toLowerCase();
}

/**
 * Does this address belong to the company whose site this is?
 *
 * This single check is what rejects the fair organiser's address — a perfectly
 * valid email on a perfectly valid page that simply isn't the exhibitor's.
 */
export function emailMatchesSite(email, website, allowBrandMatch = true) {
    const eDomain = registrableDomain(emailHost(email));
    const sDomain = registrableDomain(website);
    if (!eDomain || !sDomain) return false;
    if (eDomain === sDomain) return true;
    if (!allowBrandMatch) return false;
    const eBrand = brandLabel(eDomain);
    return Boolean(eBrand) && eBrand === brandLabel(sDomain);
}

// Mailboxes addressed to a company rather than a named person. Keeping to these
// keeps the dataset on the safer side of EU data-protection rules.
const ROLE_MAILBOXES = new Set([
    'info', 'contact', 'kontakt', 'sales', 'vertrieb', 'office', 'mail', 'email',
    'hello', 'enquiries', 'enquiry', 'inquiry', 'inquiries', 'support', 'service',
    'admin', 'export', 'marketing', 'welcome', 'post', 'zentrale', 'empfang',
    'commercial', 'business', 'general', 'reception', 'company', 'team',
    'verkauf', 'buero', 'anfrage', 'mailbox', 'firma',
]);

export function isRoleMailbox(email) {
    if (typeof email !== 'string' || !email.includes('@')) return false;
    const local = email.split('@')[0].trim().toLowerCase();
    if (ROLE_MAILBOXES.has(local)) return true;
    return ROLE_MAILBOXES.has(local.split(/[.\-_+]/)[0]);
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const ASSET_RE = /\.(png|jpe?g|gif|svg|webp|css|js)$/i;

/** Every syntactically valid address in a blob of text or HTML. */
export function findEmails(text) {
    if (typeof text !== 'string') return [];
    const seen = new Set();
    for (const raw of text.match(EMAIL_RE) ?? []) {
        const email = raw.toLowerCase().replace(/[.,;:)\]]+$/, '');
        if (ASSET_RE.test(email)) continue; // image filenames match often enough to matter
        seen.add(email);
    }
    return [...seen];
}

const STRICT_EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * Decode base64-wrapped `mailto:` payloads.
 *
 * Directories commonly base64-encode the exhibitor's real address to defeat
 * naive scrapers while leaving the *organiser's* address in plain text. A
 * scraper that reads only plain mailto links therefore collects exactly the
 * wrong address and misses the right one.
 *
 * Base64 is case-sensitive: lowercasing the payload before decoding destroys
 * it silently, which is an easy mistake to make while normalising input.
 */
export function decodeObfuscatedEmails(values) {
    const out = [];
    for (const raw of values ?? []) {
        if (!raw) continue;
        if (raw.includes('@')) { out.push(raw.toLowerCase()); continue; }
        try {
            const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
            if (STRICT_EMAIL.test(decoded)) out.push(decoded.toLowerCase());
        } catch {
            // not base64 — ignore
        }
    }
    return [...new Set(out)];
}

// ── Fair eligibility ────────────────────────────────────────────────────────

export const Verdict = {
    ELIGIBLE: 'eligible',
    PAST: 'past',
    OUTSIDE_WINDOW: 'outside_window',
    NO_DATE: 'no_date',
    CANCELLED: 'cancelled',
    YEAR_MISMATCH: 'year_mismatch',
};

/**
 * Parse the date formats fair calendars actually use.
 *
 * `"15.09. - 18.09.2026"` is the common European form, with the year given only
 * on the end date. Returns null rather than guessing — a missed fair is a gap
 * the client can point out, a stale fair is a thousand rows they may act on.
 */
export function parseDateRange(text, fallbackYear) {
    if (typeof text !== 'string') return null;
    const s = text.trim();

    const iso = s.match(/(\d{4})-(\d{2})-(\d{2})(?:\s*[-–—]\s*(\d{4})-(\d{2})-(\d{2}))?/);
    if (iso) {
        const start = Date.UTC(+iso[1], +iso[2] - 1, +iso[3]);
        const end = iso[4] ? Date.UTC(+iso[4], +iso[5] - 1, +iso[6]) : start;
        return { start: new Date(start), end: new Date(end) };
    }

    const eu = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})?\s*[-–—]\s*(\d{1,2})\.(\d{1,2})\.(\d{4})/);
    if (eu) {
        const endYear = +eu[6];
        const startYear = eu[3] ? +eu[3] : endYear;
        return {
            start: new Date(Date.UTC(startYear, +eu[2] - 1, +eu[1])),
            end: new Date(Date.UTC(endYear, +eu[5] - 1, +eu[4])),
        };
    }

    const single = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
    if (single) {
        const d = new Date(Date.UTC(+single[3], +single[2] - 1, +single[1]));
        return { start: d, end: d };
    }

    const noYear = s.match(/(\d{1,2})\.(\d{1,2})\.\s*[-–—]\s*(\d{1,2})\.(\d{1,2})\./);
    if (noYear && fallbackYear) {
        return {
            start: new Date(Date.UTC(fallbackYear, +noYear[2] - 1, +noYear[1])),
            end: new Date(Date.UTC(fallbackYear, +noYear[4] - 1, +noYear[3])),
        };
    }

    return null;
}

const CANCELLED_WORDS = [
    'cancelled', 'canceled', 'abgesagt', 'annulé', 'annullata',
    'postponed', 'verschoben', 'rescheduled',
    'this event has ended', 'event has passed', 'veranstaltung beendet',
];

export function looksCancelled(pageText) {
    if (typeof pageText !== 'string') return false;
    const t = pageText.toLowerCase();
    return CANCELLED_WORDS.some((w) => t.includes(w));
}

/** A year in the URL disagreeing with the event dates signals an archived edition. */
export function yearFromUrl(url) {
    if (typeof url !== 'string') return null;
    const m = url.match(/(?:^|[^\d])(20\d{2})(?:[^\d]|$)/);
    return m ? +m[1] : null;
}

/** A UTC month window, e.g. monthWindow(2026, 9). */
export function monthWindow(year, month) {
    return {
        from: new Date(Date.UTC(year, month - 1, 1)),
        to: new Date(Date.UTC(year, month, 0, 23, 59, 59)),
    };
}

/**
 * Decide whether a fair is worth extracting, from its dates alone.
 * @returns {{verdict: string, reason: string, start: string|null, end: string|null}}
 */
export function assessFair({ name, dateText, url, pageText }, window, now = new Date()) {
    const dates = parseDateRange(dateText, window.from.getUTCFullYear());
    const iso = (d) => (d ? d.toISOString().slice(0, 10) : null);

    if (!dates) {
        return {
            verdict: Verdict.NO_DATE,
            reason: 'could not establish event dates — rejected rather than assumed',
            start: null, end: null, name,
        };
    }

    const base = { start: iso(dates.start), end: iso(dates.end), name };

    if (looksCancelled(pageText)) {
        return { ...base, verdict: Verdict.CANCELLED, reason: 'cancellation wording found on page' };
    }

    if (dates.end.getTime() < now.getTime()) {
        return {
            ...base,
            verdict: Verdict.PAST,
            reason: `ended ${iso(dates.end)} — archived edition still online`,
        };
    }

    const urlYear = yearFromUrl(url);
    if (urlYear && urlYear !== dates.start.getUTCFullYear()) {
        return {
            ...base,
            verdict: Verdict.YEAR_MISMATCH,
            reason: `URL says ${urlYear} but dates say ${dates.start.getUTCFullYear()}`,
        };
    }

    // Overlap, not containment — fairs straddle month boundaries.
    const overlaps = dates.start.getTime() <= window.to.getTime()
        && dates.end.getTime() >= window.from.getTime();

    if (!overlaps) {
        return {
            ...base,
            verdict: Verdict.OUTSIDE_WINDOW,
            reason: `runs ${iso(dates.start)} — outside the target month`,
        };
    }

    return { ...base, verdict: Verdict.ELIGIBLE, reason: 'dates confirmed inside target month' };
}

// ── Exhibitor records ───────────────────────────────────────────────────────

export const Reject = {
    NO_NAME: 'no_company_name',
    NO_WEBSITE: 'no_website',
    ORGANISER_EMAIL: 'organiser_email',
    THIRD_PARTY_EMAIL: 'third_party_email',
    PERSONAL_EMAIL: 'personal_mailbox',
    NO_EMAIL: 'no_corporate_email',
};

const PREFERRED = ['info', 'contact', 'kontakt', 'office', 'sales', 'vertrieb'];

function rank(email) {
    const head = email.split('@')[0].split(/[.\-_+]/)[0];
    const i = PREFERRED.indexOf(head);
    return i === -1 ? PREFERRED.length : i;
}

/**
 * Build one delivered row, or explain why it was withheld.
 *
 * @returns {{ok: true, record: object} | {ok: false, reason: string, detail: string}}
 */
export function buildRecord({ company, website, candidateEmails = [], country }, options = {}) {
    const {
        organiserDomains = [],
        roleMailboxesOnly = true,
        allowBrandMatch = true,
    } = options;

    const name = String(company ?? '').trim();
    if (!name) return { ok: false, reason: Reject.NO_NAME, detail: 'empty company name' };

    const siteDomain = registrableDomain(website);
    if (!siteDomain) {
        return { ok: false, reason: Reject.NO_WEBSITE, detail: 'no usable company website' };
    }

    const blocked = new Set(organiserDomains.map(registrableDomain).filter(Boolean));

    let sawOrganiser = false;
    let sawThirdParty = false;
    let sawPersonal = false;
    const accepted = [];

    for (const raw of candidateEmails) {
        if (!raw) continue;
        const email = String(raw).trim().toLowerCase();
        const host = registrableDomain(emailHost(email));

        if (host && blocked.has(host)) { sawOrganiser = true; continue; }
        if (!emailMatchesSite(email, website, allowBrandMatch)) { sawThirdParty = true; continue; }
        if (roleMailboxesOnly && !isRoleMailbox(email)) { sawPersonal = true; continue; }
        accepted.push(email);
    }

    if (accepted.length === 0) {
        // Report the most specific reason. The organiser address turns up on
        // nearly every listing, so if it took precedence it would mask what
        // actually went wrong on the company's own site.
        if (sawPersonal) {
            return {
                ok: false,
                reason: Reject.PERSONAL_EMAIL,
                detail: 'only named individuals’ inboxes found; a role mailbox is required',
            };
        }
        if (sawThirdParty) {
            return {
                ok: false,
                reason: Reject.THIRD_PARTY_EMAIL,
                detail: 'addresses belonged to a different domain than the company website',
            };
        }
        if (sawOrganiser) {
            return {
                ok: false,
                reason: Reject.ORGANISER_EMAIL,
                detail: 'the only address on the listing was the fair organiser’s',
            };
        }
        return { ok: false, reason: Reject.NO_EMAIL, detail: 'no corporate email published' };
    }

    accepted.sort((a, b) => rank(a) - rank(b) || a.length - b.length);

    return {
        ok: true,
        record: {
            company: name,
            country: String(country ?? '').trim() || null,
            website: `https://${siteDomain}`,
            email: accepted[0],
            domain: siteDomain, // dedup key — never the company name
        },
    };
}
