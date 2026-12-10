export const CONNECT_ACCOUNT_SESSION_COOKIE = "__Host-omnyo.session_token";

export function isConnectReadSessionCookie(name: string): boolean {
  return (
    name === CONNECT_ACCOUNT_SESSION_COOKIE ||
    name === "__Host-omnyo-gate" ||
    name === "__Secure-omnyo-connect.desktop_session" ||
    name === "omnyo-connect.desktop_session"
  );
}
