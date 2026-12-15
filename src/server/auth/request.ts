import { CLIENT_IP_HEADER } from "./instance";

/**
 * The headers the service passes to Better Auth, built from scratch: the
 * session cookie, the browser and the client address the journal uses. No
 * other incoming header reaches the library, so a client cannot choose the
 * address Better Auth stores with the session.
 */
export function authHeaders(incoming: Headers, ip: string | null | undefined): Headers {
  const headers = new Headers();
  const cookie = incoming.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  const userAgent = incoming.get("user-agent");
  if (userAgent) headers.set("user-agent", userAgent);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  return headers;
}
