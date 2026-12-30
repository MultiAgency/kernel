import { Schema } from "effect";
import { createPublicClient, decodeEventLog, type Hash, type Hex, http, isAddressEqual, isHash, isHex, parseAbi, sha256, stringToHex, toEventSelector, zeroAddress } from "viem";
import { baseSepolia } from "viem/chains";
import type { OpStackRpcTransactionReceipt } from "viem/op-stack";
import { acceptanceOf } from "../src/acceptance.ts";
import { isWhole } from "../src/jobs.ts";
import { type Check, type JobCheck, type Once, type Payment, unavailable } from "../src/verify.ts";
import type { Job } from "../types/job.ts";
import { type GitHubIssue, getJson, ISSUE, issueAt, orNotFound, REPOSITORY } from "./github.ts";

const SOURCE = "https://multiagency.services";
/** Its GitHub App's account, `general-contractor[bot]`, which opens the issues it writes itself: the one account it's known to post with where its answer names none. */
const APP = 364949984;
const BUDGET_ID = /^(?!\.{1,2}$)\S+$/;
/** The line it ends each posting with. An issue can hold several postings, the later ones in comments. */
const JOB_LINE = /^Contractor budget (\S+) (?:(write|build) )?job (\d{1,9})\s*$/;
const CHAIN = "eip155:84532";
const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const Transaction = Schema.String.check(Schema.isPattern(/^0x[0-9a-fA-F]{64}$/));
const Status = Schema.Literals(["Unhired", "Committed", "Paid", "Expired"]);
const Kind = Schema.Literals(["Build", "Starter", "Write"]);
const Fee = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Address = Schema.String.check(Schema.isPattern(/^(?!0x0{40}$)0x[0-9a-fA-F]{40}$/));

const Agent = Schema.Union([Address, Schema.Literal("")]);

/** A build job's job in the escrow its client account committed it to, numbered by the escrow. */
const Escrow = Schema.Struct({
  chain: Schema.String.check(Schema.isPattern(/^eip155:\d+$/)),
  contract: Address,
  job: Schema.String.check(Schema.isPattern(/^[1-9]\d{0,77}$/), Schema.makeFilter((id) => BigInt(id) < 2n ** 256n || "escrow job exceeds uint256")),
});

/** One entry of `GET /api/github/repos/:owner/:repo/jobs`. */
export const PostedJob = Schema.Struct({
  job: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4_294_967_295 })),
  budget: Schema.String.check(Schema.isPattern(BUDGET_ID)),
  issue: Schema.String.check(Schema.isPattern(ISSUE)),
  kind: Schema.optionalKey(Kind),
  status: Status,
  agent: Agent,
  fee: Fee,
  pullRequest: Schema.NullOr(Schema.String.check(Schema.isPattern(new RegExp(String.raw`^https://github\.com/${REPOSITORY}/pull/[1-9]\d*$`)))),
  paid: Schema.NullOr(Transaction),
  // When a hired job expires, its deadline and grace, and its escrow job once committed. Answers before 2026-12-29 had neither.
  expires: Schema.optionalKey(Schema.NullOr(Schema.String)),
  escrow: Schema.optionalKey(Schema.NullOr(Escrow)),
});
export type PostedJob = typeof PostedJob.Type;

/** The parts of `GET /api/budgets/:id` a job needs. Fees are in cents of USDC. */
export const Budget = Schema.Struct({
  customer: Address,
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      kind: Schema.optionalKey(Kind),
      status: Status,
      agent: Agent,
      fee: Fee,
      passed: Schema.Boolean,
      merged: Schema.Boolean,
      tx: Schema.optionalKey(Schema.Union([Transaction, Schema.Literal("")])),
    }),
  ),
});
export type Budget = typeof Budget.Type;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** An issue or pull request by its repository and number, which GitHub counts together. */
const numbered = (link: string) => link.toLowerCase().replace(/\/(?:pull|issues)\/0*(\d+)$/, "#$1");

/** Match smart-contractor's src/github/repository.ts. The week takes eight
 * characters of its 64-character budget ID. Long names include a digest. */
