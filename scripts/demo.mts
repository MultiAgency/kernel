// One program, run twice: reading the sources itself, then asking the Worker that would.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { Effect } from "effect";
import { fromSources } from "../sources/index.ts";
import { Jobs } from "../src/jobs.ts";
import { remote } from "../src/remote.ts";

const LINKS = ["https://github.com/agency-builder/toolkit", "eip155:84532:0x27dcd0de1BF47f84288b9010703435eB72A3Cfe4/5", "https://example.com"];

const program = Effect.gen(function* () {
  const { read } = yield* Jobs;
  return yield* Effect.forEach(LINKS, (link) =>
    read(link).pipe(
      Effect.catchTag("LinkNotRecognised", ({ message }) => Effect.succeed(`not a job link: ${message}`)),
      Effect.catchTag("SourceUnavailable", ({ message }) => Effect.succeed(`the source is unavailable: ${message}`)),
    ),
  );
});

const PORT = "4184";
const url = `http://127.0.0.1:${PORT}`;
const service = spawn("node_modules/.bin/wrangler", ["dev", "--port", PORT], { env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "inherit"] });
try {
  await new Promise<void>((ready, failed) => {
    const timer = setTimeout(() => failed(new Error("the service didn't start within 30 seconds")), 30_000);
    timer.unref();
    createInterface({ input: service.stdout }).on("line", (line) => {
      if (!line.includes("Ready on")) return;
      clearTimeout(timer);
      ready();
    });
    service.once("error", failed);
    service.once("exit", () => failed(new Error("the service didn't start")));
  });
  const local = await Effect.runPromise(Effect.provide(program, fromSources));
  const answers = await Effect.runPromise(Effect.provide(program, remote(url)));
  console.log(`From the service at ${url}:`);
  answers.forEach((answer, index) => {
    console.log(`\n${LINKS[index]}`);
    if (typeof answer === "string") console.log(`  ${answer}`);
    else for (const job of answer) console.log(`  ${job.status.padEnd(9)}  ${job.description ?? ""}`);
  });
  const same = isDeepStrictEqual(local, answers);
  console.log(`\nSame answers as reading the sources here: ${same}`);
  if (!same || answers.slice(0, 2).some((answer) => typeof answer === "string" || !answer.length)) {
    console.error("Could not verify matching live jobs from both sources.");
    process.exitCode = 1;
  }
} finally {
  service.kill();
}
