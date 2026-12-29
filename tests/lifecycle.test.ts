import assert from "node:assert/strict";
import { test } from "node:test";
import { Result, Schema } from "effect";
import { type JobEvent, moves, type Status, step } from "../src/lifecycle.ts";
import { Job } from "../types/job.ts";

const NOW = new Date("2027-01-04T00:00:00Z");
const DUE = "2027-01-11T00:00:00Z";
const LATE = new Date("2027-01-12T00:00:00Z");
const fee = { amountMinor: "50000000", asset: "USD" };
const open: Job = { id: "1", source: "https://source.example", client: "client.near", evaluator: "judge.near", status: "open" };
const at = (status: Status): Job => ({ ...open, provider: "worker.near", fee, deadline: DUE, status });
const EVENTS: { [E in JobEvent["type"]]: JobEvent } = {
  award: { type: "award", provider: "worker.near", fee, deadline: DUE },
  submit: { type: "submit", deliverable: "https://example.com/pull/1" },
  requestChanges: { type: "requestChanges", deadline: DUE },
  accept: { type: "accept" }, reject: { type: "reject" }, cancel: { type: "cancel" }, expire: { type: "expire" },
};
const ACCOUNTS = { client: "client.near", provider: "worker.near", evaluator: "judge.near", anyone: "stranger.near" };
const reason = (r: Result.Result<Job, { reason: string }>) => (Result.isFailure(r) ? r.failure.reason : "ok");

test("an award keeps only the fee's own fields", () => {
  const quoted = { ...fee, note: "from a form" };
  const hired = step(open, { type: "award", provider: "worker.near", fee: quoted, deadline: DUE }, "client.near", NOW);
  assert.ok(Result.isSuccess(hired));
  assert.deepEqual(hired.success.fee, fee);
});

test("every move, from every status, by every party", () => {
  // Written out independently of `moves`: event, from, who, to.
  const allowed = new Set([
    "award open client hired", "submit hired provider submitted", "requestChanges submitted evaluator hired",
    "accept submitted evaluator accepted",
    "reject hired evaluator rejected", "reject submitted evaluator rejected",
    "cancel open client cancelled",
    ...["hired", "submitted"].flatMap((s) => Object.keys(ACCOUNTS).map((who) => `expire ${s} ${who} expired`)),
  ]);
  const seen = new Set<string>();
  for (const event of Object.values(EVENTS))
    for (const status of Job.fields.status.literals)
      for (const [who, account] of Object.entries(ACCOUNTS)) {
        const result = step(at(status), event, account, event.type === "expire" ? LATE : NOW);
        if (Result.isFailure(result)) continue;
        seen.add(`${event.type} ${status} ${who} ${result.success.status}`);
        Schema.decodeUnknownSync(Job, { onExcessProperty: "error" })(result.success);
      }
  assert.deepEqual([...seen].sort(), [...allowed].sort());
  assert.equal(Object.keys(moves).length, Object.keys(EVENTS).length);
});

test("an award needs a real fee, a future deadline and the invited provider", () => {
  const award = { type: "award", provider: "worker.near", fee, deadline: DUE } as const;
  const by = "client.near";
  assert.equal(reason(step(open, { ...award, fee: { ...fee, amountMinor: "0" } }, by, NOW)), "bad-fee");
  assert.equal(reason(step(open, { ...award, fee: { ...fee, amountMinor: "1.5" } }, by, NOW)), "bad-fee");
  assert.equal(reason(step(open, { ...award, deadline: "soon" }, by, NOW)), "bad-deadline");
  for (const deadline of ["2028", "2027-02-01", "2027-02-01T00:00:00", "2027-02-30T00:00:00Z", "2027-02-01T24:00:00Z", "2027-02-01T00:00:00+24:00"])
    assert.equal(reason(step(open, { ...award, deadline }, by, NOW)), "bad-deadline", deadline);
  assert.equal(reason(step(open, { ...award, deadline: "2027-02-01T00:00:00.5+05:30" }, by, NOW)), "ok");
  assert.equal(reason(step(open, { ...award, deadline: NOW.toISOString() }, by, NOW)), "bad-deadline");
  assert.equal(reason(step(open, award, by, LATE)), "bad-deadline");
  assert.equal(reason(step({ ...open, provider: "other.near" }, award, by, NOW)), "already-has-provider");
  assert.equal(reason(step(open, { ...award, provider: "judge.near" }, by, NOW)), "judges-own-work");
  const { evaluator: _, ...clientJudges } = open;
  assert.equal(reason(step(clientJudges, { ...award, provider: "client.near" }, by, NOW)), "judges-own-work");
  assert.equal(reason(step({ ...open, provider: "eip155:1:0xab" }, { ...award, provider: "eip155:1:0xAB" }, by, NOW)), "ok");
});

