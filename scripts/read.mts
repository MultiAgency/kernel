import { Effect, Result } from "effect";
import { Jobs } from "../src/jobs.ts";

const [link, url, ...extra] = process.argv.slice(2);
const help = link === "--help" || link === "-h";
if (!link || extra.length || help) {
  const usage = "Usage: npm run read -- <job link> [service URL]";
  if (help) console.log(usage);
  else console.error(usage);
  process.exit(help ? 0 : 1);
}
// Only the layer depends on where the answer comes from; without `fromSources`, an app loads none of the readers' code.
const jobs = url ? (await import("../src/remote.ts")).remote(url) : (await import("../sources/index.ts")).fromSources;

const program = Effect.flatMap(Jobs, ({ read }) => read(link));
const answer = await Effect.runPromise(Effect.result(Effect.provide(program, jobs)));
if (Result.isSuccess(answer)) console.log(JSON.stringify(answer.success, null, 2));
else {
  const error = answer.failure;
  const message = error._tag === "ContractMismatch" ? "the service answers on another route, or with another major version of the job" : error.message;
  console.error(`${error._tag}: ${message}`);
  process.exitCode = 1;
}
