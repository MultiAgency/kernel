import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Exit, Fiber, Layer, Result, SchemaRepresentation } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { fromSources, fromReaders } from "../sources/index.ts";
import { CONTRACT_PATH, contractDocument } from "../src/api.ts";
import { Jobs, LinkNotRecognised, SourceUnavailable, NotFound, ServiceUnavailable } from "../src/jobs.ts";
import { remote } from "../src/remote.ts";
import { service } from "../src/service.ts";
import worker from "../src/worker.ts";
import { Job } from "../types/job.ts";

const job: Job = { id: "1", source: "https://github.com/acme/site", client: "https://github.com/acme", status: "open", acceptance: ["It builds."], sameAs: [{ source: "eip155:1:0xe", id: "7" }] };

const answers = Layer.succeed(Jobs, {
  read: (link) =>
    link === "job" ? Effect.succeed([job])
    : link === "down" ? Effect.fail(new SourceUnavailable({ message: "answered 503" }))
    : link === "missing" ? Effect.fail(new NotFound({ message: "no such issue" }))
    : link === "malformed" ? Effect.succeed([{ ...job, status: "done" } as unknown as Job])
    : link === "unexpected" ? Effect.succeed([{ ...job, privateNote: "a secret" }])
    : link === "bug" ? Effect.die(new Error("a secret in a stack trace"))
    : Effect.fail(new LinkNotRecognised({ message: `not ${link}` })),
});

/** Reads `link` with `remote`, from a service at the other end of `fetch` that answers with `answer`. */
const through = (answer: (request: Request) => Promise<Response>, link: string, signal?: AbortSignal) =>
  Effect.runPromise(
    Effect.flatMap(Jobs, ({ read }) => read(link)).pipe(
      Effect.provide(remote("https://jobs.example")),
      Effect.provideService(FetchHttpClient.Fetch, (input, init) => answer(new Request(input, init))),
      Effect.result,
    ),
    { signal },
  );

const ask = (link: string) => through(service(answers), link);
const failure = async (link: string) => {
  const answer = await ask(link);
  assert.ok(Result.isFailure(answer), `${link} was answered`);
  return answer.failure;
};

/** Asks for a job from a service that publishes `document` and sends `jobs`, whatever its contract says. */
const connect = async (document: string, jobs?: unknown) => {
  const asked: string[] = [];
  const answer = await through(async (request) => {
    const { pathname } = new URL(request.url);
    asked.push(pathname);
    return pathname === CONTRACT_PATH ? new Response(document) : Response.json(jobs);
  }, "job");
  return { asked, answer, failure: Result.isFailure(answer) ? answer.failure._tag : undefined };
};

test("a job reads the same through the service", async () => {
  assert.deepEqual(await ask("job"), Result.succeed([job]));
  // A service is asked at the root of its origin, whatever path its address was given with.
  const asked: string[] = [];
  const answer = await Effect.runPromise(
    Effect.flatMap(Jobs, ({ read }) => read("job")).pipe(
      Effect.provide(remote("https://jobs.example/some/page")),
      Effect.provideService(FetchHttpClient.Fetch, (input, init) => (asked.push(new URL(new Request(input, init).url).pathname), service(answers)(new Request(input, init)))),
    ),
  );
  assert.deepEqual([answer, asked], [[job], [CONTRACT_PATH, "/jobs"]]);
});

test("a caller with plain HTTP gets a status and JSON it can act on", async () => {
  const get = async (link: string) => {
    const response = await service(answers)(new Request(`https://jobs.example/jobs?link=${link}`));
    return [response.status, response.status === 500 ? await response.text() : await response.json()];
  };
  assert.deepEqual(await get("job"), [200, [job]]);
  assert.deepEqual(await get("nonsense"), [400, { _tag: "LinkNotRecognised", message: "not nonsense" }]);
  assert.deepEqual(await get("down"), [502, { _tag: "SourceUnavailable", message: "answered 503" }]);
  assert.deepEqual(await get("missing"), [404, { _tag: "NotFound", message: "no such issue" }]);
  assert.deepEqual(await get("bug"), [500, ""]);
  // A `Jobs` that is itself an app of another service can fail as one, which is this service's failure too.
  const behind = service(Layer.succeed(Jobs, { read: () => Effect.fail(new ServiceUnavailable({ message: "a secret address" })) }));
  const failed = await behind(new Request("https://jobs.example/jobs?link=job"));
  assert.deepEqual([failed.status, await failed.text()], [500, ""]);
  for (const query of ["", "?link=a&link=b"]) assert.equal((await service(answers)(new Request(`https://jobs.example/jobs${query}`))).status, 400, query);
});