test("a deadline on the job that nobody can read stops every move that needs it", () => {
  for (const deadline of ["soon", "2027-01-11T00:00:00", "2027-02-30T00:00:00Z", "+010000-01-01T00:00:00.000Z"]) {
    assert.equal(reason(step({ ...at("hired"), deadline }, EVENTS.submit, "worker.near", NOW)), "bad-deadline", deadline);
    assert.equal(reason(step({ ...at("hired"), deadline }, EVENTS.expire, "stranger.near", LATE)), "bad-deadline", deadline);
    assert.equal(reason(step({ ...at("submitted"), deadline }, EVENTS.requestChanges, "judge.near", NOW)), "bad-deadline", deadline);
    assert.equal(reason(step({ ...at("submitted"), deadline }, EVENTS.accept, "judge.near", NOW)), "ok", deadline);
  }
  assert.equal(reason(step({ ...at("hired"), deadline: "2027-01-11T00:00:00.000Z" }, EVENTS.expire, "stranger.near", LATE)), "ok");
});

test("a job can expire from the exact moment of its deadline, and not without one", () => {
  const due = new Date(DUE);
  assert.equal(reason(step(at("hired"), EVENTS.submit, "worker.near", new Date(due.getTime() - 1))), "ok");
  assert.equal(reason(step(at("hired"), EVENTS.submit, "worker.near", due)), "past-deadline");
  assert.equal(reason(step(at("hired"), EVENTS.expire, "stranger.near", new Date(due.getTime() - 1))), "not-past-deadline");
  assert.equal(reason(step(at("hired"), EVENTS.expire, "stranger.near", due)), "ok");
  const { deadline: _, ...undated } = at("hired");
  assert.equal(reason(step(undated, EVENTS.expire, "stranger.near", LATE)), "not-past-deadline");
  assert.equal(reason(step(undated, EVENTS.submit, "worker.near", LATE)), "ok");
});

test("a change request always leaves a date to resubmit by, and only the client may move it later", () => {
  const back = (job: Job, deadline: string, by: string, now: Date) => step(job, { type: "requestChanges", deadline }, by, now);
  const { evaluator: _, ...clientJudges } = at("submitted");
  assert.equal(reason(back(at("submitted"), DUE, "judge.near", LATE)), "bad-deadline");
  assert.equal(reason(back(at("submitted"), "2027-01-05T00:00:00Z", "judge.near", NOW)), "bad-deadline");
  assert.equal(reason(back(at("submitted"), DUE, "judge.near", NOW)), "ok");
  assert.equal(reason(back(at("submitted"), "9999-12-31T23:59:59Z", "judge.near", NOW)), "bad-deadline");
  assert.equal(reason(back(at("submitted"), "2027-01-20T00:00:00Z", "judge.near", LATE)), "bad-deadline");
  assert.equal(reason(back(clientJudges, DUE, "client.near", NOW)), "ok");
  assert.equal(reason(back(clientJudges, "2027-01-05T00:00:00Z", "client.near", NOW)), "bad-deadline");
  const job = Result.getOrThrow(back(clientJudges, "2027-01-20T00:00:00Z", "client.near", LATE));
  assert.equal(job.deadline, "2027-01-20T00:00:00Z");
  assert.equal(reason(step(job, EVENTS.expire, "client.near", LATE)), "not-past-deadline");
  assert.equal(reason(step(job, EVENTS.submit, "worker.near", LATE)), "ok");
  const { deadline: __, ...undated } = at("submitted");
  assert.equal(reason(back(undated, "2027-01-20T00:00:00Z", "judge.near", NOW)), "ok");
});

