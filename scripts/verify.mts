import { Effect, Result } from "effect";
import { fromSources, verifyBatch } from "../sources/index.ts";
import { Jobs } from "../src/jobs.ts";

const [link, ...extra] = process.argv.slice(2);
const help = link === "--help" || link === "-h";
if (!link || extra.length || help) {
  const usage = "Usage: npm run verify -- <job link>";
  if (help) console.log(usage);
  else console.error(usage);
  process.exit(help ? 0 : 1);
}
const answer = await Effect.runPromise(Effect.result(Effect.provide(Effect.flatMap(Jobs, ({ read }) => read(link)), fromSources)));
if (Result.isFailure(answer)) {
  console.error(`${answer.failure._tag}: ${answer.failure.message}`);
  process.exit(1);
}
const checked = await verifyBatch(answer.success);
console.log(JSON.stringify(checked, null, 2));
// Only evidence against a payment is a failure; a check that couldn't be made isn't.
if (checked.some(({ result }) => result === "mismatched")) process.exitCode = 1;
