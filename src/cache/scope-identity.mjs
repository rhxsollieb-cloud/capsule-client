import { withClientDatabase } from "../storage/database.mjs";

// Only a descriptor read from the service establishes a rename. A caller's
// pinned ID alone must not merge unrelated hosts. This is not an access grant.
export function rememberScope({ home, serverUrl }, name, incarnation) {
  return withClientDatabase(home, db => {
    db.exec(`CREATE TABLE IF NOT EXISTS content_hosts(
      server TEXT, incarnation TEXT, host TEXT, PRIMARY KEY(server,incarnation,host))`);
    db.prepare("INSERT OR IGNORE INTO content_hosts VALUES(?,?,?)").run(serverUrl, incarnation, name);
  });
}

export function knownScope({ home, serverUrl }, { name, incarnation }) {
  return withClientDatabase(home, db => {
    const has = table => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
    return Boolean(has("content_hosts") &&
      db.prepare("SELECT 1 FROM content_hosts WHERE server=? AND incarnation=? AND host=?").get(serverUrl, incarnation, name));
  });
}

// Old clients hashed the host path. Reconstruct that key with the *current*
// server, library ID, resource name and path. A label by itself proves nothing.
export function historicHosts(db, server, incarnation) {
  const has = table => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
  const names = new Set();
  if (has("content_hosts"))
    for (const row of db.prepare("SELECT host FROM content_hosts WHERE server=? AND incarnation=?").iterate(server, incarnation)) names.add(row.host);
  if (has("work_hosts"))
    for (const row of db.prepare("SELECT DISTINCT host FROM work_hosts WHERE incarnation=?").iterate(incarnation)) names.add(row.host);
  if (has("skill_registrations"))
    for (const row of db.prepare("SELECT name FROM skill_registrations WHERE server_url=?").iterate(server)) names.add(row.name);
  return names;
}
