import { Schema } from "effect";
import { acceptanceOf } from "../src/acceptance.ts";
import { NotFound } from "../src/jobs.ts";
import type { Job } from "../types/job.ts";

const API = "https://api.github.com/repos/";
/**
 * `<owner>/<repo>` as GitHub allows them. A repository needs a character other than a dot, so a
 * link can't climb out of the path it's put in (`..`, `%2e%2e`, `..\`), and leave with the token.
 *
 * Strangers write the links and issues these patterns read, so none may backtrack over a long one.
 */
export const REPOSITORY = String.raw`[\w-]+\/(?!\.+(?:\/|$))[\w.-]+`;
export const ISSUE = new RegExp(String.raw`^https://github\.com/(${REPOSITORY})/issues/(\d+)$`);

class Refused extends Error {
  readonly status: number;
  constructor(url: string, status: number) {
    super(`${url} answered ${status}`);
    this.status = status;
  }
}

/** Reads what the link itself names, so a `statuses` answer is about the link, not a source that's down. */
export const orNotFound = async <A>(answer: Promise<A>, statuses: ReadonlyArray<number>, message: string): Promise<A> => {
  try {
    return await answer;
  } catch (error) {
    throw error instanceof Refused && statuses.includes(error.status) ? new NotFound({ message }) : error;
  }
};

const authorize = (headers: Headers, token: string) => {
  try {
    headers.set("authorization", `Bearer ${token}`);
  } catch {
    // The original error quotes the token, and a reader's errors reach its callers.
    throw new Error("GITHUB_TOKEN can't be sent as it's written");
  }
};

const request = async (url: string, signal?: AbortSignal) => {
  // GitHub refuses a request that doesn't name its client, and a Worker's doesn't by itself.
  const headers = new Headers({ "user-agent": "jobs-reader" });
  // It answers 60 anonymous requests an hour from one address, and 5,000 with a token, which only it may see.
  if (new URL(url).href.startsWith(API) && process.env.GITHUB_TOKEN) authorize(headers, process.env.GITHUB_TOKEN);
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) {
    // Its body isn't read, and left open it would keep the process alive until the timeout.
    void response.body?.cancel().catch(() => {});
    throw new Refused(url, response.status);
  }
  return response;
};

/** Check the answer against the fields we use, naming the address and field on failure. */
const decode = async <S extends Schema.Decoder<unknown>>(url: string, response: Response, schema: S): Promise<S["Type"]> => {
  try {
    return Schema.decodeUnknownSync(schema)(await response.json());
  } catch (error) {
    throw new Error(`${url} answered unexpectedly: ${(error as Error).message}`);
  }
};

export const getJson = async <S extends Schema.Decoder<unknown>>(url: string, schema: S, signal?: AbortSignal): Promise<S["Type"]> =>
  decode(url, await request(url, signal), schema);

/** The parts of an issue a job needs, as GitHub's API answers them. */
export const GitHubIssue = Schema.Struct({
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.Literals(["open", "closed"]),
  /** `https://api.github.com/repos/<owner>/<repo>`, spelled as GitHub spells it, whatever the link asked for. */
  repository_url: Schema.String.check(Schema.isPattern(new RegExp(String.raw`^https://api\.github\.com/repos/${REPOSITORY}$`))),
  /** Who opened it, if GitHub still knows, by the account ID, that stays theirs: GitHub lets someone else take a login its owner has given up. */
  user: Schema.NullOr(Schema.Struct({ id: Schema.Int })),
  /** GitHub answers for a pull request here too, with this set. */
  pull_request: Schema.optionalKey(Schema.Unknown),
});
export type GitHubIssue = typeof GitHubIssue.Type;

/** What a listing alone can say. GitHub doesn't know who was hired, so a closed one says only that. */
export const jobFromIssue = (issue: GitHubIssue): Job => {
  const repository = issue.repository_url.slice(API.length);
  const acceptance = acceptanceOf(issue.body ?? "");
  return {
    id: String(issue.number),
    source: `https://github.com/${repository}`,
    client: `https://github.com/${repository.split("/")[0]}`,
    description: issue.title,
    ...(acceptance.length > 0 ? { acceptance } : {}),
    status: issue.state,
  };
};

/** GitHub also answers for pull requests. A redirect can move an issue to a new repository and number. */
export const issueAt = async (repository: string, number: string, signal?: AbortSignal): Promise<GitHubIssue> => {
  const url = `${API}${repository}/issues/${number}`;
  const response = await request(url, signal);
  const issue = await decode(url, response, GitHubIssue);
  if (issue.pull_request !== undefined) throw new Error(`${url} is a pull request, not an issue`);
  // GitHub redirects a moved issue within its own API. Anywhere else, the answer isn't GitHub's.
  if (response.redirected && new URL(response.url).origin !== new URL(API).origin) throw new Error(`${url} was redirected away from GitHub`);
  if (!response.redirected) {
    if (issue.number !== Number(number)) throw new Error(`${url} answered with another issue number`);
    if (issue.repository_url.toLowerCase() !== (API + repository).toLowerCase()) throw new Error(`${url} answered with another repository_url`);
  }
  return issue;
};

/** Reads `https://github.com/<owner>/<repo>/issues/<number>`. */
export const read = async (link: string, signal?: AbortSignal): Promise<ReadonlyArray<Job> | undefined> => {
  const [, repository, number] = ISSUE.exec(link) ?? [];
  if (!repository || !number) return undefined;
  const missing = `GitHub shows the public no issue at ${link}`;
  return [jobFromIssue(await orNotFound(issueAt(repository, number, signal), [404, 410], missing))];
};
