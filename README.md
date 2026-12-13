# Trade Show Exhibitor Email Scraper - Verified B2B Leads

Extracts exhibitor company data from trade fair directories — company name, country, website and a corporate email address — and refuses to deliver rows it cannot verify.

**Email is included in the price: $5 per 1,000 verified rows.** Rows it can't verify are withheld and never charged, so you don't pay extra per email found or for addresses that go nowhere.

## Quick start (1 minute)

1. Click **Try for free**. The input is prefilled with a live GaLaBau 2028 exhibitor page.
2. Click **Start**. The run checks the fair dates, reads the exhibitor page, and — when the directory only shows the organiser's address — visits the company's own website (home page, then Kontakt/Impressum). It returns a row only if it finds a role mailbox on the company's own domain.
3. For your own fair: paste the **exhibitor detail pages** (one company per URL) into *Exhibitor pages*, set *Fair dates* and *Target month* to the edition you want, and run.

Tip: leave *Fair dates* empty to skip the date check. If the dates you enter are in the past, the run stops on purpose and returns zero rows (see `FAIR_REJECTED` in the key-value store).

## Why this exists

Two things go wrong when scraping fair directories, and neither of them raises an error.

**Archived events look identical to upcoming ones.** Fair websites keep past editions online for years. A search-driven crawl picks up the 2024 edition, extracts it perfectly cleanly, and hands you a thousand exhibitors from an event that finished eighteen months ago.

**The "contact by email" link usually belongs to the organiser.** On many directories that control points at the fair's own address, not the exhibitor's. Take it at face value and every row in your file carries the same valid, useless address — and it parses, validates and exports without complaint.

This Actor is built around rejecting both.

## What it does

- **Checks the event dates before crawling.** If the fair has ended, was cancelled, or falls outside the target month, the run stops immediately — zero requests spent.
- **Verifies every email against the company's own domain.** An address that doesn't match the exhibitor's website is withheld, whatever page it appeared on.
- **Looks up the company's own website when the directory hides the address.** Many directories (GaLaBau 2028 included) show only the organiser's mailbox. The Actor then opens the exhibitor's home page and up to three contact or Impressum pages on the same domain, and accepts only an address on that domain.
- **Decodes obfuscated addresses.** Directories often base64-encode the exhibitor's real address to defeat naive scrapers while leaving the organiser's in plain text. This Actor reads the encoded one.
- **Prefers role mailboxes** (`info@`, `sales@`) over named individuals, which keeps the output on the safer side of EU data-protection rules.
- **Reports its yield.** Every run returns how many rows were delivered, how many were withheld, and why.

## Input

```json
{
  "startUrls": [
    { "url": "https://www.example-fair.com/en/exhibitors/company-name-123" }
  ],
  "fairName": "GaLaBau 2028",
  "fairDateText": "12.09. - 15.09.2028",
  "targetMonth": "2028-09",
  "country": "Germany",
  "maxRequestsPerCrawl": 100
}
```

| Field | Required | Meaning |
|---|---|---|
| `startUrls` | yes | Exhibitor pages to process |
| `fairDateText` | no | Event dates. If given, the fair is checked before any crawling |
| `targetMonth` | no | `YYYY-MM`. Defaults to the current month |
| `fairName` | no | Label used in logs and the rejection record |
| `country` | no | Applied to every row when the directory doesn't publish it |
| `organiserDomains` | no | Hosts belonging to the fair. Defaults cover the major European venues |
| `roleMailboxesOnly` | no | Default `true`. Set `false` to accept named work addresses |
| `allowBrandMatch` | no | Default `true`. Treats `wuerth.com` and `wuerth.de` as the same company |
| `followCompanySite` | no | Default `true`. Visits the company website when the directory shows no usable address (up to 4 extra requests per exhibitor) |
| `maxRequestsPerCrawl` | no | Default `100`. Raise it for large lists: plan on up to 5 requests per exhibitor |

## Output

One dataset row per verified exhibitor:

```json
{
  "company": "4F Maschinentechnik GmbH",
  "country": "Germany",
  "website": "https://4-f.de",
  "email": "info@4-f.de",
  "domain": "4-f.de",
  "sourceUrl": "https://www.example-fair.com/en/exhibitors/4f-maschinentechnik-gmbh",
  "emailFoundOn": "https://www.4-f.de/impressum"
}
```

`emailFoundOn` is the page the address was taken from, so every row can be checked by hand. `domain` is the deduplication key. Company names drift between editions — `ACO GmbH`, `ACO Gmbh`, `ACO Group SE` — while the registrable domain stays put.

The run also stores a `RUN_SUMMARY`:

```json
{ "delivered": 27, "withheld": 23, "total": 50, "yieldPct": 54,
  "reasons": { "personal_mailbox": 12, "third_party_email": 11 } }
```

## What gets withheld, and why

Rows are never silently dropped. Each one is logged with a reason:

| Reason | Meaning |
|---|---|
| `organiser_email` | The listing showed only the fair's address, and the company site had no usable one either |
| `third_party_email` | The address didn't match the company's own domain |
| `personal_mailbox` | Only a named individual's inbox was published |
| `no_website` | The directory didn't publish a company website |
| `no_corporate_email` | No address found at all |
| `request_limit` | `maxRequestsPerCrawl` was reached before the company site was checked |

A visible gap is more useful than a plausible address that goes nowhere.

## Expected yield

**GaLaBau 2028, with the company-site lookup (December 2026):** 10 exhibitor pages, `maxRequestsPerCrawl` 20 → **8 delivered (80%)**, 1 `organiser_email` (the company site had no usable address either), 1 `request_limit`. The same 10 pages returned 0 rows before the lookup existed, because the 2028 directory shows only the organiser's mailbox.

Earlier measurement on 72 real exhibitor pages from the GaLaBau 2026 directory, before the company-site lookup was added:

| Rule set | Delivered |
|---|---|
| Role mailboxes only, exact domain match | **54–64%** |
| Plus brand matching across TLDs | **60–68%** |
| Plus named individuals at the company domain | **77–84%** |

Most of the remainder are companies that publish a parent company's or a distributor's address. Those aren't recoverable by rule — expect a practical ceiling around 80%.

## Pricing

| Event | Price |
|---|---|
| Verified exhibitor row | $0.005 ($5 per 1,000) |
| Actor start | $0.01 |

Withheld rows cost nothing. Example: 200 exhibitor pages at an 80% yield give 160 rows, so $0.80 + $0.01 start = **$0.81**.

## Limitations

- **One company per URL.** Paste exhibitor detail pages. A directory's list page is not expanded into its exhibitors yet.
- **Directory-specific selectors.** The default handler looks for the first external link and any `mailto:` on the page. Layouts vary; some directories need adjusting.
- **No JavaScript rendering.** This uses Cheerio, so directories that render exhibitor lists client-side need a browser-based crawler instead.
- **Cancellation detection is keyword-based.** It catches explicit wording; a quietly cancelled event will still pass the date check.
- **It doesn't make outreach lawful.** Verify your basis for contacting the companies you collect.

## Tests

```bash
npm test
```

50 tests, no network required. Most are built from data captured from a live directory, including the exhibitor page whose only visible email belongs to the organiser, and the directory → home page → Impressum lookup.
