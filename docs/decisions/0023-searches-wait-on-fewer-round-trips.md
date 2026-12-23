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
  to `modules` removes it first. A search reads that one row beside its other first queries. When
  it is not the cards' version (between an ingest and its deploy, during an ingest, after a
  rollback, or when the read fails), the search reads its rows from D1.
- **An isolate remembers a match for 30 s,** so a student changing filters doesn't wait on D1 each
  time. A mismatch is never remembered.
- **The keyword search runs in the Worker** over `data/keyword-index.bin`, an index of the same corpus
  built by SQLite's own FTS5, with FTS5's bm25 and weights. It is used while D1's data version is the
  cards', the index's and the vectors bundle's; otherwise D1's FTS5 answers.
- **Query embeddings are cached by text for an hour,** as answers are. The cache is read beside the
  answer cache, so a new text waits no longer for it.

## Consequences
- D1 stays the authority: a card is served after an ingest's first write for at most the 30 s an isolate
  remembers a match, plus any lag of the replica that answered. The answer cache already holds a
  whole answer for an hour, so this adds nothing a student could notice.
- The uptime check takes another query when its answer reused an embedding, since that says nothing
  about Workers AI. The uptime Worker needs its own deploy for this (`npm run deploy:uptime`).
- A hand `d1 execute` on `modules` leaves the recorded version in place, so cards hide the change
  until the next facets rebuild. The deploy guard refuses such rows (`rowHashes`).
- A database whose facets were last rebuilt by an older Worker has no `data_version`. Searches read
  D1 until `npm run remote -- ingest --d1-only` runs once; with no row changed, it writes only `meta`.
- A search costs at most one more D1 row read, and saves one per card and variant.
- Typed-code lookups, and masks in code order (`rangeMembers`), still read D1.
- When the versions differ, the keyword search starts only after the version read.
- Equal scores order by course code, as they do in the eval, which loads the corpus in code order.
  D1 orders them by rowid, so a course added after production's first load ties last there. Over
  515 test queries, moving the 55 courses added between the two production corpora last changes 19
  top 50s and 4 top 10s, all among equal scores.

## In the code
- `src/card-file.js` keeps each row as JSON text and parses it when a search shows it, so a fresh
  isolate doesn't parse every row. `RESULT_COLUMNS` (`src/modules.js`) is built from `CARD_COLUMNS`,
  so a card and a D1 row have the same fields; `year_prereq` is computed in both places.
- `scripts/build-keyword-index.mjs` takes its terms and counts from `fts5vocab`, so indexed text is
  tokenised and stemmed by FTS5. Only the query's terms go through `ftsTerm` (`src/porter.js`).
- `bm25Scores` keeps the constants and the order of operations of SQLite's `fts5_aux.c`, including the
  1e-6 floor for a term in over half the courses. Scores still differ from D1's in the last bit
  (4e-16 relative) on arm64, where a compiler may fuse a multiply and an add. So
  `test/keyword-parity.js` lets two courses swap only when their scores agree to 1e-12.
- `foldDiacritics` strips one accent from a Latin letter and leaves a letter with two (`ồ`), as
  `unicode61` does by default. It doesn't copy its Greek and compatibility folds (`ς`, `ſ`).
- An eval run writes cards and an index of its own corpus (`writeRankerRows`) and fails if a search
  reads its rows from D1, so the ranking lock covers the Worker's keyword search.
- The index numbers courses as the vectors bundle does, in code order, so `compileMask` filters both.
- The file holds the header, each course's token count, each term's end offset, the terms, then the
  postings: varints of the course gap, and the title and description counts unless they are 0 and 1.
- The search log's `keywords` field is `index` or `d1`.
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
