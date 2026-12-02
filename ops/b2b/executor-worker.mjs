import { WorkerEntrypoint } from "cloudflare:workers";
import { createExecutor } from "./executor.mjs";

// Restrict this entrypoint to the approved operational service binding.
export class CrmExecutor extends WorkerEntrypoint {
  diagnose() { return createExecutor(this.env).diagnose(); }
  run() { return createExecutor(this.env).run(); }
  resolve(orderId, operation, confirmed) {
    return createExecutor(this.env).resolve(orderId, operation, confirmed);
  }
}
export default { fetch: () => new Response(null, { status: 404 }) };
