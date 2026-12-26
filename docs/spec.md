# Invoice Ingester, version 1 specification

Agreed 17 September 2026. This document is the stable half of the project. It says what gets built and why. The moving half is the issue board, where each unit of work changes state daily.

A visual version of this with wireframes and flow diagrams is in [`plan.html`](plan.html).

Three companion documents cover what launching to outside customers requires, researched 7 October 2026:

- [`compliance.md`](compliance.md), the legal and data protection work, and the accounts and tenancy that have to precede it
- [`payments.md`](payments.md), the payments layer and the tax and consumer rules attached to it
- [`currency.md`](currency.md), currency beyond the three this version reads

The single user decision in section 2 below is a version one decision and the first of them to be reversed.

## 1. Scope

Version one does six things:

1. Accept invoice files by drag and drop, PDF or image.
2. Extract the vendor, invoice number, date, line items, taxes and totals.
3. Validate the extraction arithmetically before saving.
4. Resolve the vendor, creating one if it is new.
5. Match line items to a catalogue of items, with a human step for borderline matches.
6. Answer two questions: what have I paid for this item over time, and what have I paid this vendor in total.

Contracts are version two and are described in section 9.

## 2. Decisions

| Question | Decision | What it rules out |
|---|---|---|
| Contracts | Version two | Contract ingestion, term extraction, variance detection |
| Users | Hosted, single user, one password | Sign up, accounts, per tenant queries |
| Input | Drag and drop upload | Inbound email, chat interface |
| Extraction | Vision model with a strict output schema | Regex and per vendor templates |
| Provider | Claude API or OpenRouter, set in settings | Being locked to one vendor |
| Locale | India first, GST and GSTIN and rupees | Generic multi currency |
| Vendor identity | GSTIN as the key, name as fallback | Fuzzy vendor matching |
| Item identity | Normalise, trigram match, confirm the middle band | Silent automatic merging |
| Payoff | Price history per item, vendor spend totals | Alerts, which are version two |

### Why hosted, and what a visitor sees

The app is deployed so the link works for anyone who opens it. What they get is the home page: what the product does, shown with real screens and invented figures. Everything else needs the password, held in an environment variable. This is middleware and a cookie, not an authentication system.

**Changed on 2026-09-23.** Browsing used to be public against seeded demo data. Tables of someone else's invoices teach a visitor nothing about the product, so the home page carries the story and the app is for whoever signs in. The cost is real: anyone who will not sign in never sees it working, which is why the home page has to be good and why screenshots (#30) matter more than they would otherwise.

