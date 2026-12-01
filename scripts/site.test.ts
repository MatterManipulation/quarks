import assert from "node:assert/strict";
import { test } from "node:test";
import { Refused } from "./listing.ts";
import { reachSite } from "./site.ts";

const answering = (answer: () => Response | Promise<Response>) =>
  reachSite((async () => answer()) as typeof fetch, 1000);

test("a URL of the site is its bytes, or none only when the site says there is none", async () => {
  assert.deepEqual(
    await answering(() => new Response("listing"))("https://site.test/a"),
    new Uint8Array(Buffer.from("listing")),
  );
  assert.equal(
    await answering(() => new Response(null, { status: 404 }))("https://site.test/a"),
    undefined,
  );
});

test("any other answer, a redirect or a failed request is a refusal, never none", async () => {
  for (const answer of [
    () => new Response(null, { status: 503 }),
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } }),
    () => Promise.reject(new DOMException("The operation timed out", "TimeoutError")),
  ])
    await assert.rejects(answering(answer)("https://site.test/a"), Refused);
});
