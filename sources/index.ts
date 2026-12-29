import { Effect, Layer, Schema } from "effect";
import { Answer, isWhole, Jobs, LinkNotRecognised, SourceUnavailable, NotFound } from "../src/jobs.ts";
import { type Check, type JobCheck, type Once, unavailable } from "../src/verify.ts";
import type { Job } from "../types/job.ts";
import { read as readEscrow } from "./erc-8183.ts";
import { read as readIssue } from "./github.ts";
import { type Finding, read as readRepository, reconcile, verify } from "./smart-contractor.ts";

/** A source's reader: its jobs at `link`, or `undefined` when the link isn't one of its own. */
export type Reader = (link: string, signal?: AbortSignal) => Promise<ReadonlyArray<Job> | undefined>;

const decode = Schema.decodeUnknownSync(Answer, { onExcessProperty: "error" });

/** `Jobs`, read by this process with `readers`, asked in turn until one knows the link; `expected` says which links they know. */
export const fromReaders = (readers: ReadonlyArray<Reader>, expected: string) =>
  Layer.succeed(Jobs, {
    read: (link) =>
      Effect.gen(function* () {
        for (const read of readers) {
          const jobs = yield* Effect.tryPromise({
            try: (signal) => read(link.replace(/\/$/, ""), signal),
            catch: (cause) => cause instanceof NotFound ? cause : new SourceUnavailable({ message: cause instanceof Error ? cause.message : String(cause) }),
          }).pipe(
            // Readers check what sources send, so a job that isn't one is a bug here: a defect, not the source's fault.
            Effect.map((jobs) => jobs && decode(jobs)),
          );
          if (jobs) return jobs;
        }
        return yield* new LinkNotRecognised({ message: expected });
      }),
  });

/** `Jobs`, read from the sources by this process. */
export const fromSources = fromReaders(
  [readIssue, readRepository, readEscrow],
  "expected a GitHub issue, a GitHub repository, or eip155:<chain ID>:<ERC-8183 contract>, with /<job ID> for one job",
);

/** Check a whole read together. A batch owns its request cache and its evidence. */
export const verifyBatch = async (jobs: ReadonlyArray<Job>, signal?: AbortSignal): Promise<ReadonlyArray<JobCheck>> => {
  const asked = new Map<string, Promise<unknown>>();
  const once: Once = (key, ask) => {
    const answer = asked.get(key) ?? ask();
    asked.set(key, answer);
    return answer as ReturnType<typeof ask>;
  };
  const checks: Array<JobCheck & Finding> = [];
  for (const job of jobs) {
    const checked = await Promise.all((job.payments ?? []).map(async (payment): Promise<JobCheck & Finding> => {
      const claim = { source: job.source, id: job.id, payment };
      if (!isWhole(payment.amount.amountMinor)) return { ...claim, result: "unsupported", reason: "the amount isn't a whole number" };
      try {
        const found = await verify(job, payment, once, signal);
        return { ...claim, ...(found ?? { result: "unsupported", reason: "only smart-contractor's payments on Base Sepolia can be checked" }) };
      } catch (cause) {
        return { ...claim, ...unavailable(cause) };
      }
    }));
    for (const check of checked) checks.push(check);
  }
  return reconcile(checks);
};

/** Single-job callers use the same rules and keep the original Check shape. */
export const verifyPayments = async (job: Job, signal?: AbortSignal): Promise<ReadonlyArray<Check>> =>
  (await verifyBatch([job], signal)).map(({ payment, result, reason }) => ({ payment, result, reason }));
