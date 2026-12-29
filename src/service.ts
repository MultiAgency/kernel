import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Api, CONTRACT_PATH } from "./api.ts";
import { Jobs } from "./jobs.ts";

const handlers = HttpApiBuilder.group(Api, "jobs", (routes) =>
  Effect.map(Jobs, ({ read }) =>
    // The service's own failures stay its own: a defect, answered without saying what it was.
    routes.handle("read", ({ query }) => read(query.link).pipe(Effect.catchTag("ServiceUnavailable", Effect.die))),
  ),
);

/** Answers web requests with whichever `Jobs` it's given: the other end of `remote`. */
export const service = (jobs: Layer.Layer<Jobs>) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(Api, { openapiPath: CONTRACT_PATH }).pipe(Layer.provide(handlers), Layer.provide(jobs), Layer.provide(HttpServer.layerServices)),
    { disableLogger: true },
  ).handler;