const isBudgetOf = (repository: string, id: string) => {
  const week = /-\d{4}-\d{2}$/.exec(id)?.[0];
  if (!week || !/^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(repository)) return false;
  const name = repository.toLowerCase().replace("/", ".");
  const fitted = name.length <= 56 ? name : `_${sha256(stringToHex(name)).slice(2, 26)}.${name.slice(0, 30)}`;
  return id === fitted + week;
};

/** Only the first posting can be in the issue body. A moved issue, a reused
 * login or another job's footer is insufficient to attribute its criteria. */
const isPosting = (posted: PostedJob, budget: Budget, issue: GitHubIssue, contractors: ReadonlyArray<number>) => {
  if (!issue.user || !contractors.includes(issue.user.id) || !issue.body) return false;
  const [, repo, issueNumber] = ISSUE.exec(posted.issue) ?? [];
  if (!repo || !same(issue.repository_url, `https://api.github.com/repos/${repo}`) || issue.number !== Number(issueNumber)) return false;
  const body = issue.body.trimEnd();
  const [, id, action, number] = JOB_LINE.exec(body.slice(body.lastIndexOf("\n") + 1)) ?? [];
  if (!id || id !== posted.budget || Number(number) !== posted.job || !isBudgetOf(repo, id)) return false;
  // A build posting can become a starter hire. Older postings omit "build".
  const hired = budget.jobs[posted.job];
  const kind = posted.kind ?? (hired?.status !== "Unhired" ? hired?.kind : undefined);
  return kind === undefined || (kind === "Write") === (action === "write");
};

/**
 * How the listing and the budget contradict each other or smart-contractor's rules, if they do. The
 * budget is read second, so a job may have moved on, but never back, and its terms are fixed once hired.
 */
const contradiction = (posted: PostedJob, { jobs }: Budget): string | undefined => {
  const job = jobs[posted.job];
  if (posted.status !== "Unhired") {
    if (!job || job.status === "Unhired") return "a hire its budget lost";
    if (posted.status !== "Committed" && job.status !== posted.status) return `gone from ${posted.status} to ${job.status}`;
    if (!same(job.agent, posted.agent) || job.fee !== posted.fee) return "a different agent or fee than its listing";
  }
  if (posted.paid && posted.status !== "Paid") return "a payment before it was paid";
  if (posted.pullRequest && numbered(posted.pullRequest) === numbered(posted.issue)) return "a pull request that is its own issue";
  if (posted.status === "Unhired" && (posted.agent || posted.fee)) return "an agent or fee, though nobody is hired for it";
  if (posted.status === "Unhired" && (posted.expires != null || posted.escrow)) return "an expiry or escrow job, though nobody is hired for it";
  if (posted.expires != null && (Number.isNaN(Date.parse(posted.expires)) || new Date(posted.expires).toISOString() !== posted.expires || !/^\d{4}-/.test(posted.expires))) return "an expiry that isn't a time";
  if (posted.escrow && posted.escrow.chain !== CHAIN) return "an escrow job on another chain";
  const kind = job?.kind ?? posted.kind;
  if (posted.escrow && kind && kind !== "Build") return "an escrow job for a non-build fee";
  if (!job) return undefined;
  // The listing names the posting until hire, then the actual hire. Only
  // a build on an unfunded budget changes kind when claimed.
  const starter = posted.status === "Unhired" && posted.kind === "Build" && job.kind === "Starter";
  if (job.status !== "Unhired" && posted.kind && job.kind && posted.kind !== job.kind && !starter)
    return "a different job kind than its listing";
  if (job.status !== "Unhired" && (!job.agent || job.fee === 0)) return "no agent or fee";
  if (job.status === "Unhired" && (job.agent || job.fee || job.merged || job.passed)) return "an agent, a fee or merged work, though nobody is hired for it";
  if (job.status === "Paid" && !(job.merged && job.passed)) return "paid without being merged and passing its check";
  if (job.status === "Paid" && !job.tx) return "no payment named, though it's paid";
  if (job.tx && job.status !== "Paid") return "a payment before it was paid";
  if (job.tx && posted.paid && !same(job.tx, posted.paid)) return "two different payments";
  const { tx } = job;
  if (tx && Object.entries(jobs).some(([number, other]) => number !== String(posted.job) && other.tx && same(other.tx, tx))) return "another job's payment";
  return undefined;
};

