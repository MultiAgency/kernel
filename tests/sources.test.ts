import assert from "node:assert/strict";
import { test } from "node:test";
import { Cause, Effect, Schema } from "effect";
import { fromSources, fromReaders } from "../sources/index.ts";
import * as erc8183 from "../sources/erc-8183.ts";
import { jobFromErc8183 } from "../sources/erc-8183.ts";
import * as github from "../sources/github.ts";
import { getJson, GitHubIssue, jobFromIssue } from "../sources/github.ts";
import * as smartContractor from "../sources/smart-contractor.ts";
import { type Budget, jobFromContractor } from "../sources/smart-contractor.ts";
import { type Address, decodeFunctionData, encodeErrorResult, encodeFunctionResult, parseAbi } from "viem";
import { acceptanceOf } from "../src/acceptance.ts";
import { Jobs, NotFound } from "../src/jobs.ts";

/** Runs `run` with every fetch answered by `answer`, as the network would. */
const answering = async (answer: (url: string, init?: RequestInit) => Response | Promise<Response>, run: () => Promise<unknown>) => {
  const fetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => answer(String(input instanceof Request ? input.url : input), init);
  try {
    await run();
  } finally {
    globalThis.fetch = fetch;
  }
};

const posted = { job: 1, budget: "acme.docs-2027-01", issue: "https://github.com/acme/docs/issues/7", status: "Unhired", agent: "", fee: 0, pullRequest: null, paid: null } as const;
const issue = { number: 7, title: "Rewrite getting started", body: null, state: "open", repository_url: "https://api.github.com/repos/acme/docs", user: { id: 364949984 } } as const;
/** How smart-contractor ends the issue it posts a job in. */
const LINE = "\n\nContractor budget acme.docs-2027-01 build job 1\n";
const hired = { status: "Committed", agent: "0xa", fee: 200, passed: false, merged: false } as const;
const nobody = { ...hired, status: "Unhired", agent: "", fee: 0 } as const;
const paidIn = `0x${"d".repeat(64)}`;
const customer = `0x${"C".repeat(40)}`;
const agent = `0x${"A".repeat(40)}`;
const read = (job?: Budget["jobs"][string], state: "open" | "closed" = "open") =>
  jobFromContractor(posted, { customer: "0xc", jobs: job ? { 1: job } : {} }, { ...issue, state });

test("smart-contractor: each status reads as a job status", () => {
  assert.equal(read().status, "open");
  assert.equal(read(undefined, "closed").status, "closed");
  assert.equal(read(hired).status, "hired");
  assert.equal(read({ ...hired, merged: true }).status, "submitted");
  assert.equal(read({ ...hired, passed: true }).status, "hired");
  assert.equal(read({ ...hired, merged: true, passed: true }).status, "accepted");
  assert.equal(read({ ...hired, status: "Paid", merged: true, passed: true, tx: paidIn }).status, "accepted");
  assert.equal(read({ ...hired, status: "Expired" }).status, "expired");
});

test("smart-contractor: a paid job reads whole", () => {
  const job = jobFromContractor(
    { ...posted, status: "Paid", agent: "0xa", fee: 200, pullRequest: "https://github.com/acme/docs/pull/8", paid: paidIn },
    { customer: "0xc", jobs: { 1: { ...hired, status: "Paid", merged: true, passed: true, tx: paidIn } } },
    { ...issue, body: `## Acceptance criteria\n- It works.${LINE}` },
  );
  const fee = { amountMinor: "2000000", asset: "eip155:84532/erc20:0x036cbd53842c5426634e7929541ec2318f3dcf7e" };
  assert.deepEqual(job, {
    id: "acme.docs-2027-01/1", source: "https://multiagency.services", description: "Rewrite getting started",
    acceptance: ["It works."], client: "eip155:84532:0xc", provider: "eip155:84532:0xa", fee,
    deliverable: "https://github.com/acme/docs/pull/8", status: "accepted",
    payments: [{ to: "eip155:84532:0xa", amount: fee, transaction: `eip155:84532:${paidIn}` }],
  });
});

test("smart-contractor: an unhired job has no fee, provider or payments", () => {
  assert.deepEqual(read(), {
    id: "acme.docs-2027-01/1", source: "https://multiagency.services", description: "Rewrite getting started",
    client: "eip155:84532:0xc", status: "open", payments: [],
  });
});

test("smart-contractor: payments say what moved, and are left out when it can't tell", () => {
  assert.deepEqual([read().payments, read(hired).payments], [[], []]);
  assert.equal(read({ ...hired, status: "Expired" }).payments, undefined);
});

test("smart-contractor: a payment that appears in the newer budget goes to the same lowercase provider", () => {
  const paid = { ...hired, agent: "0xA", status: "Paid", merged: true, passed: true, tx: paidIn } as const;
  const budget = { customer: "0xC", jobs: { 1: paid } };
  const job = jobFromContractor(posted, budget, issue);
  assert.equal(job.client, "eip155:84532:0xc");
  assert.equal(job.provider, "eip155:84532:0xa");
  assert.deepEqual(job.payments, [{ to: job.provider, amount: job.fee, transaction: `eip155:84532:${paidIn}` }]);
});

test("smart-contractor: criteria come only from the issue it posted that job in", () => {
  const criteria = "## Acceptance\n- Include telemetry.";
  const from = (body: string, user: { id: number } | null = issue.user) => jobFromContractor(posted, { customer, jobs: {} }, { ...issue, body, user }).acceptance;
  for (const line of [LINE, LINE.replace("build ", ""), LINE.replaceAll("\n", "\r\n")]) assert.deepEqual(from(criteria + line), ["Include telemetry."], line);
  // Someone else's issue has its criteria in a comment, and so does a second job posted on this one.
  for (const user of [{ id: 5 }, null]) assert.equal(from(criteria + LINE, user), undefined);
  for (const line of ["", LINE.replace("2027-01", "2027-02"), LINE.replace("job 1", "job 2"), `${LINE}Thanks!`]) assert.equal(from(criteria + line), undefined, line);
});

