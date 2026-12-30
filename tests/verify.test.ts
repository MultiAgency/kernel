import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyBatch, verifyPayments } from "../sources/index.ts";
import type { Job } from "../types/job.ts";

// smart-contractor's payment for toolkit job 1, as Base Sepolia recorded it on 2026-12-16,
// moved to the contracts it has used since 2026-12-29.
const CHAIN = "eip155:84532";
const [ACCOUNT, ESCROW, USDC] = ["0x448fd909aabe29bcc9735760b59fb7e616523df4", "0xae87d6d8b5086224c225e2624be677d0c434ad65", "0x036cbd53842c5426634e7929541ec2318f3dcf7e"];
const [CUSTOMER, WORKER] = ["0x6e9490a23b1e395eacad70281c94d37bba40934f", "0xf1fa6097557118aaa2d804f619d392180d7efc9d"];
const HASH = "0x034fb66506062671c84922bff537463f51ad3df2e69d6b932f0127f35845b2a3";
const KEY = "213a9f8471e79ec568cc5f591c770ba746dc47e9995f67a632ee89c1a9e3b2fb";
const word = (value: string | number) => `0x${(typeof value === "number" ? value.toString(16) : value.replace("0x", "")).padStart(64, "0")}`;
const FEE = 2_000_000;
const transfer = { address: USDC, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", word(ESCROW), word(WORKER)], data: word(FEE) };
const payout = { address: ESCROW, topics: ["0x21d71db5be59bb9fa133895586b7404307dd33fb93b16db09dc6f1d9d7d231b0", word(5), word(WORKER)], data: word(FEE) };
const release = { address: ACCOUNT, topics: ["0x4d91698c69758f1d51d5668ac7691236be33480848d40181a754c6825f8d23c3", `0x${KEY}`, word(CUSTOMER), word(1)], data: word(5) + word(FEE).slice(2) };

const payment = { to: `${CHAIN}:${WORKER}`, amount: { amountMinor: String(FEE), asset: `${CHAIN}/erc20:${USDC}` }, transaction: `${CHAIN}:${HASH}` };
const job: Job = { id: "agency-builder.toolkit-2026-51/1", source: "https://multiagency.services", client: `${CHAIN}:${CUSTOMER}`, provider: `${CHAIN}:${WORKER}`, status: "accepted", payments: [payment] };
const budget = { id: "agency-builder.toolkit-2026-51", key: KEY, budget: { jobs: { 1: { kind: "Build" }, 2: { kind: "Build" }, 3: { kind: "Write" } } } };

interface World {
  readonly logs?: ReadonlyArray<{ address: string; topics: ReadonlyArray<string>; data: string; [field: string]: unknown }>;
  readonly receipt?: Readonly<Record<string, unknown>>;
  readonly positionFor?: (hash: string) => { blockNumber: string; blockHash: string; transactionIndex: string };
  readonly logsFor?: (hash: string) => NonNullable<World["logs"]>;
  readonly removed?: boolean;
  readonly source?: (url: string) => Response;
  readonly chain?: (hash: string, signal?: AbortSignal | null) => Response | undefined;
}

/** The source and chain answer as `world` says, and as they really did otherwise. */
const withWorld = async <A>(jobs: readonly Job[], world: World, check: () => Promise<A>) => {
  const { logs = [payout, transfer, release], logsFor, positionFor, receipt = {}, removed = false, source, chain } = world;
  const { fetch } = globalThis;
  let requests = 0;
  globalThis.fetch = async (input, init) => {
    requests++;
    if (String(input).startsWith("https://multiagency.services/")) return source?.(String(input)) ?? Response.json(budget);
    assert.equal(init?.redirect, "manual");
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = chain?.(params[0], init.signal);
    if (reply) return reply;
    const [hash] = params;
    assert.deepEqual([method, params], ["eth_getTransactionReceipt", [hash.toLowerCase()]]);
    assert.ok(jobs.some((j) => j.payments?.some((p) => p.transaction.toLowerCase() === `${CHAIN}:${hash}`)));
    const block = hash === HASH ? 1 : 2;
    const position = positionFor?.(hash) ?? { blockHash: word(block), blockNumber: `0x${block}`, transactionIndex: "0x0" };
    const at = { ...position, transactionHash: hash };
    const result = { ...at, status: "0x1", type: "0x2", from: WORKER, to: ACCOUNT, contractAddress: null, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", logsBloom: "0x", logs: (logsFor?.(hash) ?? logs).map((log, i) => ({ ...at, logIndex: `0x${i.toString(16)}`, ...log, removed })), ...receipt };
    return Response.json({ jsonrpc: "2.0", id, result });
  };
  try {
    return { checks: await check(), requests };
  } finally {
    globalThis.fetch = fetch;
  }
};

const verify = async (over: Partial<Job> | readonly Job[] = {}, world: World = {}) => {
  const jobs: readonly Job[] = Array.isArray(over) ? over : [{ ...job, ...over }];
  const { checks, requests } = await withWorld(jobs, world, () => Array.isArray(over) ? verifyBatch(jobs) : verifyPayments(jobs[0]));
  if (Array.isArray(over)) {
    assert.deepEqual(checks.map((check) => Object.keys(check).sort()), jobs.flatMap((j) => (j.payments ?? []).map(() => ["id", "payment", "reason", "result", "source"])));
    assert.deepEqual(checks.map((check) => "id" in check && check.id), jobs.flatMap((j) => (j.payments ?? []).map(() => j.id)));
  }
  return { results: checks.map(({ result }) => result), reason: checks[0]?.reason, requests };
};
const paying = (over: Partial<typeof payment>) => ({ payments: [{ ...payment, ...over }] });

test("a payment through the current escrow is verified, for its own job, in two requests", async () => {
  assert.deepEqual(await verify(), { results: ["verified"], reason: "the escrow paid that amount to that account for this job", requests: 2 });
});

test("a verified build payout agrees with the job's reported escrow, provider and full fee", async () => {
  const source = CHAIN + ":" + ESCROW;
  for (const change of [
    { sameAs: [{ source, id: "6" }] },
    { sameAs: [{ source: CHAIN + ":" + ACCOUNT, id: "5" }] },
    { provider: CHAIN + ":" + CUSTOMER },
    { fee: { ...payment.amount, amountMinor: "3000000" } },
    { fee: { ...payment.amount, asset: "USD" } },
  ]) assert.deepEqual((await verify(change)).results, ["mismatched"], JSON.stringify(change));
  const consistent = {
    sameAs: [{ source: "https://github.com/acme/docs", id: "7" }, { source: source.toUpperCase(), id: "5" }],
    fee: { ...payment.amount, amountMinor: "0" + FEE },
    provider: payment.to.toUpperCase(),
  };
  assert.deepEqual((await verify(consistent)).results, ["verified"]);
});

test("only the signature, topics and data identify the event and its arguments", async () => {
  const logs = [payout, transfer, release].map((log) => ({ ...log, eventName: "Other", args: {} }));
  assert.deepEqual((await verify({}, { logs })).results, ["verified"]);
});

test("another job's payment is caught, even to the same worker for the same fee", async () => {
  for (const [name, over, world] of [
    ["another job in the budget", { id: "agency-builder.toolkit-2026-51/2" }, {}],
    ["another budget", {}, { source: () => Response.json({ ...budget, key: "8".repeat(64) }) }],
    ["another customer", { client: `${CHAIN}:0x${"c".repeat(40)}` }, {}],
    ["the escrow paid for another release", {}, { logs: [{ ...payout, topics: [payout.topics[0], word(4), word(WORKER)] }, transfer, release] }],
  ] as const) {
    const { results, reason } = await verify(over, world);
    assert.deepEqual([results, reason], [["mismatched"], "the transaction doesn't show the escrow paying that amount for this job"], name);
  }
});

test("a payment the transaction didn't make is caught", async () => {
  const unpaid = "the transaction didn't pay that amount to that account";
  for (const [name, why, over, world] of [
    ["more than was paid", unpaid, paying({ amount: { ...payment.amount, amountMinor: "3000000" } }), {}],
    ["someone else was paid", unpaid, paying({ to: `${CHAIN}:0x${"e".repeat(40)}` }), {}],
    ["the escrow's own event, not the token's", unpaid, {}, { logs: [{ ...transfer, address: ESCROW }] }],
    ["a made-up token's transfer", unpaid, {}, { logs: [{ ...transfer, address: `0x${"f".repeat(40)}` }] }],
    ["the worker paid itself", unpaid, {}, { logs: [{ ...transfer, topics: [transfer.topics[0], word(WORKER), word(WORKER)] }] }],
    ["nothing moved", unpaid, {}, { logs: [] }],
    ["another token", "smart-contractor pays only in USDC", paying({ amount: { ...payment.amount, asset: `${CHAIN}/erc20:0x${"f".repeat(40)}` } }), {}],
    ["it failed", "the transaction failed, so it moved nothing", {}, { logs: [], receipt: { status: "0x0" } }],
  ] as const) {
    const { results, reason } = await verify(over, world);
    assert.deepEqual([results, reason], [["mismatched"], why], name);
  }
});

test("a contract that only says it's smart-contractor's proves nothing about the job", async () => {
  const stranger = `0x${"9".repeat(40)}`;
  assert.deepEqual((await verify({}, { logs: [payout, transfer, { ...release, address: stranger }] })).results, ["transferred"]);
  assert.deepEqual((await verify({}, { logs: [{ ...payout, address: stranger }, transfer, release] })).results, ["mismatched"]);
});

test("a payment through an earlier escrow shows only that the money moved", async () => {
  const [oldAccount, oldEscrow] = ["0x12ab1bd2feb69bf71eac6629ea7b18ea49adeb91", "0x27dcd0de1bf47f84288b9010703435eb72a3cfe4"];
  const logs = [{ ...payout, address: oldEscrow }, { ...transfer, topics: [transfer.topics[0], word(oldEscrow), word(WORKER)] }, { ...release, address: oldAccount }];
  await withWorld([job], { logs }, async () => assert.equal((await verifyPayments(job))[0].result, "transferred"));
});

test("money that moved once isn't evidence for two payments, and money that moved twice is", async () => {
  const direct = { ...transfer, topics: [transfer.topics[0], word(CUSTOMER), word(WORKER)] };
  const twice = { payments: [payment, { ...payment, to: payment.to.toUpperCase().replace("X", "x"), amount: { ...payment.amount, amountMinor: `0${FEE}` } }] };
  assert.deepEqual(await verify(twice, { logs: [direct] }), { results: ["transferred", "mismatched"], reason: "that amount went to that account, but nothing here says which job it was for", requests: 2 });
  assert.deepEqual((await verify(twice, { logs: [direct, direct] })).results, ["transferred", "transferred"]);
  assert.deepEqual((await verify({ payments: [payment, payment, payment] }, { logs: [direct, direct] })).results, ["transferred", "transferred", "mismatched"]);
  // Every report is judged on one answer from the source and one from the chain, even from a source that would change its mind.
  let asked = 0;
  const source = () => Response.json({ ...budget, budget: { jobs: { 1: { kind: asked++ ? "Write" : "Build" } } } });
  assert.deepEqual(await verify({ payments: [payment, payment] }, { source }), { results: ["verified", "mismatched"], reason: "the escrow paid that amount to that account for this job", requests: 2 });
});

test("each transaction is asked about once, and a failure affects only its own payments", async () => {
  const again = { ...payment, transaction: `${CHAIN}:0x${HASH.slice(2).toUpperCase()}` };
  const other = { ...payment, transaction: `${CHAIN}:${word(9)}` };
  const chain = (hash: string) => hash === word(9) ? new Response("", { status: 503 }) : undefined;
  const { results, requests } = await verify({ payments: [other, payment, again, other] }, { chain });
  assert.deepEqual(results, ["unavailable", "verified", "mismatched", "unavailable"]);
  assert.equal(requests, 3);
});

test("interrupting one batch leaves a concurrent check of the same payment independent", async () => {
  const controller = new AbortController();
  const world: World = {
    chain: (_, signal) => {
      controller.abort();
      signal?.throwIfAborted();
      return undefined;
    },
  };
  const { checks, requests } = await withWorld([job], world, () =>
    Promise.all([verifyBatch([job, job], controller.signal), verifyPayments(job)]));
  assert.deepEqual(checks.map((batch) => batch.map(({ result }) => result)), [["unavailable", "unavailable"], ["verified"]]);
  assert.equal(requests, 4);
});

test("one job's fee is released once", async () => {
  const again = { ...payment, transaction: `${CHAIN}:0x${HASH.slice(2).toUpperCase()}` };
  assert.deepEqual((await verify({ payments: [payment, again] })).results, ["verified", "mismatched"]);
  // The escrow paid the worker the same again in it, but released this job's fee once.
  assert.deepEqual((await verify({ payments: [payment, again] }, { logs: [payout, transfer, release, transfer] })).results, ["verified", "mismatched"]);
});

test("two different transactions cannot both release this job's fee", async () => {
  const other = { ...payment, transaction: `${CHAIN}:${word(9)}` };
  for (const payments of [[payment, other], [other, payment]]) {
    const { results, requests } = await verify({ payments });
    assert.deepEqual(results, ["unavailable", "unavailable"]);
    assert.equal(requests, 3);
    assert.deepEqual((await verify({ payments }, { logs: [transfer] })).results, ["transferred", "transferred"]);
  }
});

test("a receipt can't name two payees for one escrow job or release one job twice", async () => {
  const back = { ...payment, to: job.client };
  const refund = { ...transfer, topics: [transfer.topics[0], word(ESCROW), word(CUSTOMER)] };
  for (const id of [5, 6]) {
    const second = { ...payout, topics: [payout.topics[0], word(id), word(CUSTOMER)] };
    const logs = [payout, transfer, release, second, refund];
    if (id === 6) logs.push({ ...release, data: word(id) + word(FEE).slice(2) });
    for (const payments of [[payment, back], [back, payment]])
      assert.deepEqual((await verify({ payments }, { logs })).results, ["unavailable", "unavailable"]);
    assert.deepEqual((await verify({}, { logs })).results, ["unavailable"]);
  }
});

test("two jobs paid together have separate escrow jobs, even for the same fee and worker", async () => {
  const other = { ...release, topics: [...release.topics.slice(0, 3), word(2)] };
  const second = { ...other, data: word(6) + word(FEE).slice(2) };
  const another = { ...payout, topics: [payout.topics[0], word(6), word(WORKER)] };
  const logs = [payout, transfer, release, another];
  for (const id of [job.id, `${budget.id}/2`]) {
    assert.deepEqual((await verify({ id }, { logs: [...logs, transfer, second] })).results, ["verified"]);
    assert.deepEqual((await verify({ id }, { logs: [...logs, transfer, other] })).results, ["unavailable"]);
    assert.deepEqual((await verify({ id }, { logs: [...logs, second] })).results, ["unavailable"]);
    assert.deepEqual((await verify({ id }, { logs: [transfer, ...logs, second] })).results, ["unavailable"]);
    assert.deepEqual((await verify({ id }, { logs: [payout, another, transfer, transfer, release, second] })).results, ["unavailable"]);
  }
  // Even without the second job's release, one transfer cannot cover both payouts.
  assert.deepEqual((await verify({ id: `${budget.id}/2` }, { logs })).results, ["unavailable"]);
});

test("the escrow announces the payout, the token moves, then the account releases the fee, in log order", async () => {
  for (const logs of [
    [transfer, payout, release], [transfer, release, payout], [release, transfer, payout],
    [release, payout, transfer], [payout, release, transfer], [transfer, payout, release, transfer],
  ])
    assert.deepEqual((await verify({}, { logs })).results, ["unavailable"]);
  const ordered = [payout, transfer, release].map((log, i) => ({ ...log, logIndex: `0x${(i + 15).toString(16)}` }));
  assert.deepEqual((await verify({}, { logs: ordered.reverse() })).results, ["verified"]);
  assert.deepEqual((await verify({}, { logs: [transfer, payout, transfer, release] })).results, ["verified"]);
});

test("the escrow must finish each payout before the next, even when only one worker reports it", async () => {
  const another = { ...payout, topics: [payout.topics[0], word(6), word(CUSTOMER)] };
  const paid = { ...transfer, topics: [transfer.topics[0], word(ESCROW), word(CUSTOMER)] };
  const second = { ...release, topics: [...release.topics.slice(0, 3), word(2)], data: word(6) + word(FEE).slice(2) };
  for (const logs of [
    [payout, transfer, another, paid, second, release],
    [payout, another, transfer, release, paid, second],
    [payout, transfer, release, paid, another, second],
    [payout, transfer, release, another, second],
  ]) assert.deepEqual((await verify({}, { logs })).results, ["unavailable"]);
  const logs = [payout, transfer, release, another, paid, second];
  assert.deepEqual((await verify({}, { logs })).results, ["verified"]);
  const secondJob = { id: `${budget.id}/2`, ...paying({ to: job.client }) };
  assert.deepEqual((await verify({ ...secondJob, provider: job.client }, { logs })).results, ["verified"]);
  assert.deepEqual((await verify(secondJob, { logs })).results, ["mismatched"]);
});

test("the receipt and each log must identify a real position before decoding", async () => {
  for (const fields of [
    { transactionHash: undefined }, { blockHash: undefined }, { blockNumber: undefined }, { transactionIndex: undefined },
    { transactionHash: [HASH] }, { blockHash: [word(1)] }, { blockNumber: true }, { blockNumber: null },
    { transactionIndex: " " }, { transactionIndex: null }, { transactionIndex: "0x20000000000000" },
  ]) {
    const logs = [payout, transfer, release].map((log) => ({ ...log, ...fields }));
    for (const world of [{ receipt: fields }, { logs: [payout, logs[1], release] }, { receipt: fields, logs }])
      assert.deepEqual((await verify({}, world)).results, ["unavailable"], JSON.stringify(fields));
  }
  for (const receipt of [{ status: ["0x1"] }, { l1Fee: "0xZZ" }, { depositNonce: "0xQ" }, { l1GasUsed: "broken" }])
    assert.deepEqual((await verify({}, { receipt })).results, ["unavailable"], JSON.stringify(receipt));
});

test("a matching payment cannot make an impossible contract event valid", async () => {
  for (const fee of [0n, 1n << 64n]) {
    const data = word(fee.toString(16));
    const logs = [{ ...payout, data }, { ...transfer, data }, { ...release, data: word(5) + data.slice(2) }];
    const report = paying({ amount: { ...payment.amount, amountMinor: String(fee) } });
    assert.deepEqual((await verify(report, { logs })).results, ["unavailable"]);
  }
  for (const number of [0, 2 ** 32])
    assert.deepEqual((await verify({}, { logs: [payout, transfer, { ...release, topics: [...release.topics.slice(0, 3), word(number)] }] })).results, ["unavailable"]);
  for (const logs of [
    [{ ...payout, topics: [payout.topics[0], word(0), word(WORKER)] }, transfer, release],
    [payout, transfer, { ...release, data: word(0) + word(FEE).slice(2) }],
    [{ ...payout, topics: [payout.topics[0], word(5), word(0)] }, transfer, release],
    [{ ...payout, data: word(0) }, transfer, release],
  ]) assert.deepEqual((await verify({}, { logs })).results, ["unavailable"]);
});

test("each event needs a distinct, exact position in the block before it can count", async () => {
  for (const logIndex of [undefined, null, true, 1, ["0x1"], "0xZZ", "-1", "0.5", "1e400", "0x20000000000000"]) {
    const logs = [payout, { ...transfer, logIndex }, release];
    assert.deepEqual((await verify({}, { logs })).results, ["unavailable"], String(logIndex));
  }
  const repeated = [payout, { ...transfer, logIndex: "0x00" }, release];
  assert.deepEqual((await verify({}, { logs: repeated })).results, ["unavailable"]);
  const logs = [transfer, { ...transfer, logIndex: "0xZZ" }];
  assert.deepEqual((await verify({ payments: [payment, payment] }, { logs })).results, ["unavailable", "unavailable"]);
});

test("an honest source isn't accused over spelling, a split, or contracts not known here", async () => {
  const checksummed = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
  assert.deepEqual((await verify(paying({ amount: { ...payment.amount, asset: `${CHAIN}/erc20:${checksummed}` } }))).results, ["verified"]);
  const split = [payment, { ...payment, to: `${CHAIN}:${CUSTOMER}` }];
  assert.deepEqual((await verify({ source: "https://market.near.ai", payments: split })).results, ["unsupported", "unsupported"]);
  // A new account and escrow, paying as the old ones did.
  const [account, escrow] = [`0x${"7".repeat(40)}`, `0x${"8".repeat(40)}`];
  const logs = [{ ...payout, address: escrow }, { ...transfer, topics: [transfer.topics[0], word(escrow), word(WORKER)] }, { ...release, address: account }];
  assert.deepEqual((await verify({}, { logs })).results, ["transferred"]);
  // Another token moved in the same transaction, in a shape these events don't have.
  const token = { address: `0x${"9".repeat(40)}`, topics: [...transfer.topics, word(7)], data: "0x" };
  assert.deepEqual((await verify({}, { logs: [token, payout, transfer, release] })).results, ["verified"]);
});

test("each event counts only from the contract that emits it", async () => {
  assert.deepEqual((await verify({}, { logs: [payout, transfer, { ...release, address: ESCROW }] })).results, ["transferred"]);
  assert.deepEqual((await verify({}, { logs: [{ ...payout, address: ACCOUNT }, transfer, release] })).results, ["mismatched"]);
});

test("a job's release is found among others, and a split reads the same in either order", async () => {
  const other = { ...release, topics: [...release.topics.slice(0, 3), word(2)], data: word(6) + word(FEE).slice(2) };
  assert.deepEqual((await verify({}, { logs: [other, payout, transfer, release] })).results, ["verified"]);
  const back = { ...payment, to: `${CHAIN}:${CUSTOMER}` };
  const logs = [payout, transfer, release, { ...transfer, topics: [transfer.topics[0], word(ESCROW), word(CUSTOMER)] }];
  assert.deepEqual((await verify({ payments: [payment, back] }, { logs })).results, ["verified", "transferred"]);
  assert.deepEqual((await verify({ payments: [back, payment] }, { logs })).results, ["transferred", "verified"]);
});

test("another job's release beside money from elsewhere isn't proof against this payment", async () => {
  // An escrow not known here pays this job in the transaction where the known one pays the worker the same for another.
  const other = { ...release, topics: [...release.topics.slice(0, 3), word(2)] };
  const elsewhere = { ...transfer, topics: [transfer.topics[0], word(`0x${"8".repeat(40)}`), word(WORKER)] };
  const ordered = [payout, transfer, other, elsewhere].map((log, i) => ({ ...log, logIndex: "0x" + i }));
  for (const logs of [ordered, [...ordered].reverse()])
    assert.deepEqual((await verify({}, { logs })).results, ["transferred"]);
  const twice = { payments: [payment, payment] };
  assert.deepEqual((await verify(twice, { logs: [payout, transfer, other, elsewhere] })).results, ["transferred", "mismatched"]);
  assert.deepEqual((await verify(twice, { logs: [elsewhere, payout, transfer, other, elsewhere] })).results, ["transferred", "transferred"]);
});

test("money from outside the escrow known here is neither this job's nor proof against it", async () => {
  for (const from of [CUSTOMER, `0x${"8".repeat(40)}`])
    assert.deepEqual((await verify({}, { logs: [{ ...transfer, topics: [transfer.topics[0], word(from), word(WORKER)] }] })).results, ["transferred"]);
});

test("hex reads the same in either case", async () => {
  const upper = (hex: string) => `0x${hex.slice(2).toUpperCase()}`;
  const logs = [payout, transfer, release].map((log) => ({ ...log, topics: log.topics.map(upper), data: upper(log.data), transactionHash: upper(HASH) }));
  assert.deepEqual((await verify({}, { logs })).results, ["verified"]);
  assert.deepEqual((await verify({ ...paying({ to: `${CHAIN}:${upper(WORKER)}` }), client: `${CHAIN}:${upper(CUSTOMER)}` })).results, ["verified"]);
});

test("a client who did the work isn't accused over a refund beside another job's release", async () => {
  const self = { client: `${CHAIN}:${WORKER}` };
  assert.deepEqual((await verify(self, { logs: [payout, transfer, release] })).results, ["transferred"]);
  assert.deepEqual((await verify({ client: `${CHAIN}:0x${WORKER.slice(2).toUpperCase()}` }, { logs: [payout, transfer, release] })).results, ["transferred"]);
  const own = { ...release, topics: [release.topics[0], release.topics[1], word(WORKER), release.topics[3]] };
  assert.deepEqual((await verify(self, { logs: [payout, transfer, own] })).results, ["verified"]);
});

test("a refund isn't judged by another job's release in the same transaction", async () => {
  const refund = { ...transfer, topics: [transfer.topics[0], word(ESCROW), word(CUSTOMER)] };
  assert.deepEqual((await verify(paying({ to: `${CHAIN}:${CUSTOMER}` }), { logs: [refund, payout, transfer, release] })).results, ["transferred"]);
});

test("money that moved isn't said to be for this job unless the chain says so", async () => {
  const write = { id: "agency-builder.toolkit-2026-51/3" };
  const direct = { logs: [{ ...transfer, topics: [transfer.topics[0], word(CUSTOMER), word(WORKER)] }] };
  assert.deepEqual(await verify(write, direct), { results: ["transferred"], reason: "that amount went to that account, but nothing here says which job it was for", requests: 2 });
  // A build job's release in the same transaction isn't about the write job, for or against.
  assert.deepEqual((await verify(write)).results, ["transferred"]);
  assert.deepEqual((await verify(write, { logs: [] })).results, ["mismatched"]);
});

test("a check that can't finish says so, and never that the payment wasn't made", async () => {
  const rpc = (body: object) => () => Response.json({ jsonrpc: "2.0", id: 1, ...body });
  for (const [name, world] of [
    ["the source is down", { source: () => new Response("", { status: 503 }) }],
    ["the source changed its answer", { source: () => Response.json({ ...budget, key: undefined }) }],
    ["the source answered for another budget", { source: () => Response.json({ ...budget, id: "other" }) }],
    ["the source's budget doesn't list the job", { source: () => Response.json({ ...budget, budget: { jobs: {} } }) }],
    ["the chain is down", { chain: () => new Response("", { status: 503 }) }],
    ["the chain answered about another transaction", { receipt: { transactionHash: word(9) } }],
    ["an event is another transaction's", { logs: [payout, { ...transfer, transactionHash: word(9) }, release] }],
    ["an event is another block's", { logs: [payout, transfer, { ...release, blockHash: word(9) }] }],
    ["an event is at another height", { logs: [payout, { ...transfer, blockNumber: "0x2" }, release] }],
    ["an event is at another place in the block", { logs: [payout, { ...transfer, transactionIndex: "0x1" }, release] }],
    ["an event has more data than it should", { logs: [payout, { ...transfer, data: `${transfer.data}00` }, release] }],
    ["an event has more topics than it should", { logs: [payout, { ...transfer, topics: [...transfer.topics, word(1)] }, release] }],
    ["an event has no signature", { logs: [payout, { ...transfer, topics: ["0x", ...transfer.topics.slice(1)] }, release] }],
    ["the chain named no block", { logs: [], receipt: { blockHash: null } }],
    ["the transfer can't be read", { logs: [payout, { ...transfer, data: "0x" }, release] }],
    ["the payout can't be read", { logs: [{ ...payout, data: "0x" }, transfer, release] }],
    ["the release can't be read", { logs: [payout, transfer, { ...release, topics: release.topics.slice(0, 3) }] }],
    ["the transfer's amount isn't hex", { logs: [payout, { ...transfer, data: `xx${transfer.data.slice(2)}` }, release] }],
    ["the transfer's recipient has more than an address in it", { logs: [payout, { ...transfer, topics: [transfer.topics[0], transfer.topics[1], `0x${"1".repeat(24)}${WORKER.slice(2)}`] }, release] }],
    ["the transfer's sender has more than an address in it", { logs: [payout, { ...transfer, topics: [transfer.topics[0], `0x${"1".repeat(24)}${ESCROW.slice(2)}`, transfer.topics[2]] }, release] }],
    ["the release's customer has more than an address in it", { logs: [payout, transfer, { ...release, topics: [release.topics[0], release.topics[1], `0x${"1".repeat(24)}${CUSTOMER.slice(2)}`, release.topics[3]] }] }],
    ["the block's hash is too short", { logs: [payout, transfer, release].map((log) => ({ ...log, blockHash: "0x01" })), receipt: { blockHash: "0x01" } }],
    ["the payout's provider has more than an address in it", { logs: [{ ...payout, topics: [payout.topics[0], payout.topics[1], `0x${"1".repeat(24)}${WORKER.slice(2)}`] }, transfer, release] }],
    ["the block has no hash", { logs: [payout, transfer, release].map((log) => ({ ...log, blockHash: "?" })), receipt: { blockHash: "?" } }],
    ["the release names a job number too large to be one", { logs: [payout, transfer, { ...release, topics: [...release.topics.slice(0, 3), `0x${"f".repeat(64)}`] }] }],
    ["the chain answered about another transaction, events and all", { logs: [payout, transfer, release].map((log) => ({ ...log, transactionHash: word(9) })), receipt: { transactionHash: word(9) } }],
    ["two events share a place in the block", { logs: [payout, transfer, release].map((log) => ({ ...log, logIndex: "0x0" })) }],
    ["one transfer is listed twice", { logs: [{ ...transfer, topics: [transfer.topics[0], word(CUSTOMER), word(WORKER)], logIndex: "0x3" }, { ...transfer, topics: [transfer.topics[0], word(CUSTOMER), word(WORKER)], logIndex: "0x3" }] }],
    ["the chain gave a status nobody knows", { receipt: { status: "0x2" } }],
    ["the chain undid it", { removed: true }],
    ["the chain hasn't seen it", { chain: rpc({ result: null }) }],
  ] as const) assert.deepEqual((await verify({}, world)).results, ["unavailable"], name);
});

test("what can't be checked is unsupported, without asking anyone where that's already clear", async () => {
  const elsewhere = { result: ["unsupported"], requests: 0 };
  for (const over of [{ id: "../1" }, { id: "./1" }, { source: "https://market.near.ai" }, paying({ transaction: "a payment ID" }), paying({ transaction: `eip155:1:${HASH}` })]) {
    const { results, requests } = await verify(over);
    assert.deepEqual({ result: results, requests }, elsewhere);
  }
  for (const payments of [[], undefined]) assert.deepEqual((await verify({ payments })).results, []);
});

test("an amount that isn't a whole number is never checked, even one BigInt would read as the amount paid", async () => {
  for (const amountMinor of [`0x${FEE.toString(16)}`, ` ${FEE} `, `${FEE}.0`, "2e6", `-${FEE}`, ""]) {
    const { results, requests } = await verify(paying({ amount: { ...payment.amount, amountMinor } }));
    assert.deepEqual({ results, requests }, { results: ["unsupported"], requests: 0 }, JSON.stringify(amountMinor));
  }
  // A job needn't have come from `Jobs`, so its amount needn't be text at all.
  for (const amountMinor of [Number(FEE), [String(FEE)], { toString: null }, null] as unknown as string[]) {
    const { results, requests } = await verify(paying({ amount: { ...payment.amount, amountMinor } }));
    assert.deepEqual({ results, requests }, { results: ["unsupported"], requests: 0 }, JSON.stringify(amountMinor));
  }
});

test("a payout cannot be refunded on either contract, even when only the payout is reported", async () => {
  const refund = (id: number) => ({
    address: ESCROW,
    topics: ["0x7ca5472b7ea78c2c0141c5a12ee6d170cf4ce8ed06be3d22c8252ddfc7a6a2c4", word(id), word(ACCOUNT)],
    data: word(FEE),
  });
  const returned = (number: number) => ({
    address: ACCOUNT,
    topics: ["0x5062b777a0f512f095be0b2e1133f8184a1c7a7a93358f03efa77e30429acd3e", word(KEY), word(CUSTOMER)],
    data: word(number) + word(FEE).slice(2),
  });
  const toAccount = { ...transfer, topics: [transfer.topics[0], word(ESCROW), word(ACCOUNT)] };
  const toCustomer = { ...transfer, topics: [transfer.topics[0], word(ACCOUNT), word(CUSTOMER)] };
  const paid = [payout, transfer, release];
  for (const back of [[refund(5), toAccount], [returned(1), toCustomer]]) {
    for (const logs of [[...paid, ...back], [...back, ...paid]])
      assert.deepEqual((await verify({}, { logs })).results, ["unavailable"]);
  }
  const backPayment = { ...payment, transaction: `${CHAIN}:${word(7)}`, to: job.client };
  for (const back of [[refund(5), toAccount], [returned(1), toCustomer]]) {
    const logsFor = (hash: string) => hash === HASH ? paid : back;
    for (const payments of [[payment, backPayment], [backPayment, payment]])
      assert.deepEqual((await verify({ payments }, { logsFor })).results, ["unavailable", "unavailable"]);
  }
  const separate = (hash: string) => hash === HASH ? paid : [returned(2), toCustomer];
  assert.deepEqual((await verify({ payments: [payment, backPayment] }, { logsFor: separate })).results, ["verified", "transferred"]);
  // A refund cannot interrupt the call that releases a different job's fee.
  const interrupted = [payout, transfer, refund(6), toAccount, release];
  assert.deepEqual((await verify({}, { logs: interrupted })).results, ["unavailable"]);
  for (const back of [[refund(6), toAccount, returned(2), toCustomer], [returned(0), toCustomer]]) {
    const payments = [payment, { ...payment, to: job.client }];
    assert.deepEqual((await verify({ payments }, { logs: [...paid, ...back] })).results, ["verified", "transferred"]);
  }
});

test("every escrow payout needs its own transfer, including unreported recipients and amounts", async () => {
  const other = { ...payout, topics: [payout.topics[0], word(6), word(CUSTOMER)] };
  const next = { ...other, topics: [payout.topics[0], word(7), word(CUSTOMER)] };
  const sent = { ...transfer, topics: [transfer.topics[0], word(ESCROW), word(CUSTOMER)] };
  for (const extra of [[other], [other, sent, next], [other, { ...sent, data: word(1) }], [sent, other]]) {
    for (const logs of [[payout, transfer, release, ...extra], [...extra, payout, transfer, release]])
      assert.deepEqual((await verify({}, { logs })).results, ["unavailable"]);
  }
  assert.deepEqual((await verify({}, { logs: [payout, transfer, release, other, sent, next, sent] })).results, ["verified"]);
});

test("even an empty receipt needs a complete identity", async () => {
  for (const field of ["transactionIndex", "transactionHash", "blockNumber", "blockHash", "status", "logs"]) {
    for (const value of [undefined, null, false, ""]) {
      const { results } = await verify({}, { logs: [], receipt: { [field]: value } });
      assert.deepEqual(results, ["unavailable"], field);
    }
  }
});

test("contradictory receipts cannot establish even a negative result", async () => {
  for (const logs of [
    [payout, release],
    [payout, { ...transfer, address: ESCROW }, release],
    [payout, { ...transfer, address: `0x${"f".repeat(40)}` }, release],
    [payout, { ...transfer, topics: [transfer.topics[0], word(WORKER), word(WORKER)] }, release],
    [payout, { ...transfer, topics: [transfer.topics[0], word(CUSTOMER), word(WORKER)] }, release],
    [{ ...payout, topics: [payout.topics[0], word(5), word(CUSTOMER)] }, transfer, release],
    [payout, transfer, { ...release, data: word(5) + word(FEE - 1).slice(2) }],
    [{ ...payout, data: word(1) }, transfer, release],
  ]) assert.deepEqual((await verify({}, { logs })).results, ["unavailable"]);
  assert.deepEqual((await verify({}, { receipt: { status: "0x0" } })).results, ["unavailable"]);
  // Complete evidence of a different payee or fee is a mismatch.
  const toCustomer = (log: typeof transfer) => ({ ...log, topics: [log.topics[0], log.topics[1], word(CUSTOMER)] });
  for (const logs of [
    [toCustomer(payout), toCustomer(transfer), release],
    [{ ...payout, data: word(1) }, { ...transfer, data: word(1) }, { ...release, data: word(5) + word(1).slice(2) }],
  ]) assert.deepEqual((await verify({}, { logs })).results, ["mismatched"]);
});

test("a batch counts each transfer once across budgets and reserves releases before unbound claims", async () => {
  const otherId = "agency-builder.toolkit-2026-52";
  const otherKey = "8".repeat(64);
  const again = { ...payment, transaction: `${CHAIN}:0x${HASH.slice(2).toUpperCase()}`, amount: { ...payment.amount, amountMinor: "0" + FEE } };
  const other = { ...job, id: otherId + "/1", payments: [again] };
  const source = (url: string) => Response.json(url.endsWith(otherId) ? { ...budget, id: otherId, key: otherKey } : budget);
  const alias = (url: string) => Response.json(url.endsWith(otherId) ? { ...budget, id: otherId } : budget);
  const direct = { ...transfer, topics: [transfer.topics[0], word(ACCOUNT), word(WORKER)] };
  const second = { ...release, topics: [release.topics[0], word(otherKey), ...release.topics.slice(2)], data: word(6) + word(FEE).slice(2) };
  const both = [payout, transfer, release, { ...payout, topics: [payout.topics[0], word(6), word(WORKER)] }, transfer, second];
  for (const jobs of [[job, other], [other, job]]) {
    const aliased = await verify(jobs, { source: alias });
    assert.deepEqual(aliased.results, ["unavailable", "unavailable"]);
    assert.equal(aliased.requests, 3);
    const distinct = await verify(jobs, { source, logs: both });
    assert.deepEqual(distinct.results, ["verified", "verified"]);
    assert.equal(distinct.requests, 3);
    assert.deepEqual((await verify(jobs, { source, logs: [direct] })).results, ["transferred", "mismatched"]);
    assert.deepEqual((await verify(jobs, { source, logs: [direct, direct] })).results, ["transferred", "transferred"]);
    const mixed = jobs.map((j) => j === other ? { ...j, id: otherId + "/3" } : j);
    for (const extra of [[], [direct]]) {
      const { results } = await verify(mixed, { source, logs: [payout, transfer, release, ...extra] });
      assert.deepEqual(results, jobs.map((j) => j === job ? "verified" : extra.length ? "transferred" : "mismatched"));
    }
    const outside = await verify(jobs, { source, logs: [payout, transfer, release, direct] });
    assert.deepEqual(outside.results, jobs.map((j) => j === job ? "verified" : "transferred"));
  }
  assert.deepEqual((await verify([job, job], { logs: [payout, transfer, release, transfer] })).results, ["verified", "mismatched"]);
  assert.deepEqual((await verify([job])).results, ["verified"]);
});

test("a settlement cannot reuse another job's escrow ID, even in a different transaction", async () => {
  const later = { ...payment, transaction: `${CHAIN}:${word(7)}` };
  const second = { ...release, topics: [...release.topics.slice(0, 3), word(2)] };
  const distinct = { ...second, data: word(6) + word(FEE).slice(2) };
  const direct = { ...transfer, topics: [transfer.topics[0], word(CUSTOMER), word(WORKER)] };
  for (const payments of [[payment, later], [later, payment]]) {
    const check = async (first: typeof transfer[], settled: typeof transfer) =>
      (await verify({ payments }, { logsFor: (hash) => hash === HASH ? first : [direct, settled] })).results;
    assert.deepEqual(await check([payout, transfer, release], second), ["unavailable", "unavailable"]);
    assert.deepEqual(await check([payout, transfer, release], distinct), payments.map((p) => p === payment ? "verified" : "transferred"));
    // A later settlement on its own cannot tie either transfer to the job.
    assert.deepEqual(await check([payout, transfer], release), ["transferred", "transferred"]);
    const premature = await verify({ payments }, {
      logsFor: (hash) => hash === HASH ? [direct, release] : [payout, transfer],
    });
    assert.deepEqual(premature.results, ["unavailable", "unavailable"]);
    for (const payoutFirst of [true, false]) {
      const sameBlock = await verify({ payments }, {
        positionFor: (hash) => ({ blockNumber: "0x1", blockHash: word(1), transactionIndex: (hash === HASH) === payoutFirst ? "0x0" : "0x1" }),
        logsFor: (hash) => (hash === HASH ? [payout, transfer] : [direct, release]).map((log, i) =>
          ({ ...log, logIndex: "0x" + ((hash === HASH) === payoutFirst ? i : i + 2) })),
      });
      assert.deepEqual(sameBlock.results, payoutFirst ? ["transferred", "transferred"] : ["unavailable", "unavailable"]);
    }
    assert.deepEqual(await check([payout, transfer], { ...release, data: word(5) + word(FEE - 1).slice(2) }), ["unavailable", "unavailable"]);
  }
});

test("two budget IDs claiming the same customer and key conflict even if one amount is wrong", async () => {
  const id = "agency-builder.toolkit-2026-52";
  const other = { ...job, id: id + "/1", ...paying({ amount: { ...payment.amount, amountMinor: "1" } }) };
  const source = (url: string) => Response.json(url.endsWith(id) ? { ...budget, id } : budget);
  for (const jobs of [[job, other], [other, job]])
    assert.deepEqual((await verify(jobs, { source })).results, ["unavailable", "unavailable"]);
});

test("a missing receipt cannot hide conflicting budget identities or discredit an unrelated payment", async () => {
  const id = "agency-builder.toolkit-2026-52";
  const other = { ...job, id: id + "/1", ...paying({ transaction: `${CHAIN}:${word(7)}` }) };
  const chain = (hash: string) => hash === word(7) ? new Response("", { status: 503 }) : undefined;
  for (const jobs of [[job, other], [other, job]]) {
    for (const key of [KEY, word(8).slice(2)]) {
      const source = (url: string) => Response.json(url.endsWith(id) ? { ...budget, id, key } : budget);
      const { results, requests } = await verify(jobs, { source, chain });
      assert.equal(requests, 4);
      assert.deepEqual(results, jobs.map((j) => j === job && key !== KEY ? "verified" : "unavailable"));
    }
  }
});

test("different transactions cannot occupy the same block position or reuse a log", async () => {
  const other = { ...payment, transaction: `${CHAIN}:${word(9)}` };
  const first = { blockNumber: "0x1", blockHash: word(1), transactionIndex: "0x0" };
  const next = { ...first, transactionIndex: "0x1" };
  for (const payments of [[payment, other], [other, payment]]) {
    const check = async (second: typeof first, logIndex = "0x1") => (await verify({ payments }, {
      positionFor: (hash) => hash === HASH ? first : second,
      logsFor: (hash) => hash === HASH ? [transfer] : [{ ...transfer, logIndex }],
    })).results;
    assert.deepEqual(await check(next), ["transferred", "transferred"]);
    assert.deepEqual(await check({ ...next, transactionIndex: "0x00" }), ["unavailable", "unavailable"]);
    assert.deepEqual(await check(next, "0x00"), ["unavailable", "unavailable"]);
    assert.deepEqual(await check({ ...next, blockHash: word(2) }), ["unavailable", "unavailable"]);
    assert.deepEqual(await check({ ...next, blockNumber: "0x2" }), ["unavailable", "unavailable"]);
  }
});

test("a block's log positions must follow its transaction order, even when claims arrive in reverse", async () => {
  const other = { ...payment, transaction: `${CHAIN}:${word(9)}` };
  for (const payments of [[payment, other], [other, payment]]) {
    const check = async (indices: number[]) => (await verify({ payments }, {
      positionFor: (hash) => ({ blockNumber: "0x1", blockHash: word(1), transactionIndex: hash === HASH ? "0x1" : "0x3" }),
      logsFor: (hash) => (hash === HASH ? [4, 3] : indices).map((index) => ({ ...transfer, logIndex: "0x" + index })),
    })).results;
    assert.deepEqual(await check([6, 5]), ["transferred", "transferred"]);
    assert.deepEqual(await check([1, 2]), ["unavailable", "unavailable"]);
    assert.deepEqual(await check([6, 2]), ["unavailable", "unavailable"]);
  }
});