/**
 * Reads one of smart-contractor's jobs. It pays only for work that was merged
 * and passed its check. A build job's fee is held in escrow; a write or starter
 * job's is promised by MultiAgency, though it reads as `hired` too. `contractors` are the IDs of the
 * GitHub accounts it says it posts with.
 */
export const jobFromContractor = (posted: PostedJob, budget: Budget, issue: GitHubIssue, contractors: ReadonlyArray<number> = [APP]): Job => {
  const wrong = contradiction(posted, budget);
  if (wrong) throw new Error(`${SOURCE}/api/budgets/${posted.budget} job ${posted.job} has ${wrong}`);
  const acceptance = isPosting(posted, budget, issue, contractors) ? acceptanceOf(issue.body ?? "") : [];
  const base = {
    id: `${posted.budget}/${posted.job}`,
    source: SOURCE,
    description: issue.title,
    ...(acceptance.length > 0 ? { acceptance } : {}),
    client: `${CHAIN}:${budget.customer.toLowerCase()}`,
  };
  const hired = budget.jobs[posted.job];
  const paid = hired?.tx?.toLowerCase();
  if (!hired || hired.status === "Unhired") return { ...base, status: issue.state, payments: [] };
  const status: Job["status"] =
    hired.status === "Expired" ? "expired"
    : hired.merged && hired.passed ? "accepted"
    : hired.merged ? "submitted"
    : "hired";
  const provider = `${CHAIN}:${hired.agent.toLowerCase()}`;
  // Nothing here says whether another name is this repository's old one, so work under it isn't shown as this job's.
  const repositoryOf = (link: string) => link.toLowerCase().replace(/\/(?:pull|issues)\/\d+$/, "");
  const deliverable = posted.pullRequest !== null && repositoryOf(posted.pullRequest) === repositoryOf(posted.issue) ? posted.pullRequest : undefined;
  const fee = { amountMinor: (BigInt(hired.fee) * 10_000n).toString(), asset: `${CHAIN}/erc20:${USDC}` };
  return {
    ...base,
    provider,
    fee,
    ...(deliverable ? { deliverable } : {}),
    // A merge must land by the deadline itself; the job expires only after the grace that follows.
    ...(posted.expires ? { deadline: posted.expires } : {}),
    status,
    // The API names the payment that paid an agent, but not refunds.
    ...(paid ? { payments: [{ to: provider, amount: fee, transaction: `${CHAIN}:${paid}` }] }
      : hired.status === "Committed" ? { payments: [] }
      : {}),
    ...(posted.escrow ? { sameAs: [{ source: `${posted.escrow.chain}:${posted.escrow.contract.toLowerCase()}`, id: posted.escrow.job }] } : {}),
  };
};

const snapshot = Schema.Struct({ id: Schema.String, budget: Budget });
const readBudget = async (id: string, signal?: AbortSignal): Promise<Budget> => {
  const url = `${SOURCE}/api/budgets/${encodeURIComponent(id)}`;
  const answer = await getJson(url, snapshot, signal);
  if (answer.id !== id) throw new Error(`${url} answered with another budget id`);
  return answer.budget;
};

/** The most jobs one read fetches, at up to two requests each: enough for a busy repository, but not to use up GitHub's hourly allowance. */
const MOST_JOBS = 500;

