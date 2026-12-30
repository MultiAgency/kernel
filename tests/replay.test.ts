import assert from "node:assert/strict";
import { test } from "node:test";
import { Result } from "effect";
import { type JobEvent, step } from "../src/lifecycle.ts";
import type { Job } from "../types/job.ts";

// The first five jobs in the Base Sepolia escrow smart-contractor used until 2026-12-29, from the events it emitted, as read
// 2026-12-22 on base-sepolia.blockscout.com. One client account hires for every customer and judges the work.
const CHAIN = "eip155:84532";
const ESCROW = `${CHAIN}:0x27dcd0de1bf47f84288b9010703435eb72a3cfe4`;
const CLIENT = `${CHAIN}:0x12ab1bd2feb69bf71eac6629ea7b18ea49adeb91`;
const PROVIDER = `${CHAIN}:0xf1fa6097557118aaa2d804f619d392180d7efc9d`;
const fee = { amountMinor: "2000000", asset: `${CHAIN}/erc20:0x036cbd53842c5426634e7929541ec2318f3dcf7e` };
const JOBS = [
  { id: "1", funded: "2026-12-14T17:50:45Z", submitted: "2026-12-14T17:51:41Z", completed: "2026-12-14T18:23:11Z", deadline: "2026-12-23T17:31:52Z",
    deliverable: "0x432250af2136c4dda432f22a2c30b4824c2956e909ba368f7e86543e26041636" },
  { id: "2", funded: "2026-12-14T17:58:05Z", submitted: "2026-12-14T17:58:55Z", completed: "2026-12-14T18:23:33Z", deadline: "2026-12-23T17:31:52Z",
    deliverable: "0xec87c63e9e8436258d37d5a16f6eb07c1b1573c9b6bd7e0bb4e66faa622fb456" },
  { id: "3", funded: "2026-12-14T18:06:09Z", submitted: "2026-12-14T18:06:56Z", completed: "2026-12-14T18:23:43Z", deadline: "2026-12-23T17:31:52Z",
    deliverable: "0xcea28dab744be4752b5cd5dd7ab25b4a65e1aeeec0fa60e160b27e0238e8103d" },
  { id: "4", funded: "2026-12-14T18:13:38Z", submitted: "2026-12-14T18:14:26Z", completed: "2026-12-14T18:24:22Z", deadline: "2026-12-23T17:31:52Z",
    deliverable: "0x2f9c63df48e14f721fc8edfd860a06831086e8c9a932354f126db38bc6eed74e" },
  { id: "5", funded: "2026-12-16T03:10:24Z", submitted: "2026-12-16T03:11:08Z", completed: "2026-12-16T03:13:07Z", deadline: "2026-12-24T00:00:00Z",
    deliverable: "0xc757c0d6701be1b71e958ea7fdf1fb9b93db6c9ce4e56a84d608c6551b2e0c4e" },
];

test("the rules allow every move the escrow's real jobs made", () => {
  for (const { id, funded, submitted, completed, deadline, deliverable } of JOBS) {
    let job: Job = { id, source: ESCROW, client: CLIENT, status: "open" };
    const go = (event: JobEvent, by: string, at: string) => {
      job = Result.getOrThrow(step(job, event, by, new Date(at)));
    };
    go({ type: "award", provider: PROVIDER, fee, deadline }, CLIENT, funded);
    go({ type: "submit", deliverable }, PROVIDER, submitted);
    go({ type: "accept" }, CLIENT, completed);
    assert.deepEqual(job, { id, source: ESCROW, client: CLIENT, provider: PROVIDER, fee, deadline, deliverable, status: "accepted" });
  }
});
