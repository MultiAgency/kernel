import { fromSources } from "../sources/index.ts";
import { service } from "./service.ts";

interface Env {
  readonly CALLERS: { readonly limit: (options: { readonly key: string }) => Promise<{ readonly success: boolean }> };
}

const answer = service(fromSources);

/** `Jobs` as a Cloudflare Worker, with a limit on each caller's address set in `wrangler.jsonc`. */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { success } = await env.CALLERS.limit({ key: request.headers.get("cf-connecting-ip") ?? "" });
    return success ? answer(request) : new Response("Too many requests; try again in a minute.", { status: 429 });
  },
};