test("a refusal arrives as the error it was, with its message", async () => {
  assert.deepEqual(await failure("nonsense"), new LinkNotRecognised({ message: "not nonsense" }));
  assert.deepEqual(await failure("missing"), new NotFound({ message: "no such issue" }));
  assert.deepEqual(await failure("down"), new SourceUnavailable({ message: "answered 503" }));
});

test("a failure inside the service is the service's, and doesn't say what it was", async () => {
  for (const link of ["bug", "malformed", "unexpected"]) {
    const { _tag, message } = await failure(link);
    assert.equal(_tag, "ServiceUnavailable");
    assert.doesNotMatch(message, /secret/);
  }
});

const JOB = "multiagency.dev_job_1";

test("the response must name a real job schema before the app sends the link", async () => {
  for (const schema of [undefined, null, {}, { type: "string" }, { $ref: "#/components/schemas/" + JOB }, { $ref: "#/components/schemas/job_2" }]) {
    const doc = JSON.parse(contractDocument);
    doc.components.schemas.job_2 = doc.components.schemas[JOB];
    doc.components.schemas[JOB] = schema;
    const { asked, failure } = await connect(JSON.stringify(doc), [job]);
    assert.equal(failure, "ContractMismatch", JSON.stringify(schema) ?? "missing job schema");
    assert.deepEqual(asked, [CONTRACT_PATH]);
  }
});

test("job@1's statuses and references are fixed, since changing either needs a new major version", () => {
  assert.deepEqual(Job.fields.status.literals, ["open", "hired", "submitted", "accepted", "rejected", "disputed", "resolved", "cancelled", "expired", "closed"]);
  const { sameAs } = JSON.parse(contractDocument).components.schemas[JOB].properties;
  assert.deepEqual([sameAs.items.properties, sameAs.items.required], [{ source: { type: "string" }, id: { type: "string" } }, ["source", "id"]]);
});

test("a service on another route, or answering with another major version of the job, is refused before it's asked anything", async () => {
  for (const [name, document] of [
    ["job@2", contractDocument.replaceAll(JOB, "multiagency.dev_job_2")],
    ["another path", contractDocument.replace('"/jobs"', '"/v2/jobs"')],
    ["another query", contractDocument.replace('"name":"link"', '"name":"url"')],
    ["an optional query", contractDocument.replace('"required":true', '"required":false')],
    ["a query of another type", contractDocument.replace('"schema":{"type":"string"},"required":true', '"schema":{"type":"integer"},"required":true')],
    ["another query for the whole path", contractDocument.replace('"/jobs":{', '"/jobs":{"parameters":[{"name":"key","in":"query","schema":{"type":"string"},"required":true}],')],
    ["another required query", contractDocument.replace('"parameters":[', '"parameters":[{"name":"key","in":"query","schema":{"type":"string"},"required":true},')],
    ["a query the method makes optional", contractDocument.replace('"/jobs":{', '"/jobs":{"parameters":[{"name":"link","in":"query","schema":{"type":"string"},"required":true}],').replace('"required":true}],"security"', '"required":false}],"security"')],
    ["another required query, shared", contractDocument.replace('"parameters":[', '"parameters":[{"$ref":"#/components/parameters/Key"},').replace('"components":{', '"components":{"parameters":{"Key":{"name":"key","in":"query","schema":{"type":"string"},"required":true}},')],
    ["a shared query that isn't there", contractDocument.replace('"parameters":[', '"parameters":[{"$ref":"#/components/parameters/Key"},')],
    ["a query of another type, shared", contractDocument.replace('"schema":{"type":"string"},"required":true', '"schema":{"$ref":"#/components/schemas/Link"},"required":true').replace('"schemas":{', '"schemas":{"Link":{"type":"integer"},')],
    // The app asks at the service's origin, so a contract that puts the route elsewhere describes another one.
    ["a route under another base", contractDocument.replace('"paths":', '"servers":[{"url":"/current"}],"paths":')],
    ["a route under another base, for the path", contractDocument.replace('"/jobs":{', '"/jobs":{"servers":[{"url":"/current"}],')],
    ["a route under another base, for the method", contractDocument.replace('"get":{', '"get":{"servers":[{"url":"https://jobs.example/current"}],')],
    ["a route under another base for the method, whatever the document says", contractDocument.replace('"paths":', '"servers":[{"url":"/"}],"paths":').replace('"get":{', '"get":{"servers":[{"url":"/current"}],')],
    ["a route under another base, though the method lists no servers of its own", contractDocument.replace('"paths":', '"servers":[{"url":"/current"}],"paths":').replace('"get":{', '"get":{"servers":[],')],
    ["servers that aren't a list", contractDocument.replace('"paths":', '"servers":{"url":"/"},"paths":')],
    ["an answer that isn't a list", contractDocument.replace('"schema":{"type":"array"', '"schema":{"type":"object"')],
    ["a route at another service", contractDocument.replace('"paths":', '"servers":[{"url":"https://elsewhere.example"}],"paths":')],
    ["not a contract", "<html></html>"],
    ["an empty one", "{}"],
  ] as const) {
    const { asked, failure } = await connect(document);
    assert.equal(failure, "ContractMismatch", name);
    assert.deepEqual(asked, [CONTRACT_PATH], name);
  }
});

