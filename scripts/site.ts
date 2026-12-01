import { Refused } from "./listing.ts";

/** How long the site may take to send one archive or the listing. */
const REACH_MS = 120_000;

/**
 * What anyone gets at a URL of Matter's site: its bytes, or none when the
 * site says there is none (404), as before a first publish. Any other answer,
 * a redirect, a timeout or a body cut short is a refusal: the publish never
 * takes what it couldn't read for what isn't there.
 */
export const reachSite =
  (fetching: typeof fetch = fetch, ms = REACH_MS) =>
  async (url: string): Promise<Uint8Array | undefined> => {
    let answer: Response;
    try {
      answer = await fetching(url, {
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(ms),
      });
    } catch (error) {
      throw new Refused(
        `${url} couldn't be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (answer.status === 404) return undefined;
    if (answer.status !== 200) throw new Refused(`${url} answered ${answer.status}`);
    try {
      return new Uint8Array(await answer.arrayBuffer());
    } catch (error) {
      throw new Refused(
        `${url} sent a body that couldn't be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
