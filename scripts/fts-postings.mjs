// @ts-check

function sqliteWithoutExperimentalWarning() {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** @param {{ title: string, description?: string | null }[]} modules */
export function ftsPostings(modules) {
  const { DatabaseSync } = sqliteWithoutExperimentalWarning();
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE VIRTUAL TABLE docs USING fts5(title, description, tokenize = 'porter unicode61');
           CREATE VIRTUAL TABLE instances USING fts5vocab(docs, 'instance');
           BEGIN;`);
  const insert = db.prepare('INSERT INTO docs(rowid, title, description) VALUES (?, ?, ?)');
  modules.forEach((m, i) => insert.run(i, m.title, m.description ?? null));
  db.exec('COMMIT');
  /** @type {number[]} */
  const lengths = modules.map(() => 0);
  /** @type {Map<string, import('../src/keyword-index.js').Posting[]>} */
  const postingsOf = new Map();
  const counts = db.prepare(`SELECT term, doc, sum(col = 'title') AS title, sum(col = 'description') AS description
                               FROM instances GROUP BY term, doc ORDER BY term, doc`);
  for (const r of counts.iterate()) {
    const posting = { doc: Number(r.doc), title: Number(r.title), description: Number(r.description) };
    lengths[posting.doc] += posting.title + posting.description;
    const list = postingsOf.get(String(r.term));
    if (list) list.push(posting); else postingsOf.set(String(r.term), [posting]);
  }
  db.close();
  return { lengths, postingsOf };
}