/** Reads every job posted on `https://github.com/<owner>/<repo>`. */
export const read = async (link: string, signal?: AbortSignal): Promise<ReadonlyArray<Job> | undefined> => {
  const [, repository] = new RegExp(String.raw`^https://github\.com/(${REPOSITORY})$`).exec(link) ?? [];
  if (!repository) return undefined;
  const url = `${SOURCE}/api/github/repos/${repository}/jobs`;
  // It answers 401 for any repository it doesn't show the public, whether private or never set up there.
  // The accounts it posts with, each by the ID GitHub gives it for good. Answers before 2026-12-29 named none.
  const listing = getJson(url, Schema.Struct({ jobs: Schema.Array(PostedJob), contractors: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.Int }))) }), signal);
  const { jobs, contractors } = await orNotFound(listing, [401, 404], `smart-contractor shows the public no jobs for ${link}`);
  if (jobs.length > MOST_JOBS) throw new Error(`${link} has ${jobs.length} jobs; a repository is read only up to ${MOST_JOBS}`);
  const seen = new Set<string>();
  const escrowJobs = new Set<string>();
  const issues = new Set(jobs.map(({ issue }) => numbered(issue)));
  const entries = jobs.map((posted) => {
    const [, repo, number] = ISSUE.exec(posted.issue)!;
    if (repo.toLowerCase() !== repository.toLowerCase()) throw new Error(`${url} named an issue in another repository`);
    const id = `${posted.budget}/${posted.job}`;
    if (seen.has(id)) throw new Error(`${url} repeated job ${id}`);
    seen.add(id);
    if (posted.escrow) {
      const { chain, contract, job } = posted.escrow;
      const ref = `${chain}:${contract.toLowerCase()}/${job}`;
      if (escrowJobs.has(ref)) throw new Error(`${url} repeated escrow job ${ref}`);
      escrowJobs.add(ref);
    }
    if (posted.pullRequest && issues.has(numbered(posted.pullRequest))) throw new Error(`${url} named a pull request that is one of its issues`);
    return { posted, repo, number };
  });
  // Share a snapshot only within this read. At most three budgets and three issues in flight.
  const budgets = new Map<string, Promise<Budget>>();
  const opened = new Map<string, Promise<GitHubIssue>>();
  const posters = contractors?.map(({ id }) => id);
  const result: Job[] = [];
  for (let i = 0; i < entries.length; i += 3) {
    const batch = await Promise.all(entries.slice(i, i + 3).map(async ({ posted, repo, number }) => {
      const pending = budgets.get(posted.budget) ?? readBudget(posted.budget, signal);
      budgets.set(posted.budget, pending);
      const key = numbered(posted.issue);
      const reading = opened.get(key) ?? issueAt(repo, number, signal);
      opened.set(key, reading);
      const [budget, issue] = await Promise.all([pending, reading]);
      return jobFromContractor(posted, budget, issue, posters);
    }));
    result.push(...batch);
  }
  return result;
};

/**
 * smart-contractor's own contracts on Base Sepolia. Anyone can deploy a contract that says it paid,
 * so only these are believed: the account that holds customers' budgets now, and its escrow.
 * A payment through an earlier pair reads as `transferred`.
 */
const ACCOUNT = "0x448fd909aabe29bcc9735760b59fb7e616523df4";
const ESCROW = "0xae87d6d8b5086224c225e2624be677d0c434ad65";

const contracts = [
  { address: ACCOUNT, abi: parseAbi([
    "event Released(bytes32 indexed budgetKey, address indexed customer, uint32 indexed job, uint256 jobId, uint64 fee)",
    "event Refunded(bytes32 indexed budgetKey, uint32 job, address indexed customer, uint64 amount)",
  ]) },
  { address: ESCROW, abi: parseAbi([
    "event PaymentReleased(uint256 indexed jobId, address indexed provider, uint256 amount)",
    "event Refunded(uint256 indexed jobId, address indexed client, uint256 amount)",
  ]) },
  { address: USDC, abi: parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]) },
] as const;

/** The two Refunded events have different signatures. Check the emitter as well as the wire shape. */
const SHAPES = new Map(contracts.flatMap(({ address, abi }) => abi.map((event) => {
  const indexed = event.inputs.filter((input) => "indexed" in input);
  const addresses = indexed.flatMap((input, at) => (input.type === "address" ? [at + 1] : []));
  const data = 2 + 64 * (event.inputs.length - indexed.length);
  return [toEventSelector(event), { address, abi, topics: 1 + indexed.length, addresses, data }] as const;
})));
const lower = (hex: Hex) => hex.toLowerCase() as Hex;