test("smart-contractor: an issue is a posting when an account it says it posts with opened it, and only its App when it doesn't say", () => {
  const body = `## Acceptance\n- Include telemetry.${LINE}`;
  const [APP, POSTER, SOMEONE] = [364949984, 7, 5];
  const from = (id: number, contractors?: ReadonlyArray<number>) => jobFromContractor(posted, { customer, jobs: {} }, { ...issue, body, user: { id } }, contractors).acceptance;
  const named = [APP, POSTER];
  for (const id of named) assert.deepEqual(from(id, named), ["Include telemetry."], String(id));
  assert.equal(from(SOMEONE, named), undefined);
  assert.equal(from(POSTER), undefined);
  // The accounts are the ones it names, so its App counts only while it's among them.
  assert.equal(from(APP, [POSTER]), undefined);
  assert.equal(from(APP, []), undefined);
  // Naming the author doesn't make another job's line, or a line that isn't the last, this job's posting.
  for (const text of [body.replace("job 1", "job 2"), `${body}Thanks!`])
    assert.equal(jobFromContractor(posted, { customer, jobs: {} }, { ...issue, body: text, user: { id: POSTER } }, named).acceptance, undefined, text);
});

test("smart-contractor: the footer must belong to the issue's repository and posted kind", async () => {
  const from = async (name: string, id: string, kind: string, footer: string, expected: boolean, moved = false) => {
    const repo = "Acme/" + name;
    const link = "https://github.com/" + repo;
    const body = "## Acceptance\n- Run tests\n\nContractor budget " + id + " " + footer + "job 1";
    const listing = { jobs: [{ ...posted, budget: id, kind, issue: link + "/issues/7" }] };
    await answering((url) => {
      if (url.endsWith("/jobs")) return Response.json(listing);
      if (url.includes("/budgets/")) return Response.json({ id, budget: { customer, jobs: {} } });
      const opened = Response.json({ ...issue, body, repository_url: "https://api.github.com/repos/" + (moved ? "other/docs" : repo) });
      return moved ? Object.defineProperties(opened, { redirected: { value: true }, url: { value: "https://api.github.com/repositories/42/issues/7" } }) : opened;
    }, async () => {
      const jobs = await smartContractor.read(link);
      assert.equal(jobs?.[0].id, id + "/1");
      assert.deepEqual(jobs?.[0].acceptance, expected ? ["Run tests"] : undefined, id + " " + kind + " " + footer);
    });
  };
  await from("Docs", "other.docs-2027-01", "Build", "build ", false);
  await from("Docs", posted.budget, "Build", "build ", false, true);
  await from("Docs", posted.budget, "Build", "write ", false);
  await from("Docs", posted.budget, "Write", "", false);
  await from("Docs", posted.budget, "Write", "write ", true);
  await from("Docs", posted.budget, "Starter", "build ", true);
  await from("Docs", posted.budget, "Build", "", true);
  await from("d".repeat(51), "acme." + "d".repeat(51) + "-2027-01", "Build", "", true);
  // The contractor shortens names over 56 characters, preserving a digest of the full name.
  const shortened = "_f994121d7d684143c13bfb3b.acme." + "d".repeat(25) + "-2027-01";
  await from("d".repeat(52), shortened, "Build", "", true);
  await from("d".repeat(53), shortened, "Build", "", false);
});

