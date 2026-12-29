import { Data, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { HttpApi, HttpApiClient } from "effect/http-api";
import { Api, CONTRACT_PATH, contractDocument, identityOf } from "./api.ts";
import { Jobs, ServiceUnavailable } from "./jobs.ts";

/** The service at `url` answers on another route, or with another major version of the job, so nothing is asked of it. */
export class ContractMismatch extends Data.TaggedError("ContractMismatch")<{ readonly url: string }> {}

const IDENTITY = identityOf(contractDocument);

/**
 * Reads answers as plan 113's older reader takes a newer minor: a field this app doesn't know is dropped,
 * and every field it knows is still checked. The service stays strict about what it sends.
 */
const Reading = Api.annotate(HttpApi.SuccessParseOptions, { onExcessProperty: "ignore" });

const unavailable = ({ message }: { readonly message: string }) => new ServiceUnavailable({ message });

/** A redirect would send the link to a service whose contract we haven't checked, so none is followed. */
const transport = FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })));

/** `Jobs`, answered by the service at `url`. Its contract is checked once, before the first question. */
export const remote = (url: string): Layer.Layer<Jobs, ContractMismatch | ServiceUnavailable> =>
  Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const { origin } = yield* Effect.try({ try: () => new URL(url), catch: () => new ServiceUnavailable({ message: `${url} isn't an address` }) });
      // Scoped, so an answer's body is closed once it's read or refused, and never left open.
      const http = HttpClient.withScope(yield* HttpClient.HttpClient);
      const client = HttpClient.filterStatusOk(http);
      const document = yield* client.get(origin + CONTRACT_PATH).pipe(
        Effect.flatMap((response) => response.text),
        Effect.scoped,
        Effect.timeout("15 seconds"),
        Effect.mapError(unavailable),
      );
      if (IDENTITY === undefined || identityOf(document, origin) !== IDENTITY) return yield* new ContractMismatch({ url });

      const api = yield* HttpApiClient.makeWith(Reading, { httpClient: http, baseUrl: origin });
      return {
        read: (link) =>
          api.read({ query: { link } }).pipe(
            Effect.scoped,
            // Longer than the contract's, since a large escrow is read one job at a time.
            Effect.timeout("1 minute"),
            // Everything but an answer about the link is the service's failure, a malformed answer included.
            Effect.catchIf((error) => error._tag !== "LinkNotRecognised" && error._tag !== "NotFound" && error._tag !== "SourceUnavailable", (error) => Effect.fail(unavailable(error))),
          ),
      };
    }),
  ).pipe(Layer.provide(transport));