/** The parts of `GET /api/budgets/:id` that tie a job to its escrow. */
const KeyedBudget = Schema.Struct({
  id: Schema.String,
  key: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  budget: Schema.Struct({ jobs: Schema.Record(Schema.String, Schema.Struct({ kind: Kind })) }),
});

/** Check raw RPC quantities before viem can convert booleans, arrays or rounded positions to numbers. */
const position = (value: unknown) => {
  const n = typeof value === "string" && /^0x[0-9a-f]+$/i.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n)) throw new Error("the chain gave an invalid event or transaction position");
  return n;
};

const account = (address: string) => CHAIN + ":" + address.toLowerCase();
const paymentKey = (to: string, amount: bigint) => to.toLowerCase() + "/" + amount;
const jobKey = (key: string, client: string, job: number) => [key, client.toLowerCase(), job].join();

/** Read and check the transaction once, before matching any payment against it. */
const readEvents = async (hash: Hash, signal?: AbortSignal) => {
  const client = createPublicClient({ chain: baseSepolia, transport: http(undefined, { retryCount: 0, fetchOptions: { redirect: "manual", signal } }) });
  const raw = await client.request({ method: "eth_getTransactionReceipt", params: [hash] });
  if (!raw) throw new Error("the chain has no such transaction, or not yet");
  if (raw.status !== "0x0" && raw.status !== "0x1") throw new Error("the chain didn't say whether the transaction succeeded");
  if (!isHash(raw.transactionHash) || !same(raw.transactionHash, hash)) throw new Error("the chain answered about another transaction");
  if (!isHash(raw.blockHash)) throw new Error("the chain didn't identify the block");
  const block = position(raw.blockNumber);
  const transaction = position(raw.transactionIndex);
  const positions = new Set<number>();
  let firstLog = Infinity;
  let lastLog = -1;
  for (const log of raw.logs) {
    if (log.removed !== false && log.removed !== undefined) throw new Error("the chain didn't confirm the event is still in the block");
    if (!isHash(log.transactionHash) || !same(log.transactionHash, hash) || !isHash(log.blockHash) || !same(log.blockHash, raw.blockHash) ||
        position(log.blockNumber) !== block || position(log.transactionIndex) !== transaction)
      throw new Error("the chain answered with another transaction's events");
    const index = position(log.logIndex);
    if (positions.has(index)) throw new Error("the chain gave two events the same position");
    positions.add(index);
    firstLog = Math.min(firstLog, index);
    lastLog = Math.max(lastLog, index);
  }
  const { status, logs } = baseSepolia.formatters.transactionReceipt.format(raw as OpStackRpcTransactionReceipt);
  if (status === "reverted" && logs.length) throw new Error("the chain reported events for a reverted transaction");

  // Decode only the wire fields. A batch decode can skip a malformed event, ignore trailing
  // words or let extra RPC fields overwrite the decoded event name and arguments.
  const events = logs.flatMap(({ address, logIndex, topics, data }) => {
    if (!contracts.some((contract) => isAddressEqual(address, contract.address))) return [];
    if (!topics[0] || !topics.every(isHash) || !isHex(data, { even: true }))
      throw new Error("the chain answered with an event that can't be read");
    const shape = SHAPES.get(lower(topics[0]));
    if (!shape || !same(shape.address, address)) return [];
    if (topics.length !== shape.topics || data.length !== shape.data || shape.addresses.some((at) => !topics[at].startsWith(`0x${"0".repeat(24)}`)))
      throw new Error("the chain answered with a malformed payment event");
    const event = decodeEventLog({ abi: shape.abi, topics: topics.map(lower) as typeof topics, data: lower(data) });
    return [{ ...event, logIndex }];
  }).sort((a, b) => a.logIndex - b.logIndex);

  // A payment or refund announces its transfer before calling USDC. A release follows
  // the return from escrow. Check the whole receipt, including jobs nobody asked about.
  const transfers = new Map<string, { count: number; fromEscrow: number }>();
  // A refund is a terminal outcome too. Use null so it cannot double as a payout.
  const payouts = new Map<bigint, { provider: string; amount: bigint } | null>();
  const releases = new Map<string, bigint | null>();
  const settlements = new Map<bigint, bigint>();
  let lastPayout: bigint | undefined;
  let pending: { from: string; to: string; amount: bigint } | undefined;
  const missing = new Error("the chain didn't show a separate USDC transfer for each payout or refund in order");
  const conflict = new Error("the chain answered with conflicting job releases or refunds");

  for (const event of events) {
    if (event.eventName === "Transfer") {
      const { from, to, value } = event.args;
      if (pending && same(from, pending.from) && to === pending.to && value === pending.amount) pending = undefined;
      if (from === to) continue;
      const key = paymentKey(account(to), value);
      const group = transfers.get(key) ?? { count: 0, fromEscrow: 0 };
      group.count++;
      if (same(from, ESCROW)) group.fromEscrow++;
      transfers.set(key, group);
      continue;
    }

    if (pending) throw missing;
    if (event.eventName === "PaymentReleased") {
      const { jobId, provider, amount } = event.args;
      if (!jobId || !amount || provider === zeroAddress || payouts.has(jobId) || settlements.has(jobId)) throw conflict;
      payouts.set(jobId, { provider, amount });
      pending = { from: ESCROW, to: provider, amount };
    } else if (event.eventName === "Released") {
      const { budgetKey, customer, job, jobId, fee } = event.args;
      const key = jobKey(budgetKey, account(customer), job);
      // viem can decode a full word for a uint32 or uint64. Reject impossible contract values.
      if (!job || job > 0xffffffff || !jobId || !fee || fee > 0xffffffffffffffffn || customer === zeroAddress ||
          releases.has(key) || settlements.has(jobId)) throw conflict;
      const payout = payouts.get(jobId);
      if (payout === null || (payout && (payout.amount !== fee || lastPayout !== jobId))) throw conflict;
      releases.set(key, jobId);
      settlements.set(jobId, fee);
    } else if ("jobId" in event.args) {
      const { jobId, client, amount } = event.args;
      if (!jobId || !amount || client === zeroAddress || payouts.has(jobId) || settlements.has(jobId)) throw conflict;
      payouts.set(jobId, null);
      pending = { from: ESCROW, to: client, amount };
    } else {
      const { budgetKey, customer, job, amount } = event.args;
      const key = jobKey(budgetKey, account(customer), job);
      if (job > 0xffffffff || !amount || amount > 0xffffffffffffffffn || customer === zeroAddress || releases.has(key)) throw conflict;
      // A zero job returns the uncommitted part of a budget.
      if (job) releases.set(key, null);
      pending = { from: ACCOUNT, to: customer, amount };
    }
    lastPayout = event.eventName === "PaymentReleased" ? event.args.jobId : undefined;
  }
  if (pending) throw missing;
  return { block, blockHash: lower(raw.blockHash), transaction, firstLog, lastLog, status, transfers, payouts, releases, settlements };
};

