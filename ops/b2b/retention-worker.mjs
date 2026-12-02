import { purgeAttributions } from "./retention.mjs";

export default {
  fetch: () => new Response(null, { status: 404 }),
  async scheduled(controller, env) {
    const result = await purgeAttributions(env, controller.scheduledTime);
    console.log("b2b_retention", result);
    if (result.state === "review") throw new Error("retention_review");
  }
};
