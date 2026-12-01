import { createHash, createHmac } from "node:crypto";

/** Where the publish keeps what Matter's site serves: the marketplace's own
 * bucket, which the Worker reads and nothing else writes. */
export interface Storage {
  /** An object's bytes, or none when there is none. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Writes `key` only if nothing is there yet, as one step: "exists" when
   * something was, which is left as it is. */
  create(key: string, bytes: Uint8Array, contentType: string): Promise<"created" | "exists">;
  /** Writes `key` whole, over what is there. */
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
}

/** How long one request to the bucket may take. */
const REQUEST_MS = 60_000;

/** A bucket in memory, for tests. */
export function memoryStorage(objects = new Map<string, Uint8Array>()): Storage & {
  objects: Map<string, Uint8Array>;
} {
  return {
    objects,
    get: async (key) => objects.get(key),
    create: async (key, bytes) => {
      if (objects.has(key)) return "exists";
      objects.set(key, new Uint8Array(bytes));
      return "created";
    },
    put: async (key, bytes) => {
      objects.set(key, new Uint8Array(bytes));
    },
  };
}

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const hmac = (key: Uint8Array | string, data: string) =>
  createHmac("sha256", key).update(data).digest();

/** A path's segments as S3's signature encodes them. */
const encodePath = (path: string) =>
  path
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");

export interface Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
}

/** The `Authorization` header of AWS's Signature Version 4 for one request
 * with no query: `headers` holds every header signed, `host` among them. */
export function signatureV4(
  request: {
    method: string;
    path: string;
    headers: Record<string, string>;
    payloadHash: string;
  },
  credentials: Credentials,
  amzDate: string,
): string {
  const date = amzDate.slice(0, 8);
  const names = Object.keys(request.headers)
    .map((name) => name.toLowerCase())
    .sort();
  const lower = Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value.trim()]),
  );
  const canonical = [
    request.method,
    encodePath(request.path),
    "",
    ...names.map((name) => `${name}:${lower[name]}`),
    "",
    names.join(";"),
    request.payloadHash,
  ].join("\n");
  const scope = `${date}/${credentials.region}/${credentials.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(
    hmac(
      hmac(hmac(`AWS4${credentials.secretAccessKey}`, date), credentials.region),
      credentials.service,
    ),
    "aws4_request",
  );
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
}

/** The marketplace's bucket on Cloudflare R2, through its S3 API, with a
 * token that may write that bucket alone. */
export function r2Storage(options: {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  fetch?: typeof fetch;
  now?: () => Date;
}): Storage {
  const host = `${options.accountId}.r2.cloudflarestorage.com`;
  const fetching = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const credentials = {
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    region: "auto",
    service: "s3",
  };
  const request = (
    method: "GET" | "PUT",
    key: string,
    body?: Uint8Array,
    contentType?: string,
    only?: "new",
  ) => {
    const path = `/${options.bucket}/${key}`;
    const amzDate = now()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
    const payloadHash = sha256(body ?? "");
    const headers: Record<string, string> = {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(contentType ? { "content-type": contentType } : {}),
      // R2 evaluates it atomically, and a key already there answers 412.
      ...(only === "new" ? { "if-none-match": "*" } : {}),
    };
    const authorization = signatureV4({ method, path, headers, payloadHash }, credentials, amzDate);
    const { host: _, ...sent } = headers;
    return fetching(`https://${host}${encodePath(path)}`, {
      method,
      headers: { ...sent, authorization },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_MS),
      ...(body ? { body: new Uint8Array(body) } : {}),
    });
  };
  return {
    get: async (key) => {
      const answer = await request("GET", key);
      if (answer.status === 404) return undefined;
      if (!answer.ok) throw new Error(`Reading ${key} from the bucket answered ${answer.status}`);
      return new Uint8Array(await answer.arrayBuffer());
    },
    create: async (key, bytes, contentType) => {
      const answer = await request("PUT", key, bytes, contentType, "new");
      if (answer.status === 412) return "exists";
      if (!answer.ok) throw new Error(`Writing ${key} to the bucket answered ${answer.status}`);
      return "created";
    },
    put: async (key, bytes, contentType) => {
      const answer = await request("PUT", key, bytes, contentType);
      if (!answer.ok) throw new Error(`Writing ${key} to the bucket answered ${answer.status}`);
    },
  };
}
