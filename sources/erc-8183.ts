import { type ContractFunctionReturnType, createPublicClient, decodeFunctionResult, encodeFunctionData, encodeFunctionResult, http, isAddress, parseAbi } from "viem";
import * as chains from "viem/chains";
import { NotFound } from "../src/jobs.ts";
import type { Job } from "../types/job.ts";

// As smart-contractor's escrow answers them; the standard doesn't fix these.
const abi = parseAbi([
  "function jobCounter() view returns (uint256)",
  "function paymentToken() view returns (address)",
  "function getJob(uint256) view returns ((uint256 id, address client, address provider, address evaluator, string description, uint256 budget, uint256 expiredAt, uint8 status, address hook))",
]);

/** The job fields ERC-8183 names, with `status` as its place in the standard's list, from 0. */
export interface OnChainJob {
  readonly id: bigint;
  readonly client: string;
  readonly provider: string;
  readonly evaluator: string;
  readonly description: string;
  readonly budget: bigint;
  readonly expiredAt: bigint;
  readonly status: number;
}

const ZERO = "0x0000000000000000000000000000000000000000";
const STATUS = ["open", "hired", "submitted", "accepted", "rejected", "expired"] as const;
/**
 * The most jobs one read fetches, one request each. Anyone can name a contract that claims any
 * number, and a hosted reader would make every one of those requests.
 */
const MOST_JOBS = 100n;
/** 9999-12-31T23:59:59Z, the last second a four-digit ISO 8601 year can write. */
const LAST_SECOND = 253_402_300_799n;

/** Reads a job from the contract at `contract` on `chain` (CAIP-2), which pays in the ERC-20 at `token`. */
export const jobFromErc8183 = (chain: string, contract: string, token: string, job: OnChainJob): Job => {
  const status = STATUS[job.status];
  if (!status) throw new Error(`unknown ERC-8183 status ${job.status}`);
  if (job.client === ZERO) throw new Error(`${contract} job ${job.id} has no client`);
  // Left out, it would read as the client judging the work.
  if (job.evaluator === ZERO) throw new Error(`${contract} job ${job.id} has no evaluator`);
  if (status !== "open" && status !== "rejected" && (job.provider === ZERO || job.budget === 0n))
    throw new Error(`${contract} job ${job.id} has no provider or budget for status ${status}`);
  const account = (address: string) => `${chain}:${address.toLowerCase()}`;
  return {
    id: job.id.toString(),
    source: account(contract),
    ...(job.description ? { description: job.description } : {}),
    client: account(job.client),
    ...(job.provider !== ZERO ? { provider: account(job.provider) } : {}),
    ...(account(job.evaluator) !== account(job.client) ? { evaluator: account(job.evaluator) } : {}),
    ...(job.budget > 0n ? { fee: { amountMinor: job.budget.toString(), asset: `${chain}/erc20:${token.toLowerCase()}` } } : {}),
    // Anyone may create a job with any future expiry; one past year 9999 has no deadline we can write, and zero is none set.
    ...(job.expiredAt > 0n && job.expiredAt <= LAST_SECOND ? { deadline: new Date(Number(job.expiredAt) * 1000).toISOString() } : {}),
    status,
  };
};

/** Reads every job in the contract at `eip155:<chain ID>:<address>`, or the one at `<contract>/<job ID>`. */
export const read = async (link: string, signal?: AbortSignal): Promise<ReadonlyArray<Job> | undefined> => {
  const [, chainId, rawAddress, number] = /^eip155:(\d+):(0x[0-9a-fA-F]{40})(?:\/([1-9]\d{0,77}))?$/.exec(link) ?? [];
  const address = rawAddress?.toLowerCase();
  if (!chainId || !address || !isAddress(address)) return undefined;
  // viem also lists local development nodes and some IDs shared by mainnets and testnets.
  const matches = Object.values(chains).filter(({ id }) => id === Number(chainId));
  if (!matches.length) throw new Error(`unknown chain ${chainId}`);
  const available = matches.filter((chain) => chain.rpcUrls.default.http[0].startsWith("https://"));
  const [chain] = available;
  if (!chain) throw new Error(`no public HTTPS endpoint for chain ${chainId}`);
  if (available.some((other) => !!other.testnet !== !!chain.testnet)) throw new Error(`ambiguous chain ${chainId}`);
  const client = createPublicClient({
    chain,
    // Off, or a contract could send this reader to any address it names.
    ccipRead: false,
    transport: http(undefined, { retryCount: 0, fetchOptions: { redirect: "manual", signal } }),
  });
  // viem accepts trailing words and ignores the high bytes of addresses. Each reply must
  // encode back to exactly the bytes the contract supplied.
  const query = async <Name extends typeof abi[number]["name"]>(functionName: Name, ...args: Name extends "getJob" ? [bigint] : []) => {
    try {
      const call = encodeFunctionData<typeof abi>({ abi, functionName, args });
      const { data } = await client.call({ to: address, data: call });
      if (!data) throw new Error("empty answer");
      const result = decodeFunctionResult<typeof abi>({ abi, functionName, args, data });
      if (encodeFunctionResult<typeof abi>({ abi, functionName, result }) !== data.toLowerCase()) throw new Error("invalid encoding");
      return result as ContractFunctionReturnType<typeof abi, "view", Name>;
    } catch {
      // viem's errors can contain the endpoint, request and raw reply.
      throw new Error(`${link} couldn't be read: ${functionName} failed or returned invalid data`);
    }
  };
  const token = await query("paymentToken");
  if (token === ZERO) throw new Error(`${link} has no paymentToken`);
  const count = await query("jobCounter");
  // Contracts differ on a job they don't have: some answer with an empty one, and some fail.
  if (number && BigInt(number) > count) throw new NotFound({ message: `${link} isn't one of the ${count} jobs there` });
  if (!number && count > MOST_JOBS) throw new Error(`${link} holds ${count} jobs; an escrow is read only up to ${MOST_JOBS}. Read one job at ${link}/<job ID>`);
  const [first, last] = number ? [BigInt(number), BigInt(number)] : [1n, count];
  const jobs: Job[] = [];
  for (let id = first; id <= last; id++) {
    const job = await query("getJob", id);
    if (job.id !== id) throw new Error(`${link} getJob(${id}) answered with id ${job.id}`);
    jobs.push(jobFromErc8183(`eip155:${chain.id}`, address, token, job));
  }
  return jobs;
};