test("a newer minor's contract is accepted, with reworded descriptions and a new optional field and query", async () => {
  const newer = JSON.parse(contractDocument);
  newer.components.schemas[JOB].description = "Reworded.";
  newer.components.schemas[JOB].properties.escrowJob = { type: "string", description: "A later optional field." };
  newer.paths["/jobs"].get.parameters.push({ name: "limit", in: "query", schema: { type: "string" }, required: false }, { $ref: "#/components/parameters/Page" });
  newer.components.parameters = { Page: { name: "page", in: "query", schema: { type: "string" } } };
  assert.deepEqual((await connect(JSON.stringify(newer), [job])).answer, Result.succeed([job]));
  newer.servers = [{ url: "https://staging.example" }, { url: "https://jobs.example" }];
  newer.paths["/jobs"].get.parameters[0].schema = { $ref: "#/components/schemas/Link" };
  newer.components.schemas.Link = { type: "string" };
  assert.deepEqual((await connect(JSON.stringify(newer), [job])).answer, Result.succeed([job]));
  // An empty list names no server, so the document's still stand.
  newer.servers = [{ url: "/" }];
  newer.paths["/jobs"].get.servers = [];
  assert.deepEqual((await connect(JSON.stringify(newer), [job])).answer, Result.succeed([job]));
  // A method's servers replace the document's.
  newer.servers = [{ url: "/current" }];
  newer.paths["/jobs"].get.servers = [{ url: "/" }];
  // OpenAPI lets the path hold the query for its methods.
  const { parameters, ...read } = newer.paths["/jobs"].get;
  newer.paths["/jobs"] = { parameters, get: read };
  assert.deepEqual((await connect(JSON.stringify(newer), [job])).answer, Result.succeed([job]));
});

test("neither the contract nor the job link is followed to an unchecked service", async () => {
  for (const redirectContract of [true, false]) {
    const requests: Request[] = [];
    const result = await through(async (request) => {
      requests.push(request);
      return !redirectContract && new URL(request.url).pathname === CONTRACT_PATH
        ? new Response(contractDocument)
        : Response.redirect("https://elsewhere.example", 307);
    }, "job");
    assert.equal(Result.isFailure(result) ? result.failure._tag : "answered", "ServiceUnavailable", String(redirectContract));
    assert.deepEqual(requests.map((r) => r.redirect), redirectContract ? ["manual"] : ["manual", "manual"]);
  }
});