test("nobody judges their own work, even on a job a source brought in that way", () => {
  const job = { ...at("submitted"), evaluator: "worker.near" };
  for (const event of [EVENTS.accept, EVENTS.reject, EVENTS.requestChanges])
    assert.equal(reason(step(job, event, "worker.near", NOW)), "judges-own-work", event.type);
  assert.equal(reason(step({ ...job, status: "hired" }, EVENTS.reject, "worker.near", NOW)), "judges-own-work");
  assert.equal(reason(step({ ...job, provider: "eip155:1:0xab", evaluator: "eip155:1:0xab" }, EVENTS.accept, "eip155:1:0xAB", NOW)), "judges-own-work");
  assert.equal(reason(step(job, EVENTS.expire, "worker.near", LATE)), "ok");
});

test("an EVM address or GitHub login is one account in any letter case; a NEAR or Solana one is exact", () => {
  const job = { ...at("submitted"), evaluator: "eip155:1:0xab" };
  assert.equal(reason(step(job, EVENTS.accept, "eip155:1:0xAB", NOW)), "ok");
  assert.equal(reason(step({ ...job, evaluator: "solana:x:Ab" }, EVENTS.accept, "solana:x:aB", NOW)), "not-allowed");
  assert.equal(reason(step({ ...job, evaluator: "https://github.com/everything-project" }, EVENTS.accept, "https://github.com/Everything-Project", NOW)), "ok");
  assert.equal(reason(step({ ...job, evaluator: "https://example.com/Ab" }, EVENTS.accept, "https://example.com/aB", NOW)), "not-allowed");
  const award = { ...EVENTS.award, provider: "eip155:1:0xAB" } as JobEvent;
  assert.equal(reason(step({ ...open, evaluator: "eip155:1:0xab" }, award, "client.near", NOW)), "judges-own-work");
  assert.equal(Result.getOrThrow(step(open, award, "client.near", NOW)).provider, "eip155:1:0xab");
});

test("deadlines bind the provider, not the judge", () => {
  assert.equal(reason(step(at("hired"), EVENTS.submit, "worker.near", LATE)), "past-deadline");
  assert.equal(reason(step(at("submitted"), EVENTS.accept, "judge.near", LATE)), "ok");
});

test("account comparison is symmetric even if the URL or namespace changes case", () => {
  for (const provider of ["https://github.com/Acme", "eip155:1:0xab"]) {
    const evaluator = provider.toUpperCase();
    const job = { ...at("submitted"), provider, evaluator };
    for (const by of [provider, evaluator]) assert.equal(reason(step(job, EVENTS.accept, by, NOW)), "judges-own-work");
    assert.equal(reason(step({ ...open, evaluator: provider }, { type: "award", provider: evaluator, fee, deadline: DUE }, open.client, NOW)), "judges-own-work");
  }
});

test("blank terms and missing work cannot advance a job", () => {
  const award = { type: "award", provider: "worker.near", fee, deadline: DUE } as const;
  assert.equal(reason(step(open, { ...award, provider: " " }, open.client, NOW)), "bad-provider");
  assert.equal(reason(step(open, { ...award, fee: { ...fee, asset: "" } }, open.client, NOW)), "bad-fee");
  assert.equal(reason(step(at("hired"), { type: "submit", deliverable: "\t" }, "worker.near", NOW)), "bad-deliverable");
  assert.equal(reason(step({ ...open, client: "" }, award, "", NOW)), "not-allowed");
});

test("a deadline finer than a millisecond is refused, and a broken clock grants no extra time", () => {
  const award = (deadline: string) => reason(step(open, { type: "award", provider: "worker.near", fee, deadline }, open.client, NOW));
  for (const deadline of ["2027-01-11T00:00:00.5Z", "2027-01-11T00:00:00.000000Z", "2027-01-11T01:00:00.123000+01:00"]) assert.equal(award(deadline), "ok", deadline);
  for (const deadline of ["2027-01-11T00:00:00.0005Z", "2027-01-11T00:00:00.123001Z", "2027-01-11T00:00:00.Z"]) assert.equal(award(deadline), "bad-deadline", deadline);
  const broken = new Date(Number.NaN);
  assert.equal(reason(step(at("hired"), EVENTS.submit, "worker.near", broken)), "bad-deadline");
  assert.equal(reason(step(at("hired"), EVENTS.expire, "anyone", broken)), "bad-deadline");
  assert.equal(reason(step(open, { type: "award", provider: "worker.near", fee, deadline: DUE }, open.client, broken)), "bad-deadline");
});
