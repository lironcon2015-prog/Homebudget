# Kids Portfolio — Project Instructions for Claude Code

## Token discipline (every session, without being asked)

Invoke the `token-efficient-workflow` skill (`.claude/skills/token-efficient-workflow/SKILL.md`
at the repository root) at the start of every session in this repository and follow it
for the whole session. Do not wait to be told, and do not skip it on tasks that look small.

In short: scoped Grep/Glob before reading, `offset`/`limit` ranges instead of whole
files, never re-read a file already in context, `Edit` on the smallest block over
rewrites, no filler or "I have updated…" narration.

Two carve-outs specific to this repo, because they are correctness
requirements rather than chatter:

- **State a verification's outcome.** Tests, renders and screenshots must be
  reported honestly, including failures and anything left unverified. Silence
  after an edit is fine; silence about a failed check is not.
- **Keep code comments that explain non-obvious *why*.** Brevity applies to
  chat output, not to the codebase.

## One design language, everywhere

Consistency outranks local cleverness. Every screen must read as the same app:
a new or edited screen adopts the existing patterns rather than inventing its
own, even when something bespoke would look better in isolation.

Before adding or changing a screen, look at the screens that already exist and
reuse:

- **Page frame** — the same header (title + subtitle), the same section
  headings, the same page padding and card spacing.
- **Card grammar** — identity on the start side, numbers on the end side.
  Lists of records are collapsed cards that expand into a detail accordion;
  they do not render fully expanded, and they do not become tables.
- **Shared components** — the glass card surface, the glowing pills, the
  tinted icon bubbles, the detail row. Extend the shared helper instead of
  writing a near-copy; two near-identical helpers will drift.
- **Semantics** — gains emerald, losses red, income the only coloured amount
  in the ledger, `<bdi dir="ltr">` around every Latin or numeric run.

If a screen genuinely needs a new pattern, apply it across the other screens
in the same change so the app stays uniform — never leave one screen speaking
a different dialect.

## Mockups: ship a live HTML page, into the chat

When a task calls for a mockup or design preview:

1. **Build it as a working HTML page, not a screenshot.** The user reviews it
   by tapping, expanding and scrolling it — a static image can't show whether
   an accordion feels right or a tap target is reachable.
2. **Deliver it into the chat, not only to the repo.** Publish it as an
   Artifact and give the user the link in the reply. Merging the file to `main`
   is not delivery on its own; the user should not have to go find it.
3. Committing the source as well is fine, but the chat link is the deliverable.

An Artifact is served under a strict CSP that blocks every external host, so
inline the CSS and embed assets as data URIs — a page relying on the Tailwind
CDN or Google Fonts renders unstyled. Build the Tailwind CSS locally
(`npx tailwindcss`) and inline it.

Screenshots are a supplement, never the substitute: attach them only when the
user is away from a browser or to point at one specific detail.

## Git workflow

This app is a sub-directory of the `homebudget` repository — follow the git
and release workflow in the repository-root `CLAUDE.md`, not a separate one.

**Do not commit `dist/` or `version.json`.** CI rebuilds the offline bundle and
bumps the version after every push to `main`. Build locally to check that it
compiles, then throw the result away:
`git checkout origin/main -- invest/dist invest/version.json`. The bundle
encodes the whole source tree, so rebuilding it from a stale base silently
reverts other people's work inside a single file. A PR that touches either path
fails `generated-files.yml`.

## Repository purpose

**Kids Portfolio** — Vanilla JS SPA, Hebrew RTL, dark Tailwind theme.  
A multi-kid stock portfolio tracker: parent buys shares in one brokerage account; the app splits ownership across N kids by configurable % allocation.  Parent ghost shares are tracked internally for dividend math only and **must never appear in any UI output**.

## Key constraints

- Engine layer (`src/ledger`, `src/math`, `src/util`) is pure JS — zero DOM access.
- Ledger is append-only; all state is derived by `LedgerEngine.deriveState`.
- `proratePreservingTotal` (largest-remainder) is used everywhere money/shares are split across kids to avoid rounding leakage.
- SELL is kids-only (parent shares are never sold via this app).
- No WITHDRAW in v1.
- Quote source: manual `quotes` map, refreshed from the Cloudflare worker — see
  "Quotes" in `ARCHITECTURE.md`.

### The quote worker is generated, and deployed by hand

`worker/quote-proxy.js` is a **build artifact** of `worker/src/quote-proxy.js` +
`src/io/quoteSources.js`. Edit the sources and run `npm run build:worker`; CI
(`tests.yml`) fails when the committed bundle does not match. The bundle is
committed on purpose — it exists to be copied out of GitHub and pasted into the
Cloudflare dashboard.

