import { Context, type Effect, Schema } from "effect";
import { Job } from "../types/job.ts";

/** Whether an `amountMinor` is a whole number, written in digits alone. `BigInt` reads more than that: hex, spaces, and nothing at all as zero. */
export const isWhole = (amountMinor: unknown): boolean => typeof amountMinor === "string" && /^\d+$/.test(amountMinor);

/**
 * What `Jobs` answers: records whose amounts are whole numbers, so an app can count on `BigInt(amountMinor)`.
 * It's checked here because a published type can carry a rule only as a description.
 */
export const Answer = Schema.Array(Job).check(
  Schema.makeFilter((jobs) =>
    jobs.every(({ fee, payments = [] }) => (!fee || isWhole(fee.amountMinor)) && payments.every(({ amount }) => isWhole(amount.amountMinor))) ||
    "an amountMinor isn't a whole number",
  ),
);

/** The link isn't one any source here reads. */
export class LinkNotRecognised extends Schema.TaggedError<LinkNotRecognised>()("LinkNotRecognised", { message: Schema.String }, { httpApiStatus: 400 }) {}

/** The source a link names shows the public nothing there: it's missing, private or not set up. Asking again won't help. */
export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", { message: Schema.String }, { httpApiStatus: 404 }) {}

/** The source a link names didn't answer, or answered with something its reader doesn't expect. */
export class SourceUnavailable extends Schema.TaggedError<SourceUnavailable>()("SourceUnavailable", { message: Schema.String }, { httpApiStatus: 502 }) {}

/** The service itself couldn't be reached or failed: never an answer about the job. */
export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()("ServiceUnavailable", { message: Schema.String }) {}

/**
 * Reads the jobs at a link, whichever source it names. Code that uses it can't tell which
 * layer is behind it: `fromSources` reads the sources itself, `remote` asks a service that does.
 */
export class Jobs extends Context.Service<
  Jobs,
  {
    readonly read: (link: string) => Effect.Effect<ReadonlyArray<Job>, LinkNotRecognised | NotFound | SourceUnavailable | ServiceUnavailable>;
  }
>()("multiagency.dev/kernel/Jobs") {}
