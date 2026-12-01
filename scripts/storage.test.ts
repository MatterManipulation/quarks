import assert from "node:assert/strict";
import { test } from "node:test";
import { r2Storage, signatureV4 } from "./storage.ts";

test("signs as AWS's Signature Version 4 example for a GET of an object", () => {
  // AWS's documented example: GET /test.txt from examplebucket, bytes 0 to 9.
  const authorization = signatureV4(
    {
      method: "GET",
      path: "/test.txt",
      headers: {
        host: "examplebucket.s3.amazonaws.com",
        range: "bytes=0-9",
        "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "x-amz-date": "20130524T000000Z",
      },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
    {
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "s3",
    },
    "20130524T000000Z",
  );
  assert.equal(
    authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});

test("reads and writes the bucket's objects by key, and a missing one is none", async () => {
  const asked: {
    url: string;
    method: string;
    headers: Record<string, string>;
  }[] = [];
  const storage = r2Storage({
    accountId: "account",
    bucket: "matter-marketplace",
    accessKeyId: "id",
    secretAccessKey: "secret",
    now: () => new Date("2026-01-02T03:04:05.000Z"),
    fetch: async (url, init) => {
      asked.push({
        url: String(url),
        method: init?.method ?? "GET",
        headers: init?.headers as Record<string, string>,
      });
      return init?.method === "PUT" ? new Response(null) : new Response(null, { status: 404 });
    },
  });
  assert.equal(await storage.get("marketplace/v1/listing.json"), undefined);
  await storage.put("marketplace/v1/listing.json", new Uint8Array([1]), "application/json");
  assert.deepEqual(
    asked.map(({ url, method }) => [method, url]),
    [
      [
        "GET",
        "https://account.r2.cloudflarestorage.com/matter-marketplace/marketplace/v1/listing.json",
      ],
      [
        "PUT",
        "https://account.r2.cloudflarestorage.com/matter-marketplace/marketplace/v1/listing.json",
      ],
    ],
  );
  assert.equal(asked[1]?.headers["x-amz-date"], "20260102T030405Z");
  assert.match(
    asked[1]?.headers.authorization ?? "",
    /^AWS4-HMAC-SHA256 Credential=id\/20260102\/auto\/s3\//,
  );
});

test("a bucket that refuses is a failure, never a missing object", async () => {
  const storage = r2Storage({
    accountId: "account",
    bucket: "matter-marketplace",
    accessKeyId: "id",
    secretAccessKey: "secret",
    fetch: async () => new Response(null, { status: 403 }),
  });
  await assert.rejects(storage.get("marketplace/v1/listing.json"), /answered 403/);
});

test("an archive is created only where nothing is: R2's 412 says one is there", async () => {
  const sent: Record<string, string>[] = [];
  const storage = r2Storage({
    accountId: "account",
    bucket: "matter-marketplace",
    accessKeyId: "id",
    secretAccessKey: "secret",
    fetch: async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      sent.push(headers);
      return new Response(null, { status: sent.length === 1 ? 200 : 412 });
    },
  });
  const key = `marketplace/archives/quark-draw/${"a".repeat(40)}.tar.gz`;
  assert.equal(await storage.create(key, new Uint8Array([1]), "application/gzip"), "created");
  assert.equal(await storage.create(key, new Uint8Array([2]), "application/gzip"), "exists");
  assert.equal(sent[0]?.["if-none-match"], "*");
  assert.match(sent[0]?.authorization ?? "", /SignedHeaders=[^,]*if-none-match/);
});
