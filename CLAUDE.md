@AGENTS.md

# Invoice Ingester

Project-specific notes on top of the global CLAUDE.md rules.

## What this is

Drop in an invoice, extract the particulars, match vendors, search spend by vendor or by item.
Contracts are v2: upload a contract, extract the rates, and check invoices against them.

Live at invoice-ingester.vercel.app. Repo: github.com/bharathmay-boop/invoice-ingester.

## Stack

- Next.js App Router on Vercel (Fluid Compute). Middleware is `proxy.ts`.
- Postgres on Neon. Tests create a throwaway schema via `DATABASE_SCHEMA`.
- Tailwind 4 and shadcn/ui (Radix). `cn` from the shadcn `cn` package.
- `motion` 13.5.1 through the `Reveal` component and `lib/reveal.ts`.
- Tests: `node --test` with `--conditions=react-server`. Source-reading tests are the repo style for client components.

## Board

GitHub Projects #1, repo bharathmay-boop/invoice-ingester.

- Status field ID: `PVTSSF_lAHODzpVnM4Bj390zhiqtHg`
- Options: Backlog `dd814802`, Ready `6f3fd16d`, In progress `e0c43ef2`, Done `bf2c1d77`

## Pushing and merging

Same gate as global CLAUDE.md section 3: full suite + tsc + lint all pass, and the change has a test that fails without the fix. Verify by reverting.

Kimi K2.5 on OpenRouter (`openai/kimi-k2-5`) is the reviewer. The review scripts live in `$TEMP/kimi/`:
- `kimi-review.mjs` reads the key from `.env.local`, retries 3 times, writes `reviews/pr-N.md`
- `after20.sh` waits 20 min, checks for Greptile/Graphite bot comments, runs Kimi only if neither reviewed
- `merge.sh <pr> <issue>` posts the review, merges when green, sets board to Done
- `gate.sh` runs the suite up to 3 times (Neon network flakes), then tsc and lint. Always use as `gate && push`, never `;`-chained.

**Production migrations and deploys need Bharath's OK.** Migrations run manually via `npm run migrate`. Merging to main auto-deploys to Vercel.

## Planning artifacts

`docs/planning/` holds the original spec (`invoice-ingester-plan.html`) and the contracts design session (`invoice-ingester-contracts-session.html`).

## Security rules (section 10 of global CLAUDE.md applies, plus)

- Never surface the `OPENROUTER_API_KEY`, `DATABASE_URL`, `CONTRACT_READER_SECRET` or PostHog key values.
- The demo user shares the database with real users. `onlyDemoData()` in `lib/demo/notice.ts` guards what the demo can see.
- All analytics events go through `lib/analytics/events.ts`. No event may send document content, invoice numbers, search terms, or raw exception messages.

## Docs maintenance

When a change touches a contract, spec, or compliance area, update `docs/spec.md` and `docs/compliance.md` in the same PR.

## Roadmap audits

Dated CEO/CPO/CTO roadmap audits (spec + planning docs + open issues, run against `openai/gpt-6-astra-pro` on OpenRouter) live in `docs/audits/`. See the most recent one there for the convention.

## Binary and probability questions go to Jev

Jev is TypeSafe's System One model, on OpenRouter as `typesafe/jev-router`. It picks the model and the reasoning effort per request. It has 1M context and takes text, images, files, audio and video.

Send it any yes or no question, and anything that wants a probability or a confidence instead of prose. A frontier reasoning model asked "is this a contract or an invoice" pays for deliberation that a snap judgement answers as well.

Only when the flow already needs two or more model calls. If one call does the whole job, do not add a Jev call to classify something that call can return as a field. Invoice and contract extraction are one call each today and return everything the screen needs, so neither gets a second call. A second call is justified when the pipeline was making one anyway, when a routing decision has to be taken before the expensive call, or when a cheap gate can stop the expensive call from running.

Pricing is variable because the router chooses, so quote it from OpenRouter at the time.