**Nothing in this repo deploys it.** No workflow touches Cloudflare and there is
no `wrangler.toml`. A change to the worker is not live until a human pastes it,
which is why the client tolerates an old deployment: `/quotes` answering the
legacy `missing ?url=` 400 is how it detects one and falls back to the
per-ticker path.

`quoteSources.js` is the one copy of the source-and-parsing logic and runs in
both the browser and the worker. Do not add a second copy to either side — they
drift in the way that makes a price *wrong* rather than missing, and no diff
review catches that. Its tests are `tests/quoteSources.test.mjs` in the repo
root, where CI runs them.
- Persistence: `LocalStoragePersistence`, key `juniorinvest:v1`.

## Hosting — shared origin with the budget app

The app is served from `https://homebudget.lironcon.com/invest/`, i.e. the same
origin as the budget app at the site root. That is deliberate and load-bearing:
`localStorage` is per-origin, so a shared origin is the only way the portfolio
reads the same data whether it is opened standalone on a phone or inside the
budget app's desktop shell. Its former subdomain `invest.lironcon.com` now only
serves a hand-off page that migrates old data here.

Consequences to respect when editing this app:

- **Never touch origin-wide APIs.** No `serviceWorker.getRegistrations()`
  teardown, no `caches.keys()` sweep — both would take down the host app's
  service worker and update mechanism, not just ours. Cache invalidation here
  goes through the versioned importmap in `index.html`, which only covers our
  own module graph.
- **Keep `manifest.webmanifest` paths relative.** `start_url` and `scope` of
  `./` resolve to `/invest/`, which is what makes this install as its own PWA —
  a separate icon and shell from the budget app — despite the shared origin.
- **Prefix every storage key with `juniorinvest:`.** The key namespace is shared
  with the budget app's `fin*` keys, and `DriveSync` selects ours by that
  prefix. Anything under `juniorinvest:drive*` is sync bookkeeping and is
  excluded from the payload on purpose — pushing our own file id and pull
  timestamps would have each device overwrite the others' place in the sync.
- **Sync is ours, not the host's.** `src/io/DriveSync.js` owns
  `kids-portfolio.json`; the budget app owns `finance-app-backup.json` and does
  not carry our keys. One writer per file. Do not "unify" the two backups — two
  apps behind one document is exactly the race this split removes.
- **A pull must never re-enter the write path.** It applies keys, then calls
  `StateManager.reloadFromPersistence()`, which re-renders WITHOUT saving.
  Routing it through `_commit()` would echo the pull straight back to Drive as
  if the user had just made that edit.
- **Prices are merged by their own recorded time, not by who wrote last**
  (`src/io/PricingMerge.js`). The cloud file is whichever device wrote most
  recently, and that says nothing about quotes: a phone that added a transaction
  ten minutes ago can be carrying week-old prices, and applying its file raw
  walks the valuation backwards. So a pull takes the incoming ledger, kids and
  funds whole, but each quote and the FX rate are decided per entry on
  `asOfTs` — prices only ever move forward.
  - `asOfTs` (full ISO) is written next to the date-only `asOf` on every
    `upsertQuote`/`setFxRate`. `asOf` stays as-is: it is what the UI prints and
    what older portfolios carry. A date-only value is read as **00:00 of that
    day**, so a timestamped refresh from today outranks a legacy quote dated
    today — end-of-day would have inverted that.
  - **Which tickers exist is the base's call.** Only tickers present on both
    sides are compared, so a merge can never resurrect a quote the other device
    deleted, nor price a security the incoming state does not hold.
  - A pull that kept local prices **pushes them back** — no commit happened, so
    `schedulePush` would never fire and the cloud would stay stale. Two devices
    that each refreshed different tickers converge on the union, and re-merging
    is a no-op (there is a test for exactly that).
  - The conflict branch where the user chooses to **overwrite** the cloud still
    absorbs the cloud's newer prices first (`_absorbRemotePricing`). Choosing to
    keep local edits is not a decision to keep stale prices, and quotes are
    independent of the ledger so absorbing them cannot cost a transaction.
  - `npm run test:pricing` covers the merge; it is a pure module precisely so
    this logic is testable without a browser or a Google account.
- **Assume the app may be embedded.** Inside the host's desktop shell it runs in
  a same-origin iframe with `?embed=1`, which sets `.embedded` on `<html>`.
  Layout must not assume it owns the viewport.
