# Agency kernel

The agency kernel reads work from the systems that already keep it (GitHub issues,
smart-contractor and ERC-8183 escrows) into one proposed record, `multiagency.dev/job@1`. A record
says as much as its source knows: who was hired, for what fee, what was delivered, where the work
stands and what was paid. A job's `source` is that system, whether or not it's a market: an issue
tracker, an escrow contract, a marketplace or an agency's app. Payments a source reports can be
checked against the chain, so far only smart-contractor's.

It's meant as the counterpart, for services, of the
[commerce kernel](https://github.com/everything-project/everything-market/blob/main/WHITEPAPER.md#4-the-commerce-kernel)
proposed for everything.market, which sells goods. A service is a promise of work, so its record
needs what a good's doesn't: a provider, an agreed fee, a deliverable, and acceptance. The two
aren't connected yet: commerce lists an item as `physical` or `digital`, so it can't list a
service, and a sale doesn't open a job.

## What a job record tells you

Here is one piece of work, read from two of the systems that record it:

| | The GitHub issue | smart-contractor's job |
|---|---|---|
| Link | `https://github.com/agency-builder/toolkit/issues/1` | `https://github.com/agency-builder/toolkit` |
| Status | `closed` | `accepted` |
| Provider | | `eip155:84532:0xf1fa…fc9d` |
| Fee | | 2 testnet USDC |
| Deliverable | | pull request 2 |
| Payments | | 2 testnet USDC to the provider, verified on-chain |

GitHub can say the issue is closed. It can't say whether anyone was hired, whether the work was
accepted or what was paid. smart-contractor, the agency app that hired for it, can, and the chain
confirms the payment. Both read into the same record, so an app that lists work from many sources
can show them side by side.

**Choose the link by the question you're asking.** The issue link tells you whether the issue is
open. The repository link tells you who was hired, whether the work was accepted and what was
paid. Use the source and job ID together to identify a record. A record's `sameAs` names other
records of the same work, by their source and ID, where its source knows them. They can differ,
and nothing here makes them agree.

What a record doesn't establish:

- **It's a proposal.** `job@1` isn't in a registry, so its name isn't reserved, and every hired
  job read so far is smart-contractor's.
- **Everything here is on testnet.** The payments are testnet USDC, on Base Sepolia.
- **`hired` doesn't mean the fee is held.** smart-contractor can show a hire before its escrow is
  funded, and some of its fees are only promised.
- **`hired` doesn't mean the provider agreed.** In an ERC-8183 escrow the client names the
  provider, sets the fee and funds the job alone. The provider and fee are what the source records.
- **`accepted` doesn't mean paid.** A job's payments are what its source reports, until
  `npm run verify` checks them on-chain.

[Not proven yet](#not-proven-yet) lists the rest.

## Try it

It needs Node 22.19 or newer. The payments it shows are in testnet USDC, on Base Sepolia.

```sh
npm ci
npm run demo                 # the same program both ways, on real jobs
npm test && npm run typecheck

npm run read -- https://github.com/agency-builder/toolkit    # its smart-contractor jobs
npm run read -- https://github.com/agency-builder/toolkit/issues/1  # the issue on its own
npm run read -- eip155:84532:0x27dcd0de1BF47f84288b9010703435eB72A3Cfe4/5  # its job in the ERC-8183 escrow used then

npm run verify -- https://github.com/agency-builder/toolkit  # its payments, checked on-chain

npm run serve                                 # Jobs, at http://127.0.0.1:4183
npm run read -- https://github.com/agency-builder/toolkit http://127.0.0.1:4183
```

`npm run --silent read -- <link>` prints a JSON array on success. A failed read writes the error
name and reason to standard error and exits with a nonzero status. The demo needs network access
and exits unsuccessfully if either source returns no jobs or the local and remote answers differ.

## The record

`types/job.ts` says who asked, who does the work, for what fee, judged against which
acceptance criteria, where it stands, and what was paid.

**Status is about the work; payments are about the money.** An accepted job may not be paid
yet. A payment to the provider is a payout, one to the client is a refund, and a split is one
to each. When one account is both, the record can't say which it was.

| `job@1` | NEAR Agent Market assignment | ERC-8183 job |
|---|---|---|
| open | | Open |
| hired | in progress | Funded |
| submitted | submitted | Submitted |
| accepted | accepted | Completed |
| rejected | | Rejected, or withdrawn while Open |
| disputed | disputed | |
| resolved | dispute resolved | |
| cancelled | cancelled, by the buyer | |
| expired | cancelled, after the delivery window lapses | Expired |
| closed | | |

Amounts are nonnegative integer strings in the asset's smallest unit, so none loses precision, as
NEAR Intents writes them too. An asset is a CAIP-19 ID for a token on another chain, a NEAR
Intents token ID such as `nep141:wrap.near` for one held on NEAR or NEAR Intents, or an ISO 4217
code for fiat, so a fee says which chain's token it is, not just "USDC". How to write a payment
made through NEAR Intents isn't settled here, since no reader has met one.

EVM addresses are lowercase, so an EVM account reads the same from every source. A GitHub account
is its profile's URL, spelled as GitHub spells it however the link was typed, so it can't be
mistaken for an account elsewhere. A NEAR account is its account ID, as
[NEAR Intents](https://docs.near-intents.org/integration/verifier-contract/account-abstraction)
names it: `alice.near`, or for a key from another chain an account derived from it, such as
`0x…` for an Ethereum key. That's a different account from the key's `eip155:` address, since a
balance on NEAR Intents isn't on that chain. `step` treats an EVM address or a GitHub account as
the same in any letter case, as their owners do, and every other account only as written.

It's a plain Effect Schema: code that uses it needs only that file and `effect`. Each field's rules
are its `description`, so they're published with the type, not only written here.

## The sources

Each file in `sources/` reads one source, and only reads: hiring and money stay there. Each
checks every answer against the fields it uses, so a source that changes its answers fails,
naming the address and the field, rather than reading as the nearest thing it knows. To add a
source, add a file and list it in `sources/index.ts`.

- **[smart-contractor](https://github.com/MultiAgency/smart-contractor)**, on Base Sepolia:
  MultiAgency's own example app, built with vibestack, an agency that hires agents for a
  repository's issues and pays for what's merged. A job is accepted once it's merged and its check
  passed. Its API says when a hired job expires, the deadline plus its grace period, and that
  reads as `deadline`; a merge must still land by the deadline itself. It also names a build job's
  job in its escrow, which reads as `sameAs`. Both records allow three days of grace, but the
  escrow's start at the budget period's end if that comes before the deadline, so its record can
  expire sooner. It doesn't share open pull requests or refunds. A pull request under another
  repository's name is left out, and jobs posted before a repository was renamed can make its
  whole read fail. A job gets `acceptance` only from its original issue, opened by a contractor
  account identified by GitHub account ID. Logins can change hands. The last nonblank line must
  name the job and a budget belonging to that repository. The posting must also match the job
  kind when known. A build posting can become a starter hire. Later postings in comments
  contribute no criteria.
  Build fees are paid through escrow, and a hire can show here before its escrow is funded; write
  and starter fees are only promised. All read as `hired`. The API names the transaction that
  paid, not the amount or the payee, so those are the recorded fee and the hired agent. Records that
  contradict each other, such as a paid job that failed its check, fail.
- **[ERC-8183](https://eips.ethereum.org/EIPS/eip-8183)** escrows that answer as
  smart-contractor's does. `<contract>/<job ID>` reads one job, and `<contract>` alone reads them
  all, up to 100. Anyone can add jobs to an escrow, so a link you mean to keep should name its job.
  The reader uses viem's public HTTPS endpoints. It refuses a chain ID when both a public mainnet
  and a public testnet use it. A job its client withdrew while Open reads as `rejected`, since
  `getJob` can't tell that from refused work. A job whose expiry is past year 9999 reads with no
  deadline. The reader checks that each answer encodes back to the same bytes. It refuses
  malformed address padding and extra data. A build job is in both systems, so count it from
  one. In the escrow its client is MultiAgency's account, which hires and approves for every
  customer; only smart-contractor's own record names the customer.
- **GitHub** issues, with `acceptance` from the list under an "Acceptance" heading, read by
  `src/acceptance.ts`. That's a careful guess at what people write, so check the issue itself
  before judging work by it. The reader uses Markdown list boundaries to keep wrapped lines
  and nested qualifications with their item. Headings in fenced examples, raw HTML blocks
  and nested lists cannot start an acceptance section.
  An item starting with indented code, or containing a fence, a heading, a rule or an "Out of scope"
  note, makes the entire list unsafe to extract. So does a line that could either qualify an
  item or head a new section. Missing `acceptance` can therefore mean the list couldn't be read.
  Both readers see the issue as it reads today, so an edit after hiring shows as if it had
  always been there.

## Checking a payment

Use `verifyPayments(job)` for one job or `verifyBatch(jobs)` to reconcile a set of jobs together.
Both are in `sources/index.ts`. The CLI uses one batch for the whole read and prints each check
with its source and job ID. Separate calls are independent. Only smart-contractor's payments
can be checked so far. The service doesn't offer verification yet.

| Result | Meaning |
|---|---|
| verified | The transaction paid that amount, in that token, to that account, for this job |
| transferred | That amount went to that account, but nothing here says which job it was for |
| mismatched | The transaction shows something else, such as another job's payment |
| unavailable | The check couldn't finish, which says nothing about the payment |
| unsupported | There's no way to check this payment here |

One worker can do many jobs for the same fee. For a payment to be `verified`, the escrow must
name the worker and amount, USDC must record the transfer from escrow, and smart-contractor's
account must release the fee for this job, in that order in one transaction. If the record names
a provider, a build fee or an escrow job, the payout must agree with each of them. The reader checks
the three contract addresses, and believes only the account and escrow smart-contractor uses
now: a payment through an earlier pair can reach only `transferred`. Each payout or refund must have its own USDC transfer, including
those the source didn't report. A job cannot be both paid and refunded. A later settlement
must agree with the original payout. It cannot on its own establish what a transfer paid for.

A batch counts each transfer once. It reserves transfers for specific releases and other
restricted claims first. Equally supported claims count in input order, with excess claims
marked `mismatched`. Unreadable or conflicting evidence is `unavailable`. Two transactions
cannot release one job. Two budgets claiming the same customer's on-chain key conflict even
when one receipt is missing. Receipts must agree on the block and use distinct transaction
and log positions. Log positions must follow transaction order.
The CLI exits unsuccessfully for a failed read or a mismatch. Check the JSON for unavailable
and unsupported payments even when it exits successfully.

Verification makes at most one API request per budget and one Base Sepolia request per
transaction in the batch. It relies on smart-contractor for the budget key and on one public
endpoint for the latest chain state, which can still change. Direct write and starter fees
can reach only `transferred`.

## The moves

These rules are a proposal too, and no source is bound by them. `step` in `src/lifecycle.ts` makes
one move, or says why it's refused. It holds no money, and trusts the caller on two things: who is
asking, and that the provider agreed to the award's fee and deadline, which may differ from what
was posted. `Jobs` doesn't use `step`, since it only reads.

The rules follow one idea: the client and provider set the terms, the evaluator only judges,
and where `step` can't tell what was agreed, it refuses rather than guesses.

| Move | From | To | Who |
|---|---|---|---|
| award | open | hired | client |
| submit | hired | submitted | provider, before the deadline |
| request changes | submitted | hired | evaluator, with a deadline no earlier than the last; only the client may set a later one |
| accept | submitted | accepted | evaluator |
| reject | hired, submitted | rejected | evaluator |
| cancel | open | cancelled | client |
| expire | hired, submitted | expired | anyone, at or after the deadline |

The evaluator is the judge, and it's the client unless the job names someone else. Nobody
judges their own work, even on a job read in with its provider as its evaluator.
Once someone is hired, only the evaluator can end the job early, so a provider who wants
protection from the client should want a separate one. A separate evaluator can send work back
but can't push the deadline later, so it can't keep the client's job from expiring. That cuts
both ways: work sent back near the deadline may leave the provider too little time to resubmit.
A job with no deadline can never expire, so there a separate evaluator sending work back may set
any first deadline, however far off.

An award needs a provider, a positive fee with an asset, and a future deadline. A submission
needs a nonblank deliverable. A deadline is a full ISO 8601 time with its zone, on a day that
exists, and no finer than a millisecond; a source's reader should round a finer one up. A job
read in with an unreadable deadline can't be submitted, sent back or expired.

If the evaluator stays silent past the deadline, the job can expire and the provider goes
unpaid, even for work delivered on time. ERC-8183 works this way; NEAR Agent Market pays the
provider instead.

Sources don't all follow these rules. NEAR Agent Market lets the buyer cancel after an award
until the agent starts, and accepts the work itself when the buyer stays silent.
smart-contractor's escrow takes a submission after the deadline, and refuses a completion
at or after its expiry.

## The service

`Jobs` is an ordinary Effect service. An app can run it in its own process or use one running
somewhere else, and only the layer it provides changes:

```ts
const program = Effect.gen(function* () {
  const { read } = yield* Jobs;
  return yield* read("https://github.com/agency-builder/toolkit");
});

Effect.provide(program, fromSources);   // reads the sources here
Effect.provide(program, remote(url));   // asks a service that does
```

Nothing about `job@1` depends on how it's served. This part is a small example of using a service
that runs elsewhere as if it were local, with its contract checked first. everything.dev is
building that for plugins, in
[every-remote and every-plugin](https://github.com/everything-project/everything-dev/blob/main/docs/adr/0072-building-blocks-three-packages.md).
This uses neither package, nor everything-dev, and `Jobs` isn't a plugin, so it's an example
beside that work, not a replacement for it. The part that connects is `src/remote.ts`.

- **The contract is checked first.** The service publishes its contract, as OpenAPI, at
  `/openapi.json`. An app asks nothing of a service that answers on another route or query, or
  with another major version of the job, and fails with `ContractMismatch`. The response must
  reference a local object schema named `multiagency.dev_job_1` directly. A missing definition
  or an alias fails the check. Individual job fields are checked when the answer arrives.
  Within a major, a newer service may add optional fields, as
  [plan 113](https://github.com/everything-project/everything-dev/blob/main/docs/plans/113-schema-artifacts.md)
  lets a minor version do, reword descriptions, or add optional query parameters, and older apps
  keep working. That holds for apps using `remote`, which drops a field it doesn't know; the
  published schema itself allows no extra fields, so a client generated from it would refuse one.
  A new status needs a new major, since an older app would refuse it. Use the service's final
  origin, since the client refuses redirects.
- **Answers are checked as they arrive.** An app drops the fields it doesn't know and checks every
  one it does, so a job with a missing field, an unknown status or an amount that isn't a whole
  number is refused. The contract doesn't hold that last check, so each end makes it. The service is
  stricter about what it sends: never a field that isn't in its own `job@1`. An error the app
  doesn't know counts as the service's failure.
- **Errors keep their type.** `LinkNotRecognised`, `NotFound` and `SourceUnavailable` are answers
  about the link; `ServiceUnavailable` means the service itself failed, and doesn't say how. Each
  can be caught by name.

Anything that speaks HTTP can ask too: `GET /jobs?link=<job link>` answers with JSON. A request
without exactly one `link` gets a 400 with an empty body, a fault in the service a 500 with an
empty body, and a caller over the limit a 429 in plain text. The published contract describes
only the answers that carry JSON.

It only reads. Hiring, accepting and paying stay where each job is recorded, so there's no second
record to disagree with theirs. An app is given the service's address; it doesn't look one up in a
registry.

### Hosting it

The service is a Cloudflare Worker, `src/worker.ts`, and `npm run serve` runs that Worker on your
machine. It isn't hosted anywhere yet. To host it, on a Cloudflare account you're signed in to:

```sh
npx wrangler deploy
npx wrangler secret put GITHUB_TOKEN
```

- **GitHub needs a token.** Without one it answers 60 requests an hour from one address, which a
  Worker shares with others. Use a token that can read public repositories and nothing else, since
  anyone can ask this service about any issue the token can read. To use one locally, put
  `GITHUB_TOKEN=…` in `.dev.vars` for the service, or in the environment for `npm run read`.
- **Each address gets about 30 requests a minute**, set in `wrangler.jsonc`. Cloudflare counts them
  separately in each of its locations, so it slows down a heavy caller but isn't an exact limit.
- **Each read makes requests of its own.** [Cloudflare's default limits](https://developers.cloudflare.com/workers/platform/limits/#subrequests)
  are 50 per incoming request on the free plan and 10,000 on a paid one. A smart-contractor read
  costs one request for the listing, one per distinct budget and one per distinct issue.
  It reads up to three jobs at a time. On the free plan, 48 jobs sharing one budget or 24 jobs
  with separate budgets fit if there are no redirects, and if they finish in the plan's 10 ms of
  processor time, which hasn't been tried. A repository with more than 500 jobs is refused. One
  escrow job costs three requests. A whole escrow costs two plus one per job, read one at a time,
  so up to 48 on the free plan. If it claims more than 100 jobs, the reader stops before fetching
  any of them.

## Not proven yet

- Only accepted, expired, open and closed jobs have been read live, and only payouts, not refunds
  or splits.
- No live payment reads `verified` yet. smart-contractor moved to new contracts on 2026-12-29, and
  nothing has been paid through them. The nine payments two of its repositories reported on
  2026-12-30 all read `transferred`. `verified` and the mismatches are tested only with altered
  copies of one real payment.
- NEAR Agent Market is mapped from its docs, not from a live job.
- `step` allows every move made by the first five jobs in smart-contractor's previous escrow
  (`tests/replay.test.ts`), but all five went straight from hired to accepted. Changes,
  rejection and expiry are tested only with made-up jobs. Disputes have statuses but no moves.
- smart-contractor's `deadline` and `sameAs` have been read live only on jobs already accepted or
  expired. One still hired is read only in tests.
- The service has only run on one machine, in Cloudflare's local runtime, with the app beside it.
