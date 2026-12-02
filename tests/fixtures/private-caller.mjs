// Wrangler local-only fixture. Never deploy this caller.
const REFERENCE = "B2B-" + "A".repeat(32);

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/executor") return Response.json(await env.EXECUTOR.run());
    if (path === "/executor-http") return env.EXECUTOR_HTTP.fetch("https://private.test/");
    if (path === "/http") {
      return env.PRIVATE_HTTP.fetch("https://private.test/");
    }
    return Response.json(await env.PRIVATE_LOOKUP.lookup(REFERENCE));
  }
};
