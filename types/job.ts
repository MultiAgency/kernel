import { Schema } from "effect";

// Each rule is a `description`, not a comment, so it is published with the type.

const ACCOUNT =
  "An account: a CAIP-10 address (EVM ones in lowercase), a URL (`https://github.com/<login>`), or a NEAR account ID as NEAR Intents names it (`alice.near`, a 64-hex implicit account, `0x…` for an Ethereum key), which is always lowercase.";
const account = (rule?: string) => Schema.String.annotate({ description: rule ? `${rule} ${ACCOUNT}` : ACCOUNT });

const Money = Schema.Struct({
  amountMinor: Schema.String.annotate({ description: "A nonnegative integer string in the asset's smallest unit." }),
  asset: Schema.String.annotate({
    description:
      "A CAIP-19 asset ID for a token on another chain (`eip155:84532/erc20:0x036c…` for USDC on Base Sepolia), a NEAR Intents token ID for one held on NEAR or NEAR Intents (`nep141:wrap.near`), or an ISO 4217 code for fiat (`USD`).",
  }),
});

export const Job = Schema.Struct({
  id: Schema.String.annotate({ description: "The job's ID in its source. Only `source` and `id` together identify a record, and two sources can each have a record of the same work." }),
  source: Schema.String.annotate({ description: "The system that keeps the job's record, which needn't be a market: a CAIP-10 contract (`eip155:84532:0x…`) or a URL." }),
  description: Schema.optionalKey(Schema.String.annotate({ description: "What the source calls the work, such as an issue's title, as whoever posted it wrote it." })),
  acceptance: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "What the evaluator checks the work against, one checkable statement each, as the source gives them now. Where they can be edited after award, compare them with what was agreed. Absent when the source gives none or its list couldn't be read.",
    }),
  ),
  client: account("Who the source says the work is for. For a GitHub issue that's the repository's owner, who may not have written it."),
  provider: Schema.optionalKey(account("The provider the source records as hired, which alone doesn't show they agreed: in some sources the client names one and funds the job alone. While open it's only an invited one, and it may still be if the job was rejected or cancelled.")),
  evaluator: Schema.optionalKey(account("Who accepts or rejects the work, when not the client.")),
  fee: Schema.optionalKey(Money.annotate({ description: "What the work pays: proposed while open, and the terms the source records once hired. A rejected or cancelled job's may never have been agreed. Absent when it isn't priced or the source doesn't say." })),
  deadline: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A full ISO 8601 time with its zone, on a day that exists, from which the job can expire. No finer than a millisecond: round a finer one up. A source may ask for the work sooner. Absent when none is set, the source doesn't say, or it's past the year 9999.",
    }),
  ),
  deliverable: Schema.optionalKey(Schema.String.annotate({ description: "A digest or URI of the submitted work, once there is one." })),
  status: Schema.Literals(["open", "hired", "submitted", "accepted", "rejected", "disputed", "resolved", "cancelled", "expired", "closed"]).annotate({
    description:
      "Where the work stands, never the money. `hired` doesn't say the fee is held: some sources only promise it. Request changes moves `submitted` back to `hired`. `rejected` can also mean the client withdrew it before hiring anyone, where the source doesn't tell those apart. `closed` means only that the listing closed, not whether anyone was hired or the work was done.",
  }),
  payments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        to: account(),
        amount: Money,
        transaction: Schema.String.annotate({
          description: "A transaction as `<CAIP-2 chain>:<hash>`, or the source's own payment ID.",
        }),
      }),
    ).annotate({
      description:
        "What the source says was paid: to the provider when paid, back to the client when refunded, some to each when split. Where one account is both, `to` can't tell a payout from a refund. Empty when it reports none, though one may be on its way; absent when it doesn't say.",
    }),
  ),
  sameAs: Schema.optionalKey(
    Schema.Array(Schema.Struct({ source: Schema.String, id: Schema.String })).annotate({
      description:
        "Other records of the same work, each named by its `source` and `id`, as this source says. Nothing here checks that they agree, and they can differ by design, such as in when each lets the job expire.",
    }),
  ),
}).annotate({
  identifier: "multiagency.dev/job@1",
  description:
    "One piece of work, proposed or hired, as its source reports it: a client, a provider, a fee, a deliverable, acceptance, and the payments that follow. Its states map from NEAR Agent Market assignments and ERC-8183 jobs.",
});

export type Job = typeof Job.Type;
