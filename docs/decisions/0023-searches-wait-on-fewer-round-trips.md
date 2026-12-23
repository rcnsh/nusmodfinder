# 0023: A search waits on as few round trips as it can

Status: accepted.

## Context
A search's time is network waits, not CPU: the exact vector scan takes about 1.4 ms, while a sample
of seven live uncached searches spent a median of 115 ms embedding the query and 113 ms reading
result rows from D1 after the ranking. The rows change only with an ingest, which a deploy follows,
and the same text is embedded again each time a student changes a filter.

## Decision
- **The result cards ship in the Worker.** `data/cards.json` holds every row's card columns, built
  with the bundle from the same corpus. A search whose cards match D1 reads no result row from D1.
- **D1 says whether the cards are current.** Rebuilding the facets, the last step of an ingest,
  records the data version of the rows D1 holds in `meta` (`data_version`), and every admin write
  to `modules` removes it first. Each search reads that one row beside its other first queries. When
  it is not the cards' version (between an ingest and its deploy, during an ingest, after a
  rollback, or when the read fails), the search reads its rows from D1.
- **Query embeddings are cached by text for an hour,** as answers are. The cache is read beside the
  answer cache, so a new text waits no longer for it.

## Consequences
- D1 stays the authority: a card is served after an ingest's first write only while the replica that
  answers still lags behind it, as a row read from that replica would be.
- The uptime check takes another query when its answer reused an embedding, since that says nothing
  about Workers AI. The uptime Worker needs its own deploy for this (`npm run deploy:uptime`).
- A hand `d1 execute` on `modules` leaves the recorded version in place, so cards hide the change
  until the next facets rebuild. The deploy guard refuses such rows (`rowHashes`).
- A database whose facets were last rebuilt by an older Worker has no `data_version`. Searches read
  D1 until `npm run remote -- ingest --d1-only` runs once; with no row changed, it writes only `meta`.
- Each search costs one more D1 row read, and saves one per card and variant.
- The keyword search and typed-code lookups still read D1. They run beside the embedding.

## In the code
- `src/card-file.js` keeps each row as JSON text and parses it when a search shows it, so a fresh
  isolate doesn't parse every row. `RESULT_COLUMNS` (`src/modules.js`) is built from `CARD_COLUMNS`,
  so a card and a D1 row have the same fields; `year_prereq` is computed in both places.
- `cardsMatchD1` gives up after 1 s, so a slow version read doesn't use up D1's 3 s.
- The search log's `rows` field says where the rows came from: `cards`, `d1`, or null for none. The
  `version` span times the check; `embed;desc=cached` marks a reused embedding.
- `versionOfRows` hashes what each row holds, and gives no version when a stored `row_hash` differs.
- `recordVersion` writes a random token before it reads the rows and records the version only over
  that token, so a write in between, which removes it, leaves no version.
- An embedding is cached only once it has answered a search, so a malformed one is never reused.
- The embedding cache compares the stored texts with the ones the parse asks for, since a deploy can
  change how a query is corrected. A cached vector never clears Workers AI failures from
  the circuit (`denseRun`): it says nothing about whether Workers AI answers. It clears the dense
  index's and Vectorize's.
- The oracle trace uses no embedding cache.