test("interrupting a remote read stops the service's source request", { timeout: 2_000 }, async () => {
  const answer = service(fromSources);
  const controller = new AbortController();
  const { fetch } = globalThis;
  const source = new Promise<AbortSignal>((started) => {
    globalThis.fetch = (_, init) => {
      const signal = init!.signal!;
      started(signal);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    };
  });
  try {
    const reading = through(answer, "https://github.com/acme/site/issues/7", controller.signal);
    const signal = await source;
    controller.abort();
    await assert.rejects(reading);
    assert.equal(signal.aborted, true);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("an app keeps what it knows of a newer answer, drops the rest, and still checks every field it knows", async () => {
  const sends = (jobs: unknown) => connect(contractDocument, jobs);
  const money = { amountMinor: "5", asset: "USD" };
  const known: Job = { ...job, fee: money, payments: [{ to: job.client, amount: money, transaction: "tx" }] };
  const newer = { ...known, escrowJob: "5", fee: { ...money, held: true }, payments: [{ to: job.client, amount: { ...money, rate: 1 }, transaction: "tx", settledAt: "later" }] };
  assert.deepEqual((await sends([newer])).answer, Result.succeed([known]));
  const { client: _, ...unclaimed } = job;
  for (const [name, jobs] of [
    ["an unknown status", [{ ...job, status: "done" }]],
    ["a missing field", [unclaimed]],
    ["an amount that isn't whole", [{ ...job, fee: { ...money, amountMinor: "1.5" } }]],
  ] as const) assert.equal((await sends(jobs)).failure, "ServiceUnavailable", name);
});

test("an error this app doesn't know is the service's failure, not a crash", async () => {
  for (const status of [400, 404, 429, 502]) {
    const answer = await through(async (request) =>
      new URL(request.url).pathname === CONTRACT_PATH ? new Response(contractDocument) : Response.json({ _tag: "RateLimited", message: "later" }, { status }), "job");
    assert.equal(Result.isFailure(answer) ? answer.failure._tag : "answered", "ServiceUnavailable", String(status));
  }
});

test("an amount that isn't a whole number is refused by the app, the service and a reader alike", async () => {
  const first = { to: job.client, amount: { amountMinor: "1", asset: "USD" }, transaction: "first" };
  for (const [amountMinor, whole] of [["0", true], ["1000000000000000000000000", true], ["1.5", false], ["-1", false], ["1e6", false], ["", false]] as const) {
    const money = { amountMinor, asset: "USD" };
    const payment = { to: job.client, amount: money, transaction: "tx" };
    for (const fields of [{ fee: money }, { payments: [payment] }, { payments: [first, payment] }]) {
      const sent = [{ ...job, ...fields }];
      const { answer } = await connect(contractDocument, sent);
      assert.equal(Result.isSuccess(answer), whole, amountMinor);
      const { status } = await service(Layer.succeed(Jobs, { read: () => Effect.succeed(sent) }))(new Request("https://jobs.example/jobs?link=job"));
      assert.equal(status === 200, whole, amountMinor);
      const read = Effect.flatMap(Jobs, ({ read }) => read("job")).pipe(Effect.provide(fromReaders([async () => sent], "")));
      assert.equal(Exit.isSuccess(await Effect.runPromiseExit(read)), whole, amountMinor);
    }
  }
});

test("a service that stops answering is given up on", { timeout: 5_000 }, async () => {
  for (const silentAt of [CONTRACT_PATH, "/jobs"]) {
    const answer = await Effect.runPromise(
      Effect.gen(function* () {
        let asked!: () => void;
        const silent = new Promise<void>((resolve) => { asked = resolve; });
        const reading = yield* Effect.flatMap(Jobs, ({ read }) => read("job")).pipe(
          Effect.provide(remote("https://jobs.example")),
          Effect.provideService(FetchHttpClient.Fetch, async (input) => {
            if (new URL(String(input)).pathname !== silentAt) return new Response(contractDocument);
            asked();
            return new Promise<Response>(() => {});
          }),
          Effect.result,
          Effect.forkChild,
        );
        yield* Effect.promise(() => silent);
        yield* TestClock.adjust("1 minute");
        return yield* Fiber.join(reading);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    assert.ok(Result.isFailure(answer) && answer.failure._tag === "ServiceUnavailable", silentAt);
  }
});

test("an answer the app refuses isn't left open", async () => {
  for (const [refusedAt, status] of [[CONTRACT_PATH, 502], ["/jobs", 500]] as const) {
    let asked: Request | undefined;
    const answer = await through(async (request) => {
      if (new URL(request.url).pathname !== refusedAt) return new Response(contractDocument);
      asked = request;
      // A body that starts and never ends.
      return new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode("{")) }), { status });
    }, "job");
    assert.ok(Result.isFailure(answer) && answer.failure._tag === "ServiceUnavailable", refusedAt);
    assert.equal(asked?.signal.aborted, true, refusedAt);
  }
});

test("no service there is an error to handle, not a crash", async () => {
  for (const url of ["http://127.0.0.1:9", "jobs.example", ""]) {
    const answer = await Effect.runPromise(Effect.result(Effect.provide(Jobs, remote(url))));
    assert.ok(Result.isFailure(answer) && answer.failure._tag === "ServiceUnavailable", url);
  }
});

test("the Worker answers each caller until they've asked too often", async () => {
  const asked: string[] = [];
  const answer = (success: boolean) => (request: Request) => {
    request.headers.set("cf-connecting-ip", "192.0.2.1");
    return worker.fetch(request, { CALLERS: { limit: async ({ key }) => (asked.push(key), { success }) } });
  };
  const allowed = await through(answer(true), "nonsense");
  assert.equal(Result.isFailure(allowed) ? allowed.failure._tag : "answered", "LinkNotRecognised");
  assert.deepEqual([...new Set(asked)], ["192.0.2.1"]);
  const told = await answer(false)(new Request("https://jobs.example/jobs?link=nonsense"));
  assert.deepEqual([told.status, told.headers.get("content-type")], [429, "text/plain;charset=UTF-8"]);
  const refused = await through(answer(false), "nonsense");
  assert.equal(Result.isFailure(refused) ? refused.failure._tag : "answered", "ServiceUnavailable");
});

test("the shared type is plain data, as everything.dev's registry will need", () => {
  // A check can't be published with a type, so each rule is a description, and `Answer` does the checking.
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "checks" || key === "indexSignatures") assert.deepEqual(value, [], key);
      if (key === "_tag") assert.ok(["Reference", "Objects", "Arrays", "Union", "Literal", "String"].includes(value), value);
      visit(value);
    }
  };
  visit(SchemaRepresentation.toJson(SchemaRepresentation.toRepresentation(Job.ast)));
});
