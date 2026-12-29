import { Data, Result } from "effect";
import type { Job } from "../types/job.ts";

export type Status = Job["status"];

export type JobEvent =
  | { readonly type: "award"; readonly provider: string; readonly fee: NonNullable<Job["fee"]>; readonly deadline: string }
  | { readonly type: "submit"; readonly deliverable: string }
  | { readonly type: "requestChanges"; readonly deadline: string }
  | { readonly type: "accept" | "reject" | "cancel" | "expire" };

type Role = "client" | "provider" | "evaluator" | "anyone";

/**
 * Every move, and who may make it from which status. Sources differ: some
 * refuse moves allowed here, and some allow moves refused here. Disputes have
 * states in `job@1` but no moves yet.
 */
export const moves: {
  readonly [E in JobEvent["type"]]: { readonly to: Status; readonly from: { readonly [S in Status]?: Role } };
} = {
  award: { to: "hired", from: { open: "client" } },
  submit: { to: "submitted", from: { hired: "provider" } },
  requestChanges: { to: "hired", from: { submitted: "evaluator" } },
  accept: { to: "accepted", from: { submitted: "evaluator" } },
  reject: { to: "rejected", from: { hired: "evaluator", submitted: "evaluator" } },
  // Once someone is hired, only the evaluator can end the job early.
  cancel: { to: "cancelled", from: { open: "client" } },
  expire: { to: "expired", from: { hired: "anyone", submitted: "anyone" } },
};

export class Refused extends Data.TaggedError("Refused")<{
  readonly event: JobEvent["type"];
  readonly reason:
    | "wrong-status"
    | "not-allowed"
    | "already-has-provider"
    | "judges-own-work"
    | "bad-provider"
    | "bad-fee"
    | "bad-deliverable"
    | "bad-deadline"
    | "past-deadline"
    | "not-past-deadline";
}> {}

/** EVM addresses and GitHub logins are the same account in any letter case; other accounts are not. */
const CASELESS = /^(?:eip155:|https:\/\/github\.com\/)/i;
const same = (a: string | undefined, b: string): boolean =>
  a === b || (CASELESS.test(b) && a?.toLowerCase() === b.toLowerCase());

const holds = (job: Job, by: string, role: Role): boolean =>
  role === "anyone" || (by.trim() !== "" && same(role === "evaluator" ? (job.evaluator ?? job.client) : job[role], by));

const TIME = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3}0*)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * A full ISO 8601 time with its zone, since a bare date means a different moment to each
 * side, on a day that exists, since `2027-02-30` means March 2 to some readers and nothing
 * to others, and no finer than a millisecond, which is all a clock here can tell apart.
 * `NaN` for anything else.
 */
const timeOf = (deadline: string): number => {
  const date = TIME.exec(deadline)?.[1];
  return date && new Date(date).getUTCDate() === Number(date.slice(-2)) ? Date.parse(deadline) : Number.NaN;
};

/**
 * Makes one move, or says why not. The caller vouches that `by` is really the
 * account asking, and that the provider agreed to an award's fee and deadline.
 */
export const step = (job: Job, event: JobEvent, by: string, now: Date): Result.Result<Job, Refused> => {
  const refuse = (reason: Refused["reason"]) => Result.fail(new Refused({ event: event.type, reason }));
  const { from, to } = moves[event.type];
  const role = from[job.status];
  if (!role) return refuse("wrong-status");
  if (!holds(job, by, role)) return refuse("not-allowed");
  // A job can arrive from a source with its provider as its evaluator; then nobody judges it.
  if (role === "evaluator" && same(job.provider, by)) return refuse("judges-own-work");
  const clock = now.getTime();
  const due = job.deadline === undefined ? undefined : timeOf(job.deadline);
  if ((event.type === "submit" || event.type === "requestChanges" || event.type === "expire") && (Number.isNaN(due) || Number.isNaN(clock)))
    return refuse("bad-deadline");
  const isPast = due !== undefined && clock >= due;

  switch (event.type) {
    case "award": {
      if (!/^\S+$/.test(event.provider)) return refuse("bad-provider");
      if (job.provider !== undefined && !same(job.provider, event.provider)) return refuse("already-has-provider");
      if (holds(job, event.provider, "evaluator")) return refuse("judges-own-work");
      if (!/^[1-9]\d*$/.test(event.fee.amountMinor) || !/^\S+$/.test(event.fee.asset)) return refuse("bad-fee");
      if (!(timeOf(event.deadline) > clock)) return refuse("bad-deadline");
      const provider = /^eip155:/i.test(event.provider) ? event.provider.toLowerCase() : event.provider;
      return Result.succeed({ ...job, status: to, provider, fee: { amountMinor: event.fee.amountMinor, asset: event.fee.asset }, deadline: event.deadline });
    }
    case "submit":
      if (isPast) return refuse("past-deadline");
      if (!event.deliverable.trim()) return refuse("bad-deliverable");
      return Result.succeed({ ...job, status: to, deliverable: event.deliverable });
    case "requestChanges": {
      // Always a date to resubmit by. A client who judges may keep or extend it; a separate
      // evaluator must keep it, or it could stop the client's job from ever expiring. With none to keep,
      // the job never could expire, so any date will do.
      const next = timeOf(event.deadline);
      const kept = due === undefined || (holds(job, job.client, "evaluator") ? next >= due : next === due);
      if (!(next > clock) || !kept) return refuse("bad-deadline");
      return Result.succeed({ ...job, status: to, deadline: event.deadline });
    }
    case "expire":
      if (!isPast) return refuse("not-past-deadline");
      return Result.succeed({ ...job, status: to });
    default:
      return Result.succeed({ ...job, status: to });
  }
};
