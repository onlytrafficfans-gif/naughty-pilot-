import { test } from "node:test";
import assert from "node:assert/strict";
import { createOnlyTraffic } from "../server/onlytraffic.mjs";
import { analyzeWebsite } from "../server/_shared.mjs";
import { readPublicPage } from "../server/public-page.mjs";
import { intelligenceSkills, resolveIntelligenceTool } from "../server/intelligence.mjs";
import { readFile } from "node:fs/promises";

test("OnlyTraffic uses documented read routes, preserves missing attribution and returns an eligibility quote", async () => {
  const requests = [];
  const client = createOnlyTraffic({
    key: "fixture-only",
    fetchImpl: async (url, options) => {
      requests.push(url);
      assert.equal(url.origin, "https://studio-api.onlytraffic.com");
      assert.equal(options.headers["X-API-Key"], "fixture-only");
      assert.equal(options.redirect, "error");
      assert.equal(options.method, undefined);
      const path = url.pathname.replace("/api/external/v1", "");
      const data = {
        "/account/info": { balance: 23.5, email: "private@example.test" },
        "/accounts": [{ of_account_id: 42, username: "fixture-creator" }],
        "/cpl/orders": [],
        "/cpc/campaigns": [{ campaign_id: "cpcp_1", status: "active", stats: { spend_cents: 550, fans: null, clicks: 0 } }],
        "/cpl/offers": [{ id: 13, prices: [{ min_quantity: 5, price: 2 }], min_quantity: 5 }],
        "/cpl/orders/quote": { eligible: false, errors: ["insufficient_balance"], pricing: { total_cost: 30, price_per_fan: 2 } },
      }[path];
      assert.ok(data, path);
      return Response.json({ success: true, data, pagination: { total_pages: 3 } });
    },
  });
  const overview = await client.overview("2");
  assert.equal(overview.balance, 23.5);
  assert.equal(overview.email, undefined);
  assert.equal(overview.totalPages, 3);
  assert.equal(overview.campaigns[0].fans, null);
  assert.equal(overview.campaigns[0].clicks, 0);
  assert.equal(overview.campaigns[0].spendCents, 550);
  const quote = await client.quote({ offer_id: "13", of_account_id: "42", quantity: "15", campaign_type: "paid" });
  assert.deepEqual(quote, { eligible: false, errors: ["insufficient_balance"], warnings: [], total: 30, unitPrice: 2 });
  assert.equal(requests.at(-1).searchParams.get("of_account_id"), "42");
  await assert.rejects(client.quote({ offer_id: "13", of_account_id: "42", quantity: "15", campaign_type: "paid_trial" }), { status: 400 });
  assert.equal(requests.length, 6);
});

test("OnlyTraffic reports rejected credentials and rate limits without leaking upstream messages", async () => {
  for (const [status, code] of [[401, "ONLYTRAFFIC_ACCESS_DENIED"], [429, "ONLYTRAFFIC_RATE_LIMIT"]]) {
    const client = createOnlyTraffic({ key: "fixture-only", fetchImpl: async () => new Response("private fixture detail", { status }) });
    await assert.rejects(client.overview("1"), (error) => error.code === code && !error.message.includes("private"));
  }
});

test("restored website inspection extracts HTML evidence and rejects nonpublic destination types", async () => {
  const page = await analyzeWebsite("https://example.com", { readPage: async (url) => ({
    url, bytes: 150, fetchMs: 24,
    html: '<html><head><title>Studio</title><meta name="viewport"></head><body><h1>Join Studio</h1><button>Join now</button></body></html>',
  }) });
  assert.equal(page.title, "Studio");
  assert.equal(page.checks.hasViewport, true);
  assert.equal(page.checks.hasCanonical, false);
  assert.deepEqual(page.callsToAction, ["Join now"]);
  await assert.rejects(readPublicPage("https://127.0.0.1"));
  await assert.rejects(readPublicPage("http://example.com"));
});

test("all 20 intelligence definitions resolve through the tool allowlist", async () => {
  assert.equal(intelligenceSkills.length, 20);
  await Promise.all(intelligenceSkills.map(async ({ id }) => {
    assert.equal(resolveIntelligenceTool(id), id);
    assert.ok((await readFile(new URL(`../public/skills/${id}.md`, import.meta.url), "utf8")).trim());
  }));
  assert.throws(() => resolveIntelligenceTool("../unknown"), { status: 400 });
});