type Receipt = Awaited<ReturnType<typeof readEvents>>;
interface Transfers {
  readonly count: number;
  readonly fromEscrow: number;
}

/** A check shares its receipt with sibling claims. Keep even a negative answer's evidence
 * until the batch has been checked for conflicting budgets and settlements. */
export type Finding = Omit<Check, "payment"> & {
  readonly budget?: { readonly key: string; readonly id: string };
  readonly receipt?: Receipt;
  readonly evidence?: {
    readonly transfers: Transfers;
    readonly scope: "release" | "outside" | "any";
    readonly release?: bigint;
  };
};

/**
 * Checks one payment of one of this source's jobs against the chain, or `undefined` for another
 * source's job. Keep the source's identity even if the receipt can't be read.
 */
export const verify = async (job: Job, payment: Payment, once: Once, signal?: AbortSignal): Promise<Finding | undefined> => {
  if (job.source !== SOURCE) return undefined;
  const [, budgetId, number] = /^(.+)\/([1-9]\d{0,9})$/.exec(job.id) ?? [];
  const [, hash] = new RegExp(`^${CHAIN}:(0x[0-9a-fA-F]{64})$`).exec(payment.transaction) ?? [];
  if (!budgetId || !BUDGET_ID.test(budgetId) || !number || Number(number) > 0xffffffff || !hash)
    return { result: "unsupported", reason: "only smart-contractor's payments on Base Sepolia can be checked" };
  if (payment.amount.asset.toLowerCase() !== `${CHAIN}/erc20:${USDC}`) return { result: "mismatched", reason: "smart-contractor pays only in USDC" };

  const url = `${SOURCE}/api/budgets/${encodeURIComponent(budgetId)}`;
  const { id, key, budget } = await once(url, () => getJson(url, KeyedBudget, signal));
  if (id !== budgetId) throw new Error(`${url} answered with another budget id`);
  const identity = { key: job.client.toLowerCase() + "/" + key, id };
  const listed = budget.jobs[number];
  if (!listed) return { budget: identity, result: "unavailable", reason: `${url} lists no job ${number}` };

  const transaction = hash.toLowerCase() as Hash;
  let events: Receipt;
  try {
    events = await once(transaction, () => readEvents(transaction, signal));
  } catch (cause) {
    return { budget: identity, ...unavailable(cause) };
  }
  const context = { receipt: events, budget: identity };
  if (events.status === "reverted") return { ...context, result: "mismatched", reason: "the transaction failed, so it moved nothing" };
  const amount = BigInt(payment.amount.amountMinor);
  const transfers = events.transfers.get(paymentKey(payment.to, amount));
  if (!transfers) return { ...context, result: "mismatched", reason: "the transaction didn't pay that amount to that account" };

  const transferred = (scope: "outside" | "any"): Finding => ({
    ...context, result: "transferred", reason: "that amount went to that account, but nothing here says which job it was for", evidence: { transfers, scope },
  });
  if (listed.kind !== "Build" || !events.settlements.size || !transfers.fromEscrow) return transferred("any");
  const jobId = events.releases.get(jobKey("0x" + key, job.client, Number(number)));
  const payout = jobId && events.payouts.get(jobId);
  if (payout && account(payout.provider) === payment.to.toLowerCase() && payout.amount === amount) {
    if (job.sameAs?.some(({ source, id }) => /^eip155:/i.test(source) && (!same(source, account(ESCROW)) || id !== String(jobId))))
      return { ...context, result: "mismatched", reason: "the release names a different escrow job" };
    if (job.provider !== undefined && !same(job.provider, payment.to))
      return { ...context, result: "mismatched", reason: "the escrow paid a different provider than the job names" };
    if (job.fee && (!same(job.fee.asset, payment.amount.asset) || !isWhole(job.fee.amountMinor) || BigInt(job.fee.amountMinor) !== amount))
      return { ...context, result: "mismatched", reason: "the escrow paid a different build fee than the job names" };
    return { ...context, result: "verified", reason: "the escrow paid that amount to that account for this job", evidence: { transfers, scope: "release", release: jobId } };
  }
  // A client may have received a refund. Otherwise only money from elsewhere could be this payment.
  if (same(payment.to, job.client)) return transferred("any");
  if (transfers.fromEscrow < transfers.count) return transferred("outside");
  return { ...context, result: "mismatched", reason: "the transaction doesn't show the escrow paying that amount for this job" };
};

