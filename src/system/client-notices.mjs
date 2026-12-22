import { installedClient } from "./client-update.mjs";

function revision(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/u.test(value))
    throw Object.assign(new Error("客户端版本标识无效"), { status: 400 });
  return value;
}

// Reuse only the installation identity for the lifetime of this workbench.
// The server sees its own last published cursor, never private working tree data.
export function clientNotices({ installed = installedClient, automatic = process.env.CAPSULE_AUTO_UPDATE !== "0" } = {}) {
  let installation, comparison;
  return async (api, { after, signal, manual = false } = {}) => {
    if (!manual && !automatic) return { state: "disabled" };
    const path = "/api/client-updates" + (after === undefined ? "" : "?after=" + revision(after));
    const feed = await api.json(path, "GET", undefined, {}, { signal });
    const latest = revision(feed.latest);
    installation ??= installed().catch(error => { installation = undefined; throw error; });
    const { current, channel, includes } = await installation;
    if (comparison?.latest !== latest) {
      const state = !current ? "unknown" : current === latest ? "current"
        : await includes?.(latest) ? "ahead" : "available";
      comparison = { current, channel, latest, automatic, state };
    }
    return { ...comparison };
  };
}
