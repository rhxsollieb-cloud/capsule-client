import { assertCredentialTransport } from "../connection/transport.mjs";

export function requestTarget(serverUrl, path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\\\x00-\x1f\x7f#]/u.test(path))
    throw Object.assign(new Error("API 请求需要服务端根目录下的路径"), { status: 400, code: "INVALID_API_PATH" });
  return new URL(path, serverUrl);
}

export function authorizeRequest(url, method, headers, { token, leaseProof }) {
  if (leaseProof && protectedLeaseRequest(url.pathname, method)) headers.set("X-Capsule-Lease", leaseProof);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const accountWrite = url.pathname.startsWith("/api/access/") && method !== "GET" && method !== "HEAD";
  if (accountWrite || headers.has("Authorization") || headers.has("X-Capsule-Lease")) assertCredentialTransport(url);
}

// Proofs only accompany protected writes; reads and SQL queries never inherit one.
function protectedLeaseRequest(pathname, method) {
  if (/^\/api\/capsules\/[^/]+$/.test(pathname)) return ["PATCH", "DELETE"].includes(method);
  if (/^\/api\/capsules\/[^/]+\/content$/.test(pathname)) return ["PUT", "DELETE"].includes(method);
  if (/^\/api\/capsules\/[^/]+\/(write|skill|revert)$/.test(pathname)) return method === "POST";
  if (/^\/api\/capsules\/[^/]+\/details$/.test(pathname)) return method === "PUT";
  return method === "POST" && (pathname === "/api/office/sessions" || /^\/api\/office\/sessions\/[^/]+\/save$/.test(pathname));
}