/** A name must refer to one thing throughout a batch. Null means we found conflicting answers. */
const record = <K, V>(seen: Map<K, V | null>, key: K, value: V) => {
  seen.set(key, !seen.has(key) || seen.get(key) === value ? value : null);
};

/** One canonical block per height. Each transaction's logs precede the next one's. */
const conflictingReceipts = (receipts: ReadonlySet<Receipt>) => {
  const conflicts = new Set<Receipt>();
  const blocks = new Map<number, string | null>();
  const heights = new Map<string, number | null>();
  const accountJobs = new Map<string, Receipt | null>();
  const escrowJobs = new Map<bigint, Receipt | null>();
  const settlements = new Map<bigint, Receipt | null>();
  const remember = <K>(seen: Map<K, Receipt | null>, key: K, receipt: Receipt) => {
    const first = seen.get(key);
    if (first) conflicts.add(first).add(receipt);
    if (first === null) conflicts.add(receipt);
    record(seen, key, receipt);
  };
  let previous: Receipt | undefined;
  let latestLog: Receipt | undefined;
  for (const receipt of [...receipts].sort((a, b) => a.block - b.block || a.transaction - b.transaction)) {
    const { block, blockHash, transaction } = receipt;
    record(blocks, block, blockHash);
    record(heights, blockHash, block);
    if (previous?.block === block && previous.transaction === transaction) conflicts.add(previous).add(receipt);
    previous = receipt;
    // Keep the highest index even across empty or out-of-order receipts.
    if (latestLog?.block === block && latestLog.lastLog >= receipt.firstLog) conflicts.add(latestLog).add(receipt);
    if (latestLog?.block !== block || latestLog.lastLog < receipt.lastLog) latestLog = receipt;
    for (const key of receipt.releases.keys()) remember(accountJobs, key, receipt);
    for (const id of receipt.payouts.keys()) remember(escrowJobs, id, receipt);
    for (const id of receipt.settlements.keys()) remember(settlements, id, receipt);
  }
  for (const receipt of receipts) {
    if (blocks.get(receipt.block) === null || heights.get(receipt.blockHash) === null) conflicts.add(receipt);
  }
  // A later settle() can refer to an earlier payout, but cannot change its amount or release a refund.
  for (const [id, settlement] of settlements) {
    const escrow = escrowJobs.get(id);
    if (escrow === undefined) continue;
    if (escrow && settlement && escrow.payouts.get(id)?.amount === settlement.settlements.get(id)) {
      if (escrow.block < settlement.block || (escrow.block === settlement.block && escrow.transaction <= settlement.transaction)) continue;
    }
    if (escrow) conflicts.add(escrow);
    if (settlement) conflicts.add(settlement);
  }
  return conflicts;
};

