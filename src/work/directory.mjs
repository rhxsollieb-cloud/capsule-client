import { mountPage } from "../operations/mounts.mjs";
import { checkLogin, lifetime, network, workScope } from "./access.mjs";
import { denied, key, transaction } from "./store.mjs";

// Directory snapshots are navigation hints, never permission to open a Cap.
// Only internal libraries have uniform inherited permissions for the page.
export async function directory(api, user, { path = "/", limit = 30, offset = 0 }) {
  if (!api.scope) throw denied();
  // openSkill and direct Node callers may have bound their scoped API
  // before the working-copy store existed. Pin its host before caching pages.
  await workScope(api.outer, api.scope.name, api.scope.incarnation);
  const pageKey = key(api.scope.name, api.scope.incarnation, path, limit, offset);
  const { home, auth } = user;
  const access = fn => transaction(home, db => {
    checkLogin(api);
    if (!db.prepare("SELECT 1 FROM work_hosts WHERE auth=? AND host=? AND incarnation=? AND checked>?")
      .get(auth, api.scope.name, api.scope.incarnation, Date.now() - lifetime)) throw denied();
    return fn(db);
  });
  try {
    const { page } = await mountPage(api, { path, limit, offset });
    await access(db => db.prepare("INSERT OR REPLACE INTO work_directories VALUES(?,?,?,?,?)")
      .run(auth, api.scope.name, pageKey, Math.min(user.expires, Date.now() + lifetime), JSON.stringify(page)));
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
