// One HTTP request with a time limit and patient repeats, for the prices job. Nothing here knows about
// prices or GitHub. `fetch`, `sleep` and `now` can be replaced by tests.
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Longest single wait, whatever a server asks for: the job itself has a time limit. */
const LONGEST_WAIT = 60_000;

/** How long an answer asks us to wait (Retry-After: seconds or a date), or undefined. */
export function retryAfter(headers, nowMs) {
  const value = headers.get('retry-after');
  if (!value) return undefined;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - nowMs;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), LONGEST_WAIT) : undefined;
}

/** Whether the same request may work a little later. */
const passing = (status, headers) => status === 408 || status === 429 || status >= 500
  // GitHub says 403 when its rate limit is reached; any other 403 stays one.
  || (status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0'));

/**
 * Sends a request and reads the whole answer: { status, headers, body }. Lost connections, answers that take
 * longer than timeoutMs, 429 and 5xx are repeated, up to `attempts` times and not after `deadline`. Then a
 * lost connection throws; an answer is returned whatever its status is, so the caller decides.
 */
export async function request(url, init = {}, { fetch = globalThis.fetch, sleep = wait, now = Date.now, attempts = 4,
  timeoutMs = 20_000, deadline = Infinity } = {}) {
  for (let attempt = 1; ; attempt++) {
    let answer;
    let failure;
    let pause = 2000 * attempt;
    try {
      // The signal also covers reading the body: a connection that dies halfway must not hang the job.
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      answer = { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
      if (!passing(answer.status, answer.headers)) return answer;
      pause = retryAfter(answer.headers, now()) ?? pause;
    } catch (error) {
      failure = error;
    }
    if (attempt >= attempts || now() + pause >= deadline) {
      if (answer) return answer;
      throw new Error(`no answer from ${new URL(url).host}: ${failure.cause?.message ?? failure.message}`, { cause: failure });
    }
    await sleep(pause);
  }
}

/** Ends a script with a message that GitHub also shows on the page of the run. */
export function fail(error) {
  const text = error instanceof Error ? error.message : String(error);
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::error::${text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`);
  }
  console.error(error);
  process.exitCode = 1;
}