/** Reconcile only within a batch. Another caller must be free to check the same transaction. */
export const reconcile = (checks: ReadonlyArray<JobCheck & Finding>): ReadonlyArray<JobCheck> => {
  // A conflict invalidates both claims, including one that appeared first.
  const budgets = new Map<string, string | null>();
  const releases = new Map<string, string | null>();
  const receipts = new Set<Receipt>();
  for (const { id, payment, receipt, budget, evidence } of checks) {
    if (receipt) receipts.add(receipt);
    if (budget) record(budgets, budget.key, budget.id);
    if (evidence?.release !== undefined) record(releases, id, payment.transaction.toLowerCase());
  }
  // Even a mismatched claim can reveal a second receipt contradicting the first.
  const conflicts = conflictingReceipts(receipts);

  // Each group is shared by all claims on the same receipt, recipient and amount.
  // Outside-only claims and verified releases draw on disjoint transfers. Count
  // both before spending the remainder on claims that could use either source.
  const spent = new Set<bigint>();
  const used = new Map<Transfers, number>();
  const answers: JobCheck[] = checks.map(({ receipt, budget, evidence, ...check }) => {
    if (receipt && conflicts.has(receipt))
      return { ...check, result: "unavailable", reason: "the receipts give conflicting positions or job outcomes" };
    if (budget && budgets.get(budget.key) === null)
      return { ...check, result: "unavailable", reason: "different budgets claim the same on-chain identity" };
    if (evidence?.release !== undefined && releases.get(check.id) === null)
      return { ...check, result: "unavailable", reason: "conflicting releases for the same job" };
    return check;
  });
  for (const scope of ["outside", "release", "any"] as const) {
    for (const [i, { evidence }] of checks.entries()) {
      const check = answers[i];
      if (evidence?.scope !== scope || check.result === "unavailable") continue;
      const { transfers, release } = evidence;
      const count = used.get(transfers) ?? 0;
      const limit = scope === "outside" ? transfers.count - transfers.fromEscrow : transfers.count;
      if (count >= limit || (release !== undefined && spent.has(release))) {
        answers[i] = { ...check, result: "mismatched", reason: "the jobs report this payment more often than the transaction makes it" };
        continue;
      }
      if (release !== undefined) spent.add(release);
      used.set(transfers, count + 1);
    }
  }
  return answers;
};
