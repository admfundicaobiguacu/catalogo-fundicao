import { WorkerEntrypoint } from "cloudflare:workers";
import { lookupAttribution } from "./lookup.mjs";

// Expose this entrypoint exclusively as a private service binding.
export class CrmLookup extends WorkerEntrypoint {
  lookup(reference) {
    return lookupAttribution(this.env, reference);
  }
}

// A route configured by mistake cannot invoke RPC through HTTP.
export default { fetch: () => new Response(null, { status: 404 }) };