**Changed again on 2026-10-21 (#233).** The cost above turned out to be the whole problem: every visitor reached a Sign in button they could not use. There is now a second kind of session, the demo, which anyone can take. It reads everything and changes nothing. The proxy refuses any request from it that is not a GET, HEAD or OPTIONS, which covers API routes and server actions alike, since an action is a POST to its page, and it never shows settings, where the paid keys live. The role is inside the signature, so it cannot be edited off a token, and every write guard in the app still asks for the owner, so the proxy is not the only thing in the way. Allowing every GET is safe only while no GET handler writes, so a test lists the GET handlers and fails when a new one appears. An owner who is already signed in is never swapped onto a demo session, which a cross-site form could otherwise do. Every screen shows a demo session a bar saying the data is invented and read only, its nav leaves out Upload and Settings, and the invoice and contract review screens render with every control disabled (#234). This only works because production holds nothing but the seeded demo: the day it holds real invoices, the demo has to go first.

A page requested without a session redirects to sign in, carrying where you were going, so signing in lands you there rather than at the start. That return path is only ever a path on this site: it arrives in the URL, and a sign in page that forwards to another site on request is a phishing tool with your own domain on it. An API route answers 401 instead, so a fetch gets a readable error rather than the HTML of the sign in page.

A session lasts 14 days and nothing about it is stored on the server. Signing out clears the cookie in that browser only. Changing the password ends every session at once, because the password is part of what each session's signature covers, so a cookie copied off another machine stops working the moment the password changes.

## 3. Stack

- Next.js App Router, TypeScript, deployed on Vercel.
- Postgres on Neon through the Vercel integration.
- Vercel Blob for the original invoice files.
- The `pg_trgm` extension for item matching.
- Anthropic TypeScript SDK, or the OpenRouter HTTP API, for extraction.

Item matching runs in Postgres rather than in application code. Trigram similarity is a built in index type, so matching is a query with a threshold instead of a library plus a scoring function.

## 4. Data model

```
vendor
  id              uuid pk
  gstin           text unique nullable
  name            text
  normalized_name text
  address         text nullable
  created_at      timestamptz

invoice
  id              uuid pk
  vendor_id       uuid fk -> vendor
  invoice_number  text
  invoice_date    date
  subtotal        numeric(14,2)
  cgst            numeric(14,2) default 0
  sgst            numeric(14,2) default 0
  igst            numeric(14,2) default 0
  total           numeric(14,2)
  blob_url        text
  status          text              -- pending | needs_review | confirmed
  extraction_meta jsonb             -- provider, model, tokens, raw response
  created_at      timestamptz
  UNIQUE (vendor_id, invoice_number)

line_item
  id               uuid pk
  invoice_id       uuid fk -> invoice on delete cascade
  raw_description  text
  hsn_code         text nullable
  quantity         numeric(12,3)
  unit             text nullable
  unit_price       numeric(14,4)
  amount           numeric(14,2)
  item_id          uuid fk -> item nullable
  match_confidence numeric(4,3) nullable

item
  id               uuid pk
  canonical_name   text
  normalized_name  text
  created_at       timestamptz
```

Two details carry most of the weight:

**`UNIQUE (vendor_id, invoice_number)`** makes duplicate detection a database constraint rather than a feature someone has to remember to build. Upload the same invoice twice and the write is refused.

**`line_item.item_id` is nullable**, so an unmatched line still saves. It just does not appear in price history yet. Ingestion never waits on matching, which keeps the two flows independent.

`raw_description` is never overwritten. Matching adds a link, it does not rewrite what the vendor printed, so a wrong match can be undone without losing anything.

`extraction_meta` records which provider and model produced each invoice. It costs nothing and it is the only way to tell later whether one model reads a particular vendor's layout better than another.

## 5. Extraction

Four files, and only the last two differ by provider:

```
lib/extract/schema.ts      the JSON schema plus a zod parse, shared
lib/extract/anthropic.ts   Anthropic SDK, claude-opus-5, strict tool schema
lib/extract/openrouter.ts  OpenRouter, response_format json_schema
lib/extract/index.ts       reads settings, calls one, returns one type
```

Both paths return the same object and both run through the same zod parse before anything touches the database.

The response is a verdict first and the invoices second: `{ reason, is_invoice, invoices }`, still one call per file. `reason` is one sentence on what the file is. When `is_invoice` is false, `invoices` is empty, no draft is created, the stored file is deleted, and the upload row says "Not an invoice" with the reason. Without that way out, a photo or any other non invoice has no valid answer except an invented one, which is exactly what the first real non invoice upload produced.

`invoices` holds every invoice in the file, each with the `first_page` and `last_page` it spans. Continuation pages belong to the invoice they continue, and printed copies ("Original for recipient", "Duplicate for transporter") are returned once. Page ranges are checked against the real length of the file, so a range past the last page, or a second page on an image, fails the extraction rather than opening the original in the wrong place. Ranges may overlap, since one page can hold two small receipts. Each invoice becomes its own draft, all written in one transaction and all sharing the one stored original. The review screen opens the PDF at that invoice's first page, and saving or discarding one moves on to the next draft from the same file.

The upload page states a limit of 15 invoices per file. Only the page count can be checked before paying for a call, so a PDF over 30 pages is refused at upload, and so is one whose pages cannot be counted, and a file that still turns out to hold more than 15 invoices keeps its drafts and says it was over the limit.

A shared original is deleted only when the last draft or saved invoice using it goes. Discarding a draft deletes the row, takes a Postgres advisory lock on the file, and checks for anything else still using it, so two siblings discarded at the same moment cannot each see the other and both keep the file.

### Claude path

Anthropic TypeScript SDK, model `claude-opus-5`, adaptive thinking, and a tool definition with `strict: true` so returned arguments are guaranteed to validate. PDFs are sent as a document content block, images as an image block. Roughly two to four cents per invoice.

### OpenRouter path

OpenAI compatible endpoint with `response_format` set to a json_schema, using the model ID chosen in settings.

### The model list

`GET https://openrouter.ai/api/v1/models` returns, per model, an `architecture.input_modalities` array and a `supported_parameters` array. The app uses these rather than a maintained list:

1. Fetch the catalogue server side, cache for 24 hours.
2. Keep only models that can actually do the job: modalities include both `image` and `file`, supported parameters include `structured_outputs`, the model is not a `:batch` variant, and it carries a real price.
3. Order by price, cheapest first. The filter has already removed everything that cannot read an invoice, so price is the only question left.
4. Show them all. The two models that have been tried on a real invoice carry a note on the option, not a position at the top.

A pinned list of model IDs goes stale within weeks, and a retired ID does not fail when it is selected. It fails later during an upload, which is the worst place to discover it. Filtering against the live catalogue means every option in the dropdown is a model that exists and can do the job.

`file` is not a detail. PDFs are sent as a file part, and a model without it fails on every PDF: `openrouter/free` passed the earlier filter, priced itself at 0 so it sorted to the top of the list, and broke extraction the moment it was selected. A `:batch` variant is queued rather than answered, which is wrong for someone waiting on an upload. A model saved before it stopped qualifying falls back to the default at call time, rather than failing during an upload.

No free model qualifies. Every free model that does images and structured output lacks `file` support, so there is no free option for a product whose main input is a PDF. The default is `google/gemini-2.5-flash`, about $0.0026 an invoice.

If OpenRouter is unreachable the app uses the last cached list, and if there is no cache it says so rather than showing an empty dropdown. The two recommended IDs are matched by string, so a retired one loses its badge instead of breaking the page.

### What a batch costs

Reading is paid for from the user's own key, whether or not they save what comes back, so the upload screen says what a run will cost before it starts rather than after. The figure is a range, from the configured model's catalogue price against the token counts real calls have used: a one page photo and a five page PDF holding three invoices are not the same call, and a single number would be a precision nobody should trust. A model with no known price says so instead of guessing.

A batch at or above the confirm threshold, five files by default and a setting, asks before spending. After a run, the screen shows what was actually spent, added up from the tokens each call reported, beside the estimate it gave beforehand.

### When it does not work

Every failure says what happened and what to do about it: a key that was never saved, a key the provider rejected, an account out of credit, a file too large for the model, a provider rate limiting or briefly broken, a call that never came back, and a model that answered with something other than an invoice. A message names the provider and the status, never a key, a token or the provider's own error body, which can quote the credential back.

Only two of those are retried, once: rate limited, and briefly broken. A rejected key gives the same answer the second time, and a refusal costs money to be told the same thing. Calls carry a 90 second timeout, so a provider that never answers is reported rather than held until the platform kills the request.

A password protected PDF is refused at upload. The page count is readable with encryption ignored, but the contents are not, and a model handed the same locked file would fail after being paid for it.

### Validation

Two arithmetic checks run before any save:

1. Line item amounts sum to the subtotal.
2. Subtotal plus CGST plus SGST plus IGST equals the total.

Both within a configurable tolerance, one rupee by default, for rounding. Failing either sets status `needs_review` with the disagreeing figures highlighted, instead of `confirmed`.

Two more checks catch a model that fills in the form for something that is not a bill even though it could have declined: a total of zero, and a placeholder invoice number such as "unknown" or "N/A". Both add up perfectly, so the arithmetic alone would pass them. Either one sets `needs_review`.

Two more flag duplicates rather than letting them through to the unique constraint at save time: the same supplier and invoice number appearing earlier in the same file, which is usually a printed copy, and one already saved. These, and the two above, are shown on the review screen under "Check this before saving", apart from the sums.

This is the highest value code in the build relative to its size. A model that quietly invents a number is worse than one that fails loudly, because a wrong total flows straight into the spend figures and nothing announces it.

## 5a. Analytics and spend

PostHog carries product usage and crashes, so it can all be read from a phone. Page views and the flow through the app go from the browser; `extraction_completed` goes from the server on every provider call, carrying provider, model, tokens, cost, pages, invoices found, duration and outcome. Crashes are captured on both sides, with `error.tsx` and `global-error.tsx` so a crash shows something usable rather than a white screen. Without `NEXT_PUBLIC_POSTHOG_KEY` the app behaves exactly as before and sends nothing.

Nothing in an event identifies a supplier or an amount charged: counts, model names and costs only. An analytics tool is not a place to keep someone else's books. That takes more than leaving fields out, because content leaks in through side doors: a failure's message can be the model's description of the file, an error can quote an invoice number, a page view's query string is whatever was typed into search, and a click carries the text of what was clicked. So a failure is sent as its outcome code only, errors go with their type and stack but no message, URLs lose their query strings, and clicked text and attributes are masked. Session replay, when the PostHog project turns it on, records with all text and inputs masked and keeps no request headers, bodies or query strings, so a recording shows layout and clicks rather than anyone's books. The rules live in `lib/analytics/scrub.ts` and run on both sides.

**The event names, settled (#200).** Every event and the properties it may carry live in one typed map, `lib/analytics/events.ts`. Names are `object_verb_past_tense` in lower snake case, because renaming an event later splits its history in two. Properties are codes, counts, booleans, durations, model names and enum values, never a name, a figure from a document, free text or a row id. `capture` in the browser and `track` on the server both take the map, so an unlisted event or property does not compile, and `test/event-taxonomy.test.ts` fails the type check if that ever loosens. `upload_extracted` (what the person saw, from the browser) and `extraction_completed` (what the call cost, from the server) are one moment measured from both sides, and both stay.

The same figures are written to `extraction_event`, which is the record that has to be right. An event can be blocked by an ad blocker, lost with a dropped request or aged out of a retention window, and none of those should be able to lose the record of what was spent. It also works offline, and #41 needs it to price a batch before extracting it. Settings reads it for calls and spend today and this month. A call the catalogue had no price for is counted but not costed, and the total then reads "or more" rather than pretending to be exact.

## 6. Matching

### Units

A price only means something with a unit attached, and two prices only answer each other in the same unit. Units that are genuinely convertible are converted to a base: grams, millilitres, centimetres, or one thing. A line with no unit printed is one thing, so "3 staplers at Rs320" and "3 pc at Rs320" are the same line.

Pack sizes are not units and are not guessed at. A ream is 500 sheets of one particular paper rather than 500 of anything, and a box is whatever the supplier put in it. Two prices per ream still answer each other, so they are compared as printed; a ream against a sheet is refused, with the reason on screen and every purchase still listed at the price its invoice printed. Being told two prices cannot be compared is useful. A confident comparison that is wrong by a factor of 500 looks exactly like a right one, which is the same argument as holding a failed arithmetic check.

Product specific pack sizes, "this vendor's ream is 500 of this paper's sheets", need a conversion recorded per item and a screen to record it. That is not built: guessing it is worse than saying so.

### Vendors

GSTIN exact match resolves to an existing vendor. Where no GSTIN is printed, a normalised name comparison is used instead, and the result is flagged on the review screen for confirmation rather than accepted silently. New vendors are created from the review screen.

A contract has no GSTIN to match on, so its review screen opens the supplier field on an existing vendor only when the normalised name is the same, and otherwise on the new supplier the contract names. The match is exact once case and punctuation are off, with no partial or suffix stripping: attaching a contract to the wrong supplier flags invoices from someone who never signed it while every rate on screen still reads correctly, so nothing downstream would catch it.

A supplier's name and address keys are built by `normalizeName` and `normalizeAddress` in `lib/vendors/normalize.ts`, and by nothing else: case, punctuation and spacing come off, every letter, mark and digit stays in any script, and words are neither dropped nor reordered. This replaced the item normaliser, which deletes filler words such as "quality" and sorts the rest. That is right for a line description and wrong for a company: "Jain Quality Traders" and "Jain Traders" shared a key, the unique index treated them as one supplier, and a save silently landed on the wrong one (#217). Rows saved before the change are brought onto the new keys by `npm run rekey-vendors`, run once straight after the code is live. Until it has, a contract confirmed against a supplier still on an old key is refused with the saved supplier named, not renamed. It cannot split suppliers that were already merged, because nothing stored says which invoice came from which; a supplier whose invoices look like two companies has to be looked at by a person.

### Items

Normalise the description, then score it against `item.normalized_name` using trigram similarity:

| Score | Behaviour |
|---|---|
| 0.85 and above | Link automatically, reversible later |
| 0.60 to 0.85 | Show as a suggestion to accept or reject |
| Below 0.60 | Create a new catalogue item |

Both thresholds are editable in settings. The right values depend on how varied the real invoices are, which is not knowable before there is data in the system.

Measured against real descriptions, the bands overlap and no single threshold separates same from different: "HP 802 Cartridge" and "HP 803 Cartridge" are different products and score 0.79, while "Stapler HD-45" and "Stapler HD45" are one product and score 0.69. That is the argument for the middle band. At the defaults, a spelling difference that survives normalisation is offered for a decision rather than linked, and the two cartridges are never silently merged.

A line in the band is saved unlinked, with the candidate recorded in `match_suggestion`. Linking it would merge two products on a guess and creating an item would split one product's history on the same guess, so neither happens until someone says which it is. Scoring runs in Postgres against the GIN index, with `pg_trgm.similarity_threshold` set per transaction to the suggest threshold so the index does the filtering.

Normalisation lowercases, strips punctuation, units and pack sizes, and drops filler words. It has its own tests because one change there shifts every score in the system.

### Merging two items

Two catalogue entries can be folded into one from the item screen: every purchase moves across, any unanswered suggestion moves with it, and the emptied entry goes. All in one transaction, with both rows locked in a fixed order so two merges naming the same pair from opposite sides cannot wait on each other forever.

This is the undo for a wrong automatic link, and it is what makes automatic linking safe to offer at all. Without it one bad match is permanent and every threshold has to be set defensively. It is also the one thing in the app that cannot be undone, since afterwards nothing records which purchase came from which entry, so the confirmation says what will move, where, and that it is final.

## 7. Settings

- **Extraction:** provider selection, API key entry, model dropdown for OpenRouter, and a test connection action.
- **Matching:** the automatic link and suggestion thresholds, both editable and saved together, since a suggest threshold above the link threshold would mean a band that links and suggests at once.
- **Invoice defaults:** the rounding tolerance, editable, refused below zero and above 100 rupees where the check stops catching anything worth catching. The financial year start is shown as a reading: nothing reads it yet, and a control for a value nothing reads looks like a setting and changes nothing.
- **Data:** CSV export, reset demo data.

### Key handling

Keys are entered in settings and encrypted at rest with AES-256-GCM, using a master key held in an environment variable rather than in the database. Once saved a key is never returned to the browser. The field shows a masked form with the last four characters and the only action is Replace. Test connection makes one cheap call and reports pass or fail without echoing the key. Settings is behind the session like every other screen, and the routes behind it reject requests without the cookie.

## 8. Screens

| Screen | Purpose |
|---|---|
| Upload | Dropzone plus per file progress and status |
| Review | Original rendered beside editable extracted fields |
| Invoices | Every saved invoice, newest first, narrowed by supplier and date range; a row opens the invoice as saved, with its lines |
| Item search | Price history, total paid, cheapest vendor, every purchase |
| Vendor detail | Total spend, invoice list, most purchased items |
| Suggestions | Queue of borderline item matches to accept or reject |
| Findings | What was billed that disagrees with a contract, with a count in the nav like Suggestions has |
| Settings | As above |

The nav reads Upload, Items, Invoices, Contracts, Vendors, Suggestions, Findings, Settings. Invoices exists because an invoice was reviewed once and afterwards could only be reached through a vendor or an item, which left the nav without an honest entry for the thing the whole product is about. Findings has its own entry rather than a tab on the invoice because a held invoice nobody can find is the same as no check at all. Spend by vendor and by item stay on their own pages and are not rebuilt on the invoices list. Line order is not stored, so a saved invoice lists its lines alphabetically rather than as printed.

The review screen puts the original beside the fields because checking an extraction means comparing it to its source. Any layout that makes you hold a number in your head while scrolling has already failed.

**Clicking a field does not highlight where it came from, and will not.** Decided 2026-09-24, recorded here because the spec promised it and the schema never supported it. Three options were open: drop it, ask the model for a page number per field, or ask for bounding boxes per field.

Bounding boxes are the version people picture, and they are the one to refuse. Every box is a guess by the same model that guessed the value, accuracy varies by model, and the cost lands on every extraction whether or not anyone clicks. A box drawn slightly wrong is worse than no box: it points confidently at the wrong line and invites someone to confirm a figure they have not actually checked, which is the failure mode this product spends its arithmetic checks avoiding.

A page number per field was the middle option and is nearly free, but it answers a question few invoices ask. Most are one page, and the multi invoice work already opens the original at the page its invoice starts on, which is the part that was actually getting people lost.

So: the original opens at the right page, the fields sit beside it, and neither claims to know where on the page a number came from. If real use shows people hunting within a long page, the page number per field is the next step, and bounding boxes stay refused until a model's boxes can be shown to be right more often than they are wrong.

Every screen says something purposeful before it has data, and each one carries the action that fills it rather than a bare "no results". The demo data hides most of these, so they are first seen by whoever runs this on their own invoices, which is the worst moment to find a dead end. A search that matches nothing is worded differently from a screen with nothing in it, since the first means try again and the second means start. An item with one purchase says so instead of drawing a trend line through a single point. The one thing the demo does leave undecided is a draft on the review screen: `npm run seed` writes an invoice image the repository generates itself (a PNG, since the screenshot browser cannot show a PDF inline) whose total does not add up, marked `draft.is_demo` (migration 028) so a reseed replaces it and the screenshot run can refuse a database holding anyone else's.

### The original, from anywhere a figure appears

Every invoice row on the vendor and item screens carries an icon that opens the stored original in a dialog over the current screen. Checking one number should not cost your place in a list, and the dialog carries a link to open the file in a new tab for printing or reading it full size. A multi invoice PDF opens at the page that invoice starts on, which is why `content_type` and `first_page` are copied from the draft onto the invoice when it is saved. Rows with no stored original, the seeded demo data and anything saved before originals were kept, show no icon rather than an icon that opens nothing. The same goes for a row whose content type is unknown: a PDF rendered as an image is a broken box. Invoices saved before the column existed are backfilled by `npm run backfill-originals`, which reads the first bytes of each stored file and matches the signature. The file name is not evidence: uploads are accepted on the type the browser reports and keep whatever name they came with, so a JPEG called invoice.pdf is possible. Anything whose bytes match nothing is left unset, and shows no icon. Originals need a session, so the icon is only rendered for a signed in visitor.

### Reviewing without a mouse

The review screen is used more than any other: every invoice passes through it, and a stack of twenty is slow by mouse in a way one invoice never shows.

Focus starts on the first field, so a review begins by reading rather than by hunting for a way in. Enter saves when the figures agree, and does nothing when they do not, because saving a flagged invoice should be a deliberate act rather than a reflex. Alt and right arrow opens the next invoice from the same file, so a multi invoice PDF is walked without going back to the upload list. The shortcuts are stated on the screen rather than left to be discovered.

### Suggestions

The borderline matches, one card each: what the invoice called it, what the catalogue calls the candidate, and how alike they are. The two names are what the decision is made on, so the score is a note rather than the headline.

Accepting links the line at the score it was accepted on. Rejecting gives the line an item of its own and records the answer, so the same question is not asked again tomorrow. Both write the decision and the link in one transaction, and the first answer wins if two arrive at once. The nav carries the waiting count, since a queue nobody can see is a queue nobody empties.

### After an invoice is saved

The invoice page shows one sentence on where the invoice stands and one main action. First match wins:

| State | Main action | Also |
|---|---|---|
| Void | Restore | |
| Figures disagree | Fix figures | Accept as printed, Void |
| Paid | Undo paid | Void |
| On hold, set by hand | Release hold | Void |
| On hold, contract finding | Review the difference | Void |
| Ready to pay | Mark as paid | Put on hold, Void |

"Mark as paid" records a payment made elsewhere. Nothing is sent to a bank or an accounting system.
A finding holds an invoice when the line is billed above the contract, outside its period, or not in it.
Billed below does not hold. A finding that appears after payment does not undo the payment.
One invoice, or the filtered list, downloads as CSV, one row per line. Cells that would run as a spreadsheet formula are quoted. Nothing syncs to an accounting system.
Edit reuses the review form over the same invoice. A line whose description is unchanged keeps its item. Paid and void invoices are not edited until that is undone.
A confirmed contract says how many of the supplier's invoices were checked and how many findings are open. Reopen to change returns it to review; its rates do not count until it is confirmed again.
Saying a suggested match is a different thing gives the line an item of its own. A line's item can be changed from the invoice. Merging moves contract rates and other names with the purchases. All three check the supplier's invoices again.
A void invoice stays on record and is left out of spend, price history and findings.
Ready and held are worked out from the stored columns and line tags, never stored.
A finding can be accepted from its own screen. Accepted findings leave the list and stop holding the invoice; if a later check gives a different amount, it is open again.

## 9. Version two, contracts

A contract carries a vendor, a period, and agreed rates per catalogue item. Invoices link to the contract in force on their date, and a billed unit price that disagrees with the contracted rate is flagged.

This is the most useful thing the product could eventually do, and it is deliberately last. A variance check built on unreliable extraction produces confident wrong answers, which is worse than no check. The version one data model already accommodates it, since contracts attach to a vendor and reference catalogue items and both exist from the start, so nothing needs reshaping.

## 10. Not in version one

| Left out | Reason |
|---|---|
| Multiple users and accounts | One password gates edits. Nothing here needs tenancy. |
| A separate OCR step | Vision models read scans directly. A second pipeline buys nothing. |
| Price alerts | Needs a baseline of real history first. |
| Bulk upload queues | Several files at once is enough. Hundreds is not a problem this has. |
| Accounting integrations | CSV export covers it. Tally and Zoho are their own project. |

## 11. Tests

One test file, covering the three pieces of logic where a mistake would not announce itself:

- **Normalisation**, because every match score depends on it.
- **Match thresholds**, that the three bands behave correctly at their boundaries.
- **Arithmetic validation**, including the rounding tolerance and each tax combination.

Everything else is a page rendering or a database query, and those fail loudly on their own.

## 12. Open questions

Neither blocks the build.

- Which two OpenRouter models get the recommended badge. Best decided by running the same ten invoices through the shortlist once extraction works, rather than picked in advance.
- Whether a visitor can try it without the password. A one click demo session would let a recruiter walk the flow without being handed the password, and it spends API credit, so it stays a question rather than a feature.
