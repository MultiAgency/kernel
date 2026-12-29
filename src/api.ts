import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { Answer, LinkNotRecognised, SourceUnavailable, NotFound } from "./jobs.ts";

/** `Jobs` over HTTP: `GET /jobs?link=…`. */
export const Api = HttpApi.make("jobs").add(
  HttpApiGroup.make("jobs", { topLevel: true }).add(
    HttpApiEndpoint.get("read", "/jobs", {
      query: { link: Schema.String },
      success: Answer,
      error: [LinkNotRecognised, NotFound, SourceUnavailable],
    }),
  ),
)
  .annotate(HttpApi.SuccessParseOptions, { onExcessProperty: "error" })
  .annotate(OpenApi.Title, "Jobs");

/** The contract, published here as OpenAPI. It doesn't hold `Answer`'s check, which each end makes itself. */
export const CONTRACT_PATH = "/openapi.json";
export const contractDocument = JSON.stringify(OpenApi.fromApi(Api));

/**
 * What a service's contract must share with this one for an app to ask it: the route, its required query and that query's types, and
 * the type it answers with, named with its major version (`multiagency.dev_job_1`). Descriptions, and the
 * optional fields and query a newer minor may add, don't count. `undefined` for a document that doesn't say,
 * or that puts the route anywhere but the root of `origin`, where an app asks.
 */
export const identityOf = (document: string, origin?: string): string | undefined => {
  try {
    const contract = JSON.parse(document);
    const path = contract?.paths?.["/jobs"];
    const read = path?.get;
    // OpenAPI lets a method's servers replace its path's, and those the document's. Each lists alternatives. Tools
    // differ on whether an empty list replaces or defers, so the nearest one that names a server decides.
    const levels: ReadonlyArray<unknown> = [read?.servers, path?.servers, contract?.servers].filter((level) => level !== undefined);
    if (!levels.every(Array.isArray)) return undefined;
    const servers: ReadonlyArray<{ url: string }> | undefined = levels.find((level) => level.length > 0);
    if (servers && !servers.some(({ url }) => new URL(url, origin).href === new URL("/", origin).href)) return undefined;
    const answer = read?.responses?.["200"]?.content?.["application/json"]?.schema;
    if (answer?.type !== "array" || typeof answer.items?.$ref !== "string") return undefined;
    // The version belongs to the object definition. A dangling name or an alias
    // to another schema cannot establish which record the service returns.
    const [, name] = /^#\/components\/schemas\/([^/]+)$/.exec(answer.items.$ref) ?? [];
    const job = name && contract.components?.schemas?.[name];
    if (job?.type !== "object" || job.$ref !== undefined) return undefined;
    // OpenAPI lets a path hold parameters for all its methods, a method replace one of them, and either point to a shared one.
    const declared = new Map<string, { required?: unknown; schema?: { type?: unknown; $ref?: string } }>();
    for (const listed of [...(path.parameters ?? []), ...(read.parameters ?? [])]) {
      const [, shared] = /^#\/components\/parameters\/([^/]+)$/.exec(listed?.$ref ?? "") ?? [];
      const parameter = listed?.$ref === undefined ? listed : shared === undefined ? undefined : contract.components?.parameters?.[shared];
      if (typeof parameter?.in !== "string" || typeof parameter.name !== "string") return undefined;
      declared.set(JSON.stringify([parameter.in, parameter.name]), parameter);
    }
    const query = [...declared]
      .filter(([, parameter]) => parameter.required === true)
      .map(([name, { schema }]) => JSON.stringify([name, (schema?.$ref === undefined ? schema : contract.components?.schemas?.[/^#\/components\/schemas\/([^/]+)$/.exec(schema.$ref)?.[1] ?? ""])?.type]))
      .sort();
    return JSON.stringify({ query, answer: answer.items.$ref });
  } catch {
    return undefined;
  }
};
