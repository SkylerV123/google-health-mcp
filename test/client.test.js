import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../src/core/client.js";

/** Client whose API serves the given pages in order; page tokens are page indexes. */
function pagedClient(t, pages) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const i = Number(url.searchParams.get("pageToken") ?? 0);
    requests.push(url);
    return Response.json({ dataPoints: pages[i], nextPageToken: i + 1 < pages.length ? String(i + 1) : undefined });
  });
  const client = createClient({ getAccessToken: async () => "test-token", reauthHint: "Sign in again" });
  return { requests, list: (opts) => client.listPoints("steps", "interval", "2026-12-01", "2026-12-02", opts) };
}

test("listPoints reads every page, including empty ones in between", async (t) => {
  const { list } = pagedClient(t, [[1, 2], [], [3]]);
  const points = await list();
  assert.deepEqual([...points], [1, 2, 3]);
  assert.equal(points.truncated, false);
});

test("listPoints marks the result when the page limit cuts it short", async (t) => {
  const { list } = pagedClient(t, [[1], [2], [3]]);
  const points = await list({ maxPages: 2 });
  assert.deepEqual([...points], [1, 2]);
  assert.equal(points.truncated, true);
});

test("listPoints stops once it has enough items", async (t) => {
  const { list, requests } = pagedClient(t, [[1, 2], [3, 4], [5]]);
  const points = await list({ maxItems: 3 });
  assert.equal(requests.length, 2);
  assert.equal(points.truncated, true);
});

const clientWith = (t, respond) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    return respond(url);
  });
  return { requests, client: createClient({ getAccessToken: async () => "test-token", reauthHint: "Sign in again" }) };
};
const refused = (reason) => Response.json({ error: { status: "PERMISSION_DENIED", message: "Denied.", details: [{ reason }] } }, { status: 403 });

test("listPairedDevices reads every page of the pairedDevices endpoint", async (t) => {
  const { client, requests } = clientWith(t, (url) =>
    Response.json(url.searchParams.has("pageToken") ? { pairedDevices: [{ deviceVersion: "B" }] } : { pairedDevices: [{ deviceVersion: "A" }], nextPageToken: "next" }));
  assert.deepEqual((await client.listPairedDevices()).map((d) => d.deviceVersion), ["A", "B"]);
  assert.equal(requests[0].init.method, "GET");
  assert.equal(requests[0].url.origin + requests[0].url.pathname, "https://health.googleapis.com/v4/users/me/pairedDevices");
});

test("listPairedDevices asks for a new sign-in when the scope is missing", async (t) => {
  for (const reason of ["ACCESS_TOKEN_SCOPE_INSUFFICIENT", "MISSING_OAUTH_SCOPE"]) {
    const { client } = clientWith(t, () => refused(reason));
    await assert.rejects(client.listPairedDevices(), (e) => /sign in again/.test(e.message) && /other Google Health tools keep working/.test(e.message) && e.status === 403);
    t.mock.restoreAll();
  }
});

test("other requests keep their own missing-permission message", async (t) => {
  const { client } = clientWith(t, () => refused("ACCESS_TOKEN_SCOPE_INSUFFICIENT"));
  await assert.rejects(client.getIdentity(), { message: "Missing permission (ACCESS_TOKEN_SCOPE_INSUFFICIENT). Sign in again and tick every permission on the Google consent screen." });
});
