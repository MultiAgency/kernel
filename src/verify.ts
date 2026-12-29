import type { Job } from "../types/job.ts";

/** One payment a job reports. */
export type Payment = NonNullable<Job["payments"]>[number];

/**
 * What the chain says about one payment a source reported. `verified` means it was made for this job;
 * `transferred` only that the money moved, with nothing saying what for; `mismatched` that the
 * transaction shows otherwise. The rest aren't evidence: `unavailable` means the check couldn't
 * finish, and `unsupported` that there's none to make.
 */
export interface Check {
  readonly payment: Payment;
  readonly result: "verified" | "transferred" | "mismatched" | "unavailable" | "unsupported";
  readonly reason: string;
}

export type JobCheck = Pick<Job, "source" | "id"> & Check;

export const unavailable = (cause: unknown): Omit<Check, "payment"> => ({
  result: "unavailable",
  reason: cause instanceof Error ? cause.message.split("\n")[0]! : String(cause),
});

/** Ask once per budget and transaction within one batch. */
export type Once = <A>(key: string, ask: () => Promise<A>) => Promise<A>;
