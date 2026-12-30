import { mountPage } from "../operations/mounts.mjs";
import { checkLogin, network } from "./access.mjs";
import { denied, key, transaction } from "./store.mjs";

// Directory snapshots are navigation hints, never permission to open a Cap.
// Only internal libraries have uniform inherited permissions for the page.
export async function directory(api, user, { path = "/", limit = 30, offset = 0 }) {
  if (!api.scope) throw denied();
  const pageKey = key(api.scope.name, api.scope.incarnation, path, limit, offset);
  const { home, auth } = user;
  const access = fn => transaction(home, db => {
    checkLogin(api);
    db.exec(`CREATE TABLE IF NOT EXISTS work_directories(
      auth TEXT, host TEXT, page TEXT, expires INTEGER, body TEXT, PRIMARY KEY(auth,page))`);
    return fn(db);
  });
  try {
    const { page } = await mountPage(api, { path, limit, offset });
    await access(db => db.prepare("INSERT OR REPLACE INTO work_directories VALUES(?,?,?,?,?)")
      .run(auth, api.scope.name, pageKey, Math.min(user.expires, Date.now() + 43200000), JSON.stringify(page)));
    return page;
  } catch (error) {
    if ([401,403,404,409].includes(error.status)) await access(db =>
      db.prepare("DELETE FROM work_directories WHERE auth=? AND host=?").run(auth, api.scope.name));
    if (!network(error)) throw error;
    const saved = await access(db => db.prepare("SELECT body FROM work_directories WHERE auth=? AND page=? AND expires>?")
      .get(auth, pageKey, Date.now()));
    if (!saved) throw error;
    return { ...JSON.parse(saved.body), offline: true };
  }
}
