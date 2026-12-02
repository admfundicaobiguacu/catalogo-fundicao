// Wrangler local-only fixture. Never deploy this caller.
const REFERENCE = "B2B-" + "A".repeat(32);

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/http") {
      return env.PRIVATE_HTTP.fetch("https://private.test/");
    }
    return Response.json(await env.PRIVATE_LOOKUP.lookup(REFERENCE));
  }
};
