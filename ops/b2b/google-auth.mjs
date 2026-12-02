const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPES = {
  reader: "https://www.googleapis.com/auth/spreadsheets.readonly",
  writer: "https://www.googleapis.com/auth/spreadsheets"
};
const text = new TextEncoder();
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-")
  .replaceAll("/", "_").replace(/=+$/, "");
const encode = value => base64url(text.encode(JSON.stringify(value)));

export function createGoogleTokenProvider({ role, broker, email, privateKey, request = fetch, clock = Date.now }) {
  if (!Object.hasOwn(SCOPES, role) || (broker && (email || privateKey))) throw new Error("google_identity_configuration");
  const scope = SCOPES[role];
  let cached;
  let renewing;
  let signingKey;

  async function refresh() {
    try {
      const now = Math.floor(clock() / 1000);
      let token;
      if (broker) {
        // The broker must authorize this caller and pin the identity and scope per role.
        token = await broker.getAccessToken(role);
      } else {
        if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(email)
            || typeof privateKey !== "string" || !privateKey.startsWith("-----BEGIN PRIVATE KEY-----")) {
          throw new Error();
        }
        signingKey ??= await crypto.subtle.importKey("pkcs8", Uint8Array.from(
          atob(privateKey.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "")),
          char => char.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
        const claim = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
          iss: email, scope, aud: TOKEN_URL, iat: now, exp: now + 300
        });
        const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, text.encode(claim));
        const response = await request(TOKEN_URL, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: claim + "." + base64url(new Uint8Array(signature))
          })
        });
        if (!response.ok) throw new Error();
        token = await response.json();
      }
      if (typeof token?.access_token !== "string" || !token.access_token || /\s/.test(token.access_token)
          || token.token_type?.toLowerCase() !== "bearer" || !Number.isFinite(token.expires_in)
          || token.expires_in < 120 || token.expires_in > 3600) throw new Error();
      cached = { value: token.access_token, refreshAt: now + token.expires_in - 90 };
      return cached.value;
    } catch {
      throw new Error("google_auth_unavailable");
    }
  }

  async function getToken() {
    if (cached && clock() / 1000 < cached.refreshAt) return cached.value;
    renewing ??= refresh().finally(() => { renewing = undefined; });
    return renewing;
  }

  // Invalidate only the rejected token. A failed PUT is never replayed here.
  getToken.request = async (url, options) => {
    const response = await request(url, options);
    if (response.status === 401 && options.headers.Authorization === `Bearer ${cached?.value}`) cached = undefined;
    return response;
  };
  return getToken;
}