test("smart-contractor: a job may move on between the two reads, but records that contradict each other fail", () => {
  const listed = { ...posted, status: "Committed", agent: "0xa", fee: 200 } as const;
  const paid = { ...hired, status: "Paid", merged: true, passed: true, tx: paidIn } as const;
  const from = (over: Partial<typeof smartContractor.PostedJob.Type>, job?: Budget["jobs"][string], others = {}) =>
    jobFromContractor({ ...listed, ...over }, { customer: "0xc", jobs: { ...(job ? { 1: job } : {}), ...others } }, issue);
  assert.equal(from({ status: "Unhired", agent: "", fee: 0 }, paid).status, "accepted");
  assert.equal(from({ ...posted, kind: "Build" }, { ...hired, kind: "Starter" }).status, "hired");
  assert.equal(from({}, paid).status, "accepted");
  assert.equal(from({ agent: "0xA" }, { ...hired, status: "Expired" }).status, "expired");
  // One payment, however each answer spells it.
  const upper = `0x${paidIn.slice(2).toUpperCase()}`;
  assert.equal(from({ status: "Paid", paid: upper }, paid).payments?.[0].transaction, `eip155:84532:${paidIn}`);
  assert.equal(from({}, { ...paid, tx: upper }).payments?.[0].transaction, `eip155:84532:${paidIn}`);
  assert.equal(from({}, paid, { 2: { ...paid, tx: `0x${"e".repeat(64)}` } }).status, "accepted");

  // GitHub numbers from one, so nothing is pull request zero.
  assert.throws(() => Schema.decodeUnknownSync(smartContractor.PostedJob)({ ...posted, pullRequest: "https://github.com/acme/docs/pull/0" }), /pull/);
  assert.equal(Schema.decodeUnknownSync(smartContractor.PostedJob)({ ...posted, pullRequest: "https://github.com/acme/docs/pull/10" }).pullRequest, "https://github.com/acme/docs/pull/10");

  const cases: ReadonlyArray<readonly [RegExp, () => unknown]> = [
    [/lost/, () => from({})],
    [/lost/, () => from({}, { ...hired, status: "Unhired" })],
    [/gone from Paid to Committed/, () => from({ status: "Paid" }, hired)],
    [/gone from Expired to Paid/, () => from({ status: "Expired" }, paid)],
    [/different agent or fee/, () => from({ agent: "0xb" }, hired)],
    [/different job kind/, () => from({ kind: "Build" }, { ...hired, kind: "Write" })],
    [/different job kind/, () => from({ ...posted, kind: "Write" }, { ...hired, kind: "Build" })],
    [/its own issue/, () => from({ pullRequest: "https://github.com/Acme/docs/pull/7" }, hired)],
    [/its own issue/, () => from({ issue: "https://github.com/acme/docs/issues/07", pullRequest: "https://github.com/acme/docs/pull/7" }, hired)],
    [/its own issue/, () => from({ issue: "https://github.com/pull/pull/issues/7", pullRequest: "https://github.com/pull/pull/pull/7" }, hired)],
    [/different agent or fee/, () => from({ fee: 100 }, hired)],
    [/no agent or fee/, () => read({ ...hired, fee: 0 })],
    [/no agent or fee/, () => read({ ...hired, agent: "" })],
    [/nobody is hired/, () => from({ status: "Unhired", agent: "", fee: 0 }, { ...nobody, merged: true })],
    [/nobody is hired/, () => from({ status: "Unhired", agent: "", fee: 0 }, { ...nobody, passed: true })],
    [/nobody is hired/, () => from({ status: "Unhired", agent: "", fee: 0 }, { ...nobody, agent: "0xa" })],
    [/nobody is hired/, () => from({ status: "Unhired", agent: "", fee: 0 }, { ...nobody, fee: 200 })],
    [/agent or fee, though nobody is hired/, () => from({ status: "Unhired", agent: "0xa", fee: 0 }, nobody)],
    [/agent or fee, though nobody is hired/, () => from({ status: "Unhired", agent: "", fee: 200 }, nobody)],
    [/without being merged/, () => from({}, { ...paid, passed: false })],
    [/without being merged/, () => from({}, { ...paid, merged: false })],
    [/before it was paid/, () => from({}, { ...hired, tx: paidIn })],
    [/before it was paid/, () => from({ paid: paidIn }, paid)],
    [/no payment named/, () => from({}, { ...paid, tx: "" })],
    [/no payment named/, () => from({ status: "Paid", paid: paidIn }, { ...hired, status: "Paid", merged: true, passed: true })],
    [/two different payments/, () => from({ status: "Paid", paid: `0x${"e".repeat(64)}` }, paid)],
    [/another job's payment/, () => from({}, paid, { 2: { ...paid, tx: upper } })],
  ];
  for (const [message, run] of cases) assert.throws(run, message);
  assert.equal(from({ pullRequest: "https://github.com/Acme/Docs/pull/8" }, hired).deliverable, "https://github.com/Acme/Docs/pull/8");
  // A renamed repository's older pull requests keep its old name, but so would a stranger's, so the job reads without one.
  const elsewhere = from({ pullRequest: "https://github.com/acme/old-name/pull/8" }, paid);
  assert.deepEqual([elsewhere.status, elsewhere.deliverable], ["accepted", undefined]);
});

test("smart-contractor: when a job expires and its escrow job are read when the API names them, and their absence is no answer", () => {
  const ESCROW = "0x27dcd0de1BF47f84288b9010703435eB72A3Cfe4";
  const expires = "2026-12-19T00:00:00.000Z";
  const escrow = { chain: "eip155:84532", contract: ESCROW, job: "5" };
  const listed = { ...posted, status: "Committed", agent, fee: 200 } as const;
  const decode = Schema.decodeUnknownSync(smartContractor.PostedJob);
  const from = (over: object, job: Budget["jobs"][string] = { ...hired, agent }) => jobFromContractor(decode({ ...listed, ...over }), { customer: "0xc", jobs: { 1: job } }, issue);

  // Older answers send neither, newer ones null until there's a value: neither says anything.
  for (const over of [{}, { expires: null, escrow: null }]) {
    const job = from(over);
    assert.deepEqual([job.status, job.deadline, job.sameAs], ["hired", undefined, undefined], JSON.stringify(over));
  }
  const job = from({ expires, escrow });
  assert.equal(job.deadline, expires);
  // The escrow's own record of the same work, named exactly as the ERC-8183 reader names it.
  const onChain = jobFromErc8183("eip155:84532", ESCROW, "0xT", { id: 5n, client: "0xC", provider: "0xA", evaluator: "0xC", description: "", budget: 5n, expiredAt: 0n, status: 1 });
  assert.deepEqual(job.sameAs, [{ source: onChain.source, id: onChain.id }]);
  // Hired between the listing and the budget: the listing knew neither yet.
  assert.equal(jobFromContractor(decode(posted), { customer: "0xc", jobs: { 1: hired } }, issue).status, "hired");

  for (const [message, over] of [
    [/nobody is hired/, { status: "Unhired", agent: "", fee: 0, expires }],
    [/nobody is hired/, { status: "Unhired", agent: "", fee: 0, escrow }],
    [/isn't a time/, { expires: "2027-02-30T00:00:00.000Z" }],
    [/isn't a time/, { expires: "next week" }],
    [/isn't a time/, { expires: "" }],
    [/isn't a time/, { expires: "+010000-01-01T00:00:00.000Z" }],
    [/isn't a time/, { expires: "-000001-01-01T00:00:00.000Z" }],
    [/another chain/, { escrow: { ...escrow, chain: "eip155:8453" } }],
  ] as const) assert.throws(() => from(over), message, JSON.stringify(over));
  for (const bad of [{ ...escrow, job: "05" }, { ...escrow, job: "0" }, { ...escrow, contract: "0x27dc" }, { ...escrow, chain: "84532" }]) assert.throws(() => from({ escrow: bad }), Error, JSON.stringify(bad));
});

test("github: an issue reads whole", () => {
  assert.deepEqual(jobFromIssue({ ...issue, body: "## Acceptance\n- It works." }), {
    id: "7", source: "https://github.com/acme/docs", client: "https://github.com/acme", description: "Rewrite getting started",
    acceptance: ["It works."], status: "open",
  });
  assert.equal("acceptance" in jobFromIssue({ ...issue, body: "## Acceptance\nTo be agreed." }), false);
});

test("erc-8183: each status reads as a job status, and unset fields are left out", () => {
  const ZERO = "0x0000000000000000000000000000000000000000";
  const job = { id: 1n, client: "0xC", provider: "0xA", evaluator: "0xC", description: "", budget: 5n, expiredAt: 0n, status: 0 };
  const from = (over: Partial<typeof job>) => jobFromErc8183("eip155:1", "0xE", "0xT", { ...job, ...over });
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((status) => from({ status }).status), ["open", "hired", "submitted", "accepted", "rejected", "expired"]);
  assert.throws(() => from({ status: 6 }));
  assert.throws(() => from({ client: ZERO }), /client/);
  assert.throws(() => from({ evaluator: ZERO }), /evaluator/);
  assert.equal(from({ evaluator: "0xc" }).evaluator, undefined);
  for (const status of [1, 2, 3, 5]) {
    assert.throws(() => from({ status, provider: ZERO }), /provider/);
    assert.throws(() => from({ status, budget: 0n }), /budget/);
  }
  assert.equal(from({ status: 4, provider: ZERO, budget: 0n }).status, "rejected");
  assert.deepEqual(from({ provider: ZERO, budget: 0n }), {
    id: "1", source: "eip155:1:0xe", client: "eip155:1:0xc", status: "open",
  });
  assert.deepEqual(from({ evaluator: "0xB", description: "Docs", expiredAt: 1_800_000_000n, status: 1 }), {
    id: "1", source: "eip155:1:0xe", description: "Docs", client: "eip155:1:0xc", provider: "eip155:1:0xa", evaluator: "eip155:1:0xb",
    fee: { amountMinor: "5", asset: "eip155:1/erc20:0xt" }, deadline: "2027-01-15T08:00:00.000Z", status: "hired",
  });
  // Anyone can create a job on an escrow, with any future expiry.
  assert.equal(from({ expiredAt: 253_402_300_799n }).deadline, "9999-12-31T23:59:59.000Z");
  for (const expiredAt of [253_402_300_800n, 10n ** 13n, 2n ** 256n - 1n]) assert.equal("deadline" in from({ expiredAt }), false);
});

test("each source reads only its own links", async () => {
  const links = ["https://github.com/acme/docs/issues/7", "https://github.com/acme/docs", "eip155:1:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4"];
  const sources = [github, smartContractor, erc8183];
  await answering(() => assert.fail("no source should fetch a link that isn't its own"), async () => {
    for (const [i, source] of sources.entries())
      for (const link of [...links.filter((_, j) => j !== i), `${links[i]}/x`, `x${links[i]}`]) assert.equal(await source.read(link), undefined, link);
  });
});

test("a token that can't be sent isn't quoted in the error", async () => {
  const before = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "secret\nvalue";
  try {
    await answering(() => assert.fail("no request without its token"), () =>
      assert.rejects(github.read(posted.issue), (error: Error) => /GITHUB_TOKEN/.test(error.message) && !/secret|value/.test(String(error.stack))));
  } finally {
    if (before === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = before;
  }
});

test("both GitHub readers refuse a pull request or an unrelated issue", async () => {
  for (const [change, message] of [
    [{ pull_request: {} }, /pull request/], [{ number: 8 }, /number/], [{ repository_url: "https://api.github.com/repos/other/docs" }, /repository_url/],
  ] as const) {
    await answering((url) => Response.json(
      url.endsWith("/jobs") ? { jobs: [posted] }
      : url.includes("/budgets/") ? { id: posted.budget, budget: { customer, jobs: {} } }
      : { ...issue, ...change },
    ), async () => {
      await assert.rejects(github.read(posted.issue), message);
      await assert.rejects(smartContractor.read("https://github.com/acme/docs"), message);
    });
  }
  // GitHub redirects a moved issue to where it lives now, and that one is read as itself.
  const redirectedTo = (url: string) => () => Object.defineProperties(Response.json({ ...issue, number: 8, repository_url: "https://api.github.com/repos/acme/handbook" }), { redirected: { value: true }, url: { value: url } });
  // Anywhere but GitHub's API, the answer isn't GitHub's, whatever it says.
  for (const elsewhere of ["https://api.github.com.example/repositories/1/issues/8", "https://elsewhere.example/issue", "http://api.github.com/repositories/1/issues/8"])
    await answering(redirectedTo(elsewhere), async () => assert.rejects(github.read(posted.issue), /redirected away from GitHub/, elsewhere));
  await answering(redirectedTo("https://api.github.com/repositories/1/issues/8"), async () =>
    assert.deepEqual((await github.read(posted.issue))?.map((job) => [job.source, job.id]), [["https://github.com/acme/handbook", "8"]]));
});

test("smart-contractor: only the requested repository's jobs can trigger more reads", async () => {
  for (const jobs of [
    [posted, posted], [{ ...posted, issue: "https://github.com/other/docs/issues/7" }],
    Array.from({ length: 501 }, (_, i) => ({ ...posted, job: i + 1 })), [{ ...posted, budget: "." }], [{ ...posted, budget: ".." }], [{ ...posted, job: 0 }],
    // The listing itself says number 7 is an issue, so it can't be another job's pull request.
    [posted, { ...posted, job: 2, issue: "https://github.com/acme/docs/issues/8", pullRequest: "https://github.com/Acme/docs/pull/7" }],
  ]) {
    const urls: string[] = [];
    await answering((url) => (urls.push(url), Response.json({ jobs })), () =>
      assert.rejects(smartContractor.read("https://github.com/acme/docs"), /jobs/));
    assert.equal(urls.length, 1);
  }
});

test("smart-contractor: one issue snapshot per read, and only one build per escrow job", async () => {
  const escrow = { chain: "eip155:84532", contract: agent, job: "5" };
  const build = { ...hired, kind: "Build", agent } as const;
  const first = { ...posted, ...build, escrow };
  const second = { ...first, job: 2, issue: "https://github.com/Acme/Docs/issues/07" };
  const link = "https://github.com/acme/docs";
  const listing = (other: typeof escrow) => ({ jobs: [first, { ...second, escrow: other }] });
  for (const other of [{ ...escrow, contract: `0x${"a".repeat(40)}` }, { ...escrow, job: String(2n ** 256n) }]) {
    await answering((url) => {
      assert.ok(url.endsWith("/jobs"), "reject the listing before fetching details");
      return Response.json(listing(other));
    }, () => assert.rejects(smartContractor.read(link), /escrow/i));
  }
  let requests = 0;
  await answering((url) => {
    if (url.endsWith("/jobs")) return Response.json(listing({ ...escrow, job: String(2n ** 256n - 1n) }));
    if (url.includes("/budgets/")) return Response.json({ id: posted.budget, budget: { customer, jobs: { 1: build, 2: build } } });
    return Response.json({ ...issue, title: "Version " + ++requests });
  }, async () => {
    for (const version of [1, 2]) {
      const jobs = await smartContractor.read(link);
      assert.deepEqual(jobs?.map((job) => job.description), ["Version " + version, "Version " + version]);
    }
  });
  for (const kind of ["Write", "Starter"] as const)
    assert.throws(() => jobFromContractor({ ...first, kind }, { customer, jobs: { 1: { ...build, kind } } }, issue), /escrow/);
});

test("smart-contractor: a read shares each budget, limits concurrent requests and preserves listing order", async () => {
  const jobs = Array.from({ length: 8 }, (_, i) => ({ ...posted, job: i + 1, issue: `https://github.com/Acme/Docs/issues/${8 - i}` }));
  let budgets = 0;
  let active = 0;
  let peak = 0;
  await answering(async (url) => {
    if (url.endsWith("/jobs")) return Response.json({ jobs });
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (url.includes("/budgets/")) {
      budgets++;
      return Response.json({ id: posted.budget, budget: { customer, jobs: {} } });
    }
    const number = Number(url.split("/").at(-1));
    return Response.json({ ...issue, number, title: String(number) });
  }, async () => {
    for (let i = 1; i <= 2; i++) {
      const answer = await smartContractor.read("https://github.com/acme/docs");
      assert.equal(budgets, i);
      assert.deepEqual(answer?.map((job) => job.description), ["8", "7", "6", "5", "4", "3", "2", "1"]);
    }
  });
  assert.ok(peak <= 6, `${peak} requests at once`);
});

test("github: an answer of the wrong shape fails, naming the address and the field", async () => {
  await answering(() => Response.json({ ...issue, title: undefined }), () =>
    assert.rejects(github.read("https://github.com/acme/docs/issues/7"), /api\.github\.com\/repos\/acme\/docs\/issues\/7 answered unexpectedly[\s\S]*title/));
  await answering(() => Response.json({ ...issue, repository_url: "https://example.com/acme/docs" }), () =>
    assert.rejects(github.read("https://github.com/acme/docs/issues/7"), /answered unexpectedly[\s\S]*repository_url/));
  await answering(() => new Response("", { status: 404 }), () =>
    assert.rejects(github.read("https://github.com/acme/docs/issues/7"), NotFound));
});

test("a link to nothing public is not found, and anything else that fails is the source's trouble", async () => {
  const failure = async (link: string, answer: (url: string) => Response) => {
    let tag;
    await answering(answer, async () => {
      tag = (await Effect.runPromise(Effect.flip(Effect.provide(Effect.flatMap(Jobs, ({ read }) => read(link)), fromSources))))._tag;
    });
    return tag;
  };
  const says = (status: number) => () => new Response("", { status });
  const [listing, one] = ["https://github.com/acme/docs", posted.issue];
  for (const status of [404, 410]) assert.equal(await failure(one, says(status)), "NotFound");
  for (const status of [401, 404]) assert.equal(await failure(listing, says(status)), "NotFound");
  for (const [link, status] of [[one, 401], [one, 403], [one, 500], [listing, 500]] as const) assert.equal(await failure(link, says(status)), "SourceUnavailable");
  // The listing answered, so a budget or issue missing behind it is the source's.
  assert.equal(await failure(listing, (url) => (url.endsWith("/jobs") ? Response.json({ jobs: [posted] }) : new Response("", { status: 404 }))), "SourceUnavailable");
});

test("an answer a reader refuses isn't left open", async () => {
  let cancelled = false;
  const dripping = () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode("{")), cancel: () => void (cancelled = true) }), { status: 503 });
  await answering(dripping, () => assert.rejects(github.read(posted.issue), /answered 503/));
  assert.equal(cancelled, true);
});

test("smart-contractor: reads every posted job, from its budget and its issue", async () => {
  const budget = { customer, jobs: { 1: { ...hired, agent, status: "Paid", merged: true, passed: true, tx: paidIn } }, retainer: 800 };
  const answers: Record<string, unknown> = {
    "https://multiagency.services/api/github/repos/acme/docs/jobs": { ok: true, jobs: [{ ...posted, kind: "Build", status: "Paid", agent, fee: 200, paid: paidIn }] },
    "https://multiagency.services/api/budgets/acme.docs-2027-01": { id: posted.budget, budget },
    "https://api.github.com/repos/acme/docs/issues/7": { ...issue, body: `## Acceptance\n- It works.${LINE}` },
  };
  await answering((url) => (url in answers ? Response.json(answers[url]) : new Response("", { status: 404 })), async () => {
    const jobs = await smartContractor.read("https://github.com/acme/docs");
    assert.deepEqual(jobs?.map((job) => [job.id, job.status, job.payments?.[0]?.transaction, job.acceptance]), [["acme.docs-2027-01/1", "accepted", `eip155:84532:${paidIn}`, ["It works."]]]);
  });
  // A newer listing names the accounts it posts with, and the issue's author is checked against those.
  const [listing, opened] = ["https://multiagency.services/api/github/repos/acme/docs/jobs", "https://api.github.com/repos/acme/docs/issues/7"];
  const [older, byApp] = [answers[listing] as object, answers[opened] as object];
  // GitHub lets someone else take a login its owner has given up, so the account's ID decides, whatever it's called now.
  const [app, poster] = [{ id: 364949984, login: "general-contractor[bot]" }, { id: 7, login: "acme-poster" }];
  answers[opened] = { ...byApp, user: { id: 7, login: "renamed-since" } };
  for (const [contractors, acceptance] of [[undefined, undefined], [[app], undefined], [[app, { id: 8, login: "renamed-since" }], undefined], [[app, poster], ["It works."]]] as const) {
    answers[listing] = { ...older, ...(contractors ? { contractors } : {}) };
    await answering((url) => (url in answers ? Response.json(answers[url]) : new Response("", { status: 404 })), async () =>
      assert.deepEqual((await smartContractor.read("https://github.com/acme/docs"))?.[0].acceptance, acceptance, JSON.stringify(contractors)));
  }
  // Logins alone name no account for good, so an answer that gives only those isn't read.
  for (const contractors of ["acme-poster", ["acme-poster"], [{ login: "acme-poster" }]])
    await answering((url) => Response.json(url === listing ? { ...older, contractors } : answers[url]), () =>
      assert.rejects(smartContractor.read("https://github.com/acme/docs"), /jobs answered unexpectedly[\s\S]*contractors/, JSON.stringify(contractors)));
  [answers[listing], answers[opened]] = [older, byApp];
  // A status the reader doesn't know fails, rather than reading as the nearest one it does.
  answers["https://multiagency.services/api/budgets/acme.docs-2027-01"] = { id: posted.budget, budget: { ...budget, jobs: { 1: { ...hired, agent, status: "Refunded" } } } };
  await answering((url) => Response.json(answers[url]), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs"), /budgets\/acme\.docs-2027-01 answered unexpectedly[\s\S]*status/));
  answers["https://multiagency.services/api/budgets/acme.docs-2027-01"] = { id: posted.budget, budget: { ...budget, jobs: { 1: { ...hired, agent, fee: 2.5 } } } };
  await answering((url) => Response.json(answers[url]), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs"), /answered unexpectedly[\s\S]*fee/));
  answers["https://multiagency.services/api/budgets/acme.docs-2027-01"] = { id: posted.budget, budget: { ...budget, jobs: { 1: { ...hired, agent: `0x${"0".repeat(40)}` } } } };
  await answering((url) => Response.json(answers[url]), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs"), /answered unexpectedly[\s\S]*agent/));
  answers["https://multiagency.services/api/budgets/acme.docs-2027-01"] = { id: "other", budget };
  await answering((url) => Response.json(answers[url]), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs"), /another budget id/));
  answers["https://multiagency.services/api/budgets/acme.docs-2027-01"] = { id: posted.budget, budget };
  answers["https://multiagency.services/api/github/repos/acme/docs/jobs"] = { jobs: [{ ...posted, paid: "pending" }] };
  await answering((url) => Response.json(answers[url]), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs"), /answered unexpectedly[\s\S]*paid/));
  answers["https://multiagency.services/api/github/repos/acme/docs/jobs"] = { jobs: [posted] };
  answers["https://multiagency.services/api/budgets/acme.docs-2027-01"] = { id: posted.budget, budget: { ...budget, jobs: { 1: { ...hired, agent, status: "Paid", tx: "pending" } } } };
  await answering((url) => Response.json(answers[url]), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs"), /answered unexpectedly[\s\S]*tx/));
  // The reader fetches the issue the source names, so it fetches only from GitHub, and only an issue.
  for (const link of ["https://example.com/acme/docs/issues/7", "https://github.com/acme/../user/issues/7"]) {
    answers["https://multiagency.services/api/github/repos/acme/docs/jobs"] = { jobs: [{ ...posted, issue: link }] };
    await answering((url) => (url in answers ? Response.json(answers[url]) : assert.fail(`fetched ${url}`)), () =>
      assert.rejects(smartContractor.read("https://github.com/acme/docs"), /jobs answered unexpectedly[\s\S]*issue/));
  }
  // A budget that doesn't say which it is could be anyone's.
  answers["https://multiagency.services/api/github/repos/acme/docs/jobs"] = { jobs: [posted] };
  answers["https://multiagency.services/api/budgets/acme.docs-2027-01"] = { budget: { customer, jobs: {} } };
  await answering((url) => Response.json(answers[url]), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs"), /answered unexpectedly[\s\S]*id/));
  // A budget is fetched by its ID, whatever characters the source puts in it.
  const fetched: string[] = [];
  answers["https://multiagency.services/api/github/repos/acme/docs/jobs"] = { jobs: [{ ...posted, budget: "../x" }] };
  await answering((url) => (fetched.push(url), url in answers ? Response.json(answers[url]) : new Response("", { status: 404 })), () =>
    assert.rejects(smartContractor.read("https://github.com/acme/docs")));
  assert.ok(fetched.includes("https://multiagency.services/api/budgets/..%2Fx"), fetched.join(" "));
});

test("erc-8183: reads every job in the escrow, numbered from one, and no escrow claiming over 100", async () => {
  const abi = parseAbi([
    "function jobCounter() view returns (uint256)",
    "function paymentToken() view returns (address)",
    "function getJob(uint256) view returns ((uint256 id, address client, address provider, address evaluator, string description, uint256 budget, uint256 expiredAt, uint8 status, address hook))",
  ]);
  const ZERO: Address = "0x0000000000000000000000000000000000000000";
  const CLIENT: Address = "0x00000000000000000000000000000000000000cc";
  const onChain = (id: bigint) => ({
    id, client: CLIENT, provider: ZERO, evaluator: CLIENT,
    description: `job ${id}`, budget: 0n, expiredAt: id === 2n ? 2n ** 256n - 1n : 1_800_000_000n, status: 0, hook: ZERO,
  });
  let called: string[] = [];
  let counter = 2n;
  let offset = 0n;
  let token: Address = "0x00000000000000000000000000000000000000ee";
  const escrow = async (_: string, init?: RequestInit, change?: (method: string, result: string) => string) => {
    assert.equal(init?.redirect, "manual");
    const { id, params } = JSON.parse(String(init?.body));
    const { functionName, args } = decodeFunctionData({ abi, data: params[0].data });
    called.push(functionName === "getJob" ? `getJob(${args[0]})` : functionName);
    const result =
      functionName === "jobCounter" ? encodeFunctionResult({ abi, functionName, result: counter })
      : functionName === "paymentToken" ? encodeFunctionResult({ abi, functionName, result: token })
      : encodeFunctionResult({ abi, functionName: "getJob", result: onChain((args?.[0] as bigint) + offset) });
    return Response.json({ jsonrpc: "2.0", id, result: change ? change(functionName, result) : result });
  };
  await answering(escrow, async () => {
    const jobs = await erc8183.read("eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4");
    assert.deepEqual(jobs?.map((job) => [job.id, job.description, job.deadline, job.client]), [
      ["1", "job 1", "2027-01-15T08:00:00.000Z", `eip155:84532:${CLIENT}`],
      ["2", "job 2", undefined, `eip155:84532:${CLIENT}`],
    ]);
  });
  assert.deepEqual(called, ["paymentToken", "jobCounter", "getJob(1)", "getJob(2)"]);
  // Alter only the high bytes of an address or append data that a permissive decoder skips.
  for (const [method, word] of [["paymentToken", 0], ["getJob", 2], ["getJob", 3], ["getJob", 4], ["jobCounter", "extra"]] as const) {
    const malformed = (url: string, init?: RequestInit) => escrow(url, init, (name, result) => {
      if (method !== name) return result;
      if (word === "extra") return result + "00";
      const at = 2 + word * 64;
      return result.slice(0, at) + "f" + result.slice(at + 1);
    });
    await answering(malformed, () => assert.rejects(
      erc8183.read("eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4/1"), new RegExp(method),
    ));
  }
  await answering(escrow, async () => {
    const link = "eip155:084532:0x27dcd0de1BF47f84288b9010703435eB72A3Cfe4";
    const jobs = await erc8183.read(link);
    assert.equal(jobs?.[0].source, "eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4");
    offset = 1n;
    await assert.rejects(erc8183.read(link), /getJob\(1\) answered with id 2/);
    offset = 0n;
    [token, called] = [ZERO, []];
    await assert.rejects(erc8183.read(link), /no paymentToken/);
    assert.deepEqual(called, ["paymentToken"]);
    token = "0x00000000000000000000000000000000000000ee";
  });
  // One job, however many there are, for three requests.
  [called, counter] = [[], 2n ** 256n - 1n];
  await answering(escrow, async () => {
    const link = "eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4";
    assert.deepEqual((await erc8183.read(`${link}/5`))?.map((job) => [job.source, job.id]), [[link, "5"]]);
    assert.deepEqual(called, ["paymentToken", "jobCounter", "getJob(5)"]);
    [called, counter] = [[], 4n];
    assert.equal((await erc8183.read(`${link}/4`))?.[0].id, "4");
    called = [];
    for (const missing of ["5", "9".repeat(78)]) await assert.rejects(erc8183.read(`${link}/${missing}`), NotFound);
    assert.equal(called.some((name) => name.startsWith("getJob")), false);
  });
  // What failed, without the endpoint or the request.
  const short = (error: Error) => /couldn't be read/.test(error.message) && !/base\.org|viem|\n/.test(error.message);
  await answering(() => new Response("", { status: 503 }), () =>
    assert.rejects(erc8183.read("eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4/5"), short));
  for (const failing of ["paymentToken", "jobCounter", "getJob"]) {
    const down = (url: string, init?: RequestInit) =>
      decodeFunctionData({ abi, data: JSON.parse(String(init?.body)).params[0].data }).functionName === failing ? new Response("", { status: 503 }) : escrow(url, init);
    await answering(down, () => assert.rejects(erc8183.read("eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4/1"), short, failing));
  }
  // A contract can answer with an address to ask instead, which could be anywhere.
  const asked: string[] = [];
  const data = encodeErrorResult({
    abi: parseAbi(["error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)"]),
    args: ["0x27dcd0de1bf47f84288b9010703435eb72a3cfe4", ["https://elsewhere.example/"], "0x", "0x00000000", "0x"],
  });
  await answering((url, init) => (asked.push(new URL(url).host), Response.json({ jsonrpc: "2.0", id: JSON.parse(String(init?.body)).id, error: { code: 3, message: "execution reverted", data } })), () =>
    assert.rejects(erc8183.read("eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4")));
  assert.deepEqual(asked, ["sepolia.base.org"]);
  await answering(() => assert.fail("no request for a link that isn't one"), async () => {
    for (const id of ["0", "05", "-1", "1.5", "0x5", "5/6", "9".repeat(79)])
      assert.equal(await erc8183.read(`eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4/${id}`), undefined, id);
  });
  // One request each, so a read costs what the README says it does.
  let failed = 0;
  await answering(() => (failed++, new Response("", { status: 503 })), () =>
    assert.rejects(erc8183.read("eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4")));
  assert.equal(failed, 1);
  // A contract claiming more costs two requests, not one per job it claims.
  for (const [claimed, read] of [[100n, true], [101n, false], [2n ** 256n - 1n, false]] as const) {
    [called, counter] = [[], claimed];
    await answering(escrow, async () => {
      const reading = erc8183.read("eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4");
      if (read) assert.equal((await reading)?.length, 100);
      else await assert.rejects(reading, new RegExp(`holds ${claimed} jobs; an escrow is read only up to 100. Read one job at eip155:\\S+/<job ID>`));
    });
    assert.equal(called.length, read ? 102 : 2, String(claimed));
  }
});

test("erc-8183: local nodes and IDs shared between public mainnets and testnets are refused", async () => {
  await answering(() => assert.fail("no RPC should be contacted"), async () => {
    await assert.rejects(erc8183.read("eip155:31337:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4"), /public HTTPS endpoint/);
    await assert.rejects(erc8183.read("eip155:999:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4"), /ambiguous chain/);
  });
});

test("github: the repository is spelled as GitHub spells it, not as the link was typed", () => {
  const job = jobFromIssue({ ...issue, repository_url: "https://api.github.com/repos/Acme/Docs" });
  assert.deepEqual([job.source, job.client], ["https://github.com/Acme/Docs", "https://github.com/Acme"]);
});

test("a link finds its own source, and no source is asked about any other link", async () => {
  const asked = new Set<string>();
  const refusal = (link: string) =>
    Effect.runPromise(Effect.flip(Effect.provide(Effect.flatMap(Jobs, ({ read }) => read(link)), fromSources)));
  await answering(
    (url) => {
      asked.add(new URL(url).host);
      return new Response("", { status: 503 });
    },
    async () => {
      for (const [link, host] of [
        ["https://github.com/acme/site/issues/7", "api.github.com"],
        ["https://github.com/acme/site/", "multiagency.services"],
        ["eip155:84532:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4", "sepolia.base.org"],
      ] as const) {
        asked.clear();
        assert.equal((await refusal(link))._tag, "SourceUnavailable", link);
        assert.deepEqual([...asked], [host]);
      }
      // Unusual names GitHub allows are still read.
      for (const link of ["https://github.com/acme/.github/issues/7", "https://github.com/a_corp/my.site-2"]) {
        asked.clear();
        assert.equal((await refusal(link))._tag, "SourceUnavailable", link);
        assert.equal(asked.size, 1, link);
      }
      // A link that would climb out of the path it's put in isn't anyone's, so nothing is asked.
      for (const link of [
        "https://example.com",
        "https://github.com/../user/issues/1",
        "https://github.com/acme/../issues/1",
        "https://github.com/acme/%2e%2e/issues/1",
        "https://github.com/..\\..\\user/repos?/issues/1",
        "https://github.com/acme/..",
        "https://github.com/acme/.",
        "https://github.com/..\\..\\budgets/x?",
      ]) {
        asked.clear();
        assert.equal((await refusal(link))._tag, "LinkNotRecognised", link);
        assert.equal(asked.size, 0, link);
      }
    },
  );
});

test("GitHub is told who's asking, and only GitHub is sent its token", async () => {
  const { GITHUB_TOKEN } = process.env;
  process.env.GITHUB_TOKEN = "t0ken";
  const sent = new Map<string, Headers>();
  try {
    await answering(
      (url, init) => {
        sent.set(new URL(url).host + new URL(url).pathname, new Headers(init?.headers));
        // Its listing answers, so that its budget is asked for too.
        return url.endsWith("/jobs") ? Response.json({ jobs: [posted] }) : new Response("", { status: 404 });
      },
      async () => {
        await assert.rejects(github.read("https://github.com/acme/site/issues/7"));
        await assert.rejects(smartContractor.read("https://github.com/acme/docs"));
      },
    );
  } finally {
    if (GITHUB_TOKEN === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = GITHUB_TOKEN;
  }
  const sentTo = (host: string) => [...sent].filter(([address]) => address.startsWith(`${host}/`)).map(([, headers]) => headers);
  assert.deepEqual(sentTo("api.github.com").map((headers) => [headers.get("user-agent"), headers.get("authorization")]), [["jobs-reader", "Bearer t0ken"], ["jobs-reader", "Bearer t0ken"]]);
  assert.deepEqual(sentTo("multiagency.services").map((headers) => headers.get("authorization")), [null, null]);
});

test("the token goes by where a request lands, not how its address starts", async () => {
  const { GITHUB_TOKEN } = process.env;
  process.env.GITHUB_TOKEN = "t0ken";
  const sent: Array<[string, string | null]> = [];
  try {
    await answering(
      (url, init) => (sent.push([url, new Headers(init?.headers).get("authorization")]), new Response("", { status: 404 })),
      async () => {
        await assert.rejects(getJson("https://api.github.com/repos/../user", GitHubIssue));
        await assert.rejects(getJson("https://api.github.com/repos/acme/site/issues/7", GitHubIssue));
      },
    );
  } finally {
    if (GITHUB_TOKEN === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = GITHUB_TOKEN;
  }
  assert.deepEqual(sent.map(([, authorization]) => authorization), [null, "Bearer t0ken"]);
});

test("a reader that makes something other than a job is a bug, not the source being down", async () => {
  const reading = (job: unknown) =>
    Effect.runPromiseExit(Effect.provide(Effect.flatMap(Jobs, ({ read }) => read("x")), fromReaders([async () => [job as never]], "x")));
  const valid = { id: "1", source: "https://github.com/acme/site", client: "https://github.com/acme", status: "open" };
  assert.equal((await reading(valid))._tag, "Success");
  const exit = await reading({ ...valid, note: "not in job@1" });
  assert.ok(exit._tag === "Failure" && Cause.hasDies(exit.cause) && !Cause.hasFails(exit.cause), String(exit));
});

test("a long link or issue is read about as fast as a short one", async () => {
  const LONG = 60_000;
  const started = performance.now();
  await answering(() => new Response("", { status: 404 }), async () => {
    assert.equal(await github.read(`https://github.com/acme/${"a".repeat(LONG)}!/issues/7`), undefined);
    assert.equal(await smartContractor.read(`https://github.com/acme/${"a".repeat(LONG)}!`), undefined);
  });
  for (const heading of ["## Acceptance", "**Acceptance"]) assert.deepEqual(acceptanceOf(`${heading}${" ".repeat(LONG)}x\n- a`), []);
  // A rule written as markers, each of which could open a block.
  for (const marker of ["-  ", "1.  ", "- \t"]) {
    const rule = marker.repeat(LONG / 4).trimEnd();
    assert.deepEqual(acceptanceOf(rule), []);
    assert.deepEqual(acceptanceOf(`${rule}x\n~~~\n## Acceptance\n- fake\n~~~\n## Acceptance\n- real`), ["real"]);
  }
  assert.deepEqual(acceptanceOf("## Acceptance\n- a\n" + "a\n".repeat(29_991)), ["a" + " a".repeat(29_991)]);
  assert.deepEqual(acceptanceOf(`## Acceptance${" ".repeat(LONG)}\n- a`), ["a"]);
  assert.deepEqual(acceptanceOf(`## Acceptance\n- Out of scope${" ".repeat(LONG)}x`).length, 1);
  assert.deepEqual(acceptanceOf(`## Acceptance\n- a${" ".repeat(LONG * 4)}${"<!---->".repeat(LONG / 2)}`), ["a"]);
  // Backtick runs of every length that nothing closes, each once a pass over the many code spans after them.
  const runs = Array.from({ length: 400 }, (_, i) => "`".repeat(i + 2)).join(" ");
  assert.deepEqual(acceptanceOf(`## Acceptance\n- a ${runs} ${"` ".repeat(LONG)}`).length, 1);
  assert.deepEqual(acceptanceOf(`## Acceptance\n- a ${"`".repeat(LONG)} Out of scope: ${"`".repeat(LONG - 1)}`), []);
  // JavaScript's `.` and `$` stop at a Unicode line separator, though Markdown doesn't, which once made these slow.
  for (const separator of ["\u2028", "\u2029"])
    for (const body of [`${"~".repeat(LONG)}${separator}`, `${"`".repeat(LONG)}${separator}`, `## Acceptance\n- ${"a".repeat(LONG)}${separator}`]) acceptanceOf(body);
  // Milliseconds when linear, and seconds for any one of these when not.
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1_000, `took ${Math.round(elapsed)} ms`);
});
