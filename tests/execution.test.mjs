import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { founderId, testBackend } from "./support/founder-backend.mjs";
import { createOnlyTraffic } from "../server/onlytraffic.mjs";
import { executionService, executionSettings, prepareExecution } from "../server/execution.mjs";
import { performanceActions } from "../server/execution-worker.mjs";
import { result } from "../server/founder/supabase.mjs";
import { createImageProvider } from "../server/image-provider.mjs";

const fixturePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9Z8AAAAASUVORK5CYII=", "base64");

test("queue persists authority, limits commitments, and quarantines ambiguous purchases", async (t) => {
  const { db, close } = await testBackend();
  t.after(close);
  const rpc = (name, args = {}) => result(db.rpc(name, { p_actor: founderId, ...args }));
  const policy = executionSettings({ enabled: true, automatic: true, optimize: true,
    max_order_cents: 10000, daily_cents: 10000, monthly_cents: 10000, minimum_clicks: 100, zero_conversion_cents: 5000 });
  await rpc("np_set_execution_settings", { p_settings: policy });
  const next = (offer_id = 2, id = randomUUID()) => prepareExecution({
    id, operation: "cpc_purchase", offer_id, creative_public_id: "cpcr_fixture",
    clicks: 100, unit_cents: 60, approved_cpc_terms: true,
  });
  const queue = (job) => rpc("np_queue_execution", {
    p_id: job.id, p_operation: job.operation, p_payload: job.payload,
    p_cents: job.amount, p_run_at: job.runAt,
  });
  const first = next();
  await assert.rejects(queue(first), { code: "PAUSED" });
  await rpc("np_pause", { p_paused: false, p_reason: "Fixture" });
  assert.equal((await queue(first)).id, first.id);
  assert.equal((await queue(first)).id, first.id);
  await assert.rejects(queue(next()), { code: "IDEMPOTENCY_CONFLICT" });
  let attempts = 0;
  const service = executionService({ db, actor: founderId, provider: {
    cpcQuote: async () => ({ eligible: true, total: 60 }),
    execute: async () => { attempts++; throw new Error("Timeout after send"); },
  } });
  assert.equal((await service.tick()).status, "review");
  assert.equal(await service.tick(), null);
  assert.equal(attempts, 1);
  const second = next(3);
  await queue(second);
  assert.equal(await service.tick(), null);
  const secondRow = await result(db.from("np_execution_jobs").select("*").eq("id", second.id).single());
  assert.equal(secondRow.status, "cancelled");
  assert.equal((await rpc("np_reconcile_execution", { p_id: first.id, p_provider_id: null, p_note: "Verified absent" })).status, "failed");
  const third = next(4);
  third.payload.scheduled = true;
  third.payload.repeats = 1;
  third.payload.intervalDays = 1;
  await queue(third);
  const safeService = executionService({ db, actor: founderId, provider: {
    cpcQuote: async () => ({ eligible: true, total: 60 }),
    execute: async () => "cpco_fixture",
  } });
  assert.equal((await safeService.tick()).provider_id, "cpco_fixture");
  const scheduled = await result(db.from("np_execution_jobs").select("*").eq("status", "queued").single());
  assert.equal(scheduled.payload.repeats, 0);
  assert.ok(Date.parse(scheduled.run_at) > Date.now());
  assert.equal((await rpc("np_cancel_execution", { p_id: scheduled.id })).status, "cancelled");
  assert.equal((await rpc("np_execution_sync_targets"))[0].provider_id, "cpco_fixture");
  await rpc("np_queue_optimization_pause", { p_id: randomUUID(), p_provider_id: "cpcp_fixture", p_clicks: 100, p_spend: 5000 });
  await rpc("np_pause", { p_paused: true, p_reason: "Fixture" });
  assert.equal(await safeService.tick(), null);
});

test("provider writes carry the explicit price, lifetime and daily caps or pause verb", async () => {
  const calls = [];
  const provider = createOnlyTraffic({ key: "fixture", fetchImpl: async (url, req) => {
    calls.push({ path: url.pathname, method: req.method, body: JSON.parse(req.body) });
    return Response.json({ success: true, data: req.body.includes("clicks") ? { order_id: "cpco_fixture" } : { campaign_id: "cpcp_fixture" } });
  } });
  const buy = prepareExecution({ id: randomUUID(), operation: "cpc_purchase", offer_id: 2, creative_public_id: "cpcr_fixture", clicks: 80, unit_cents: 20, approved_cpc_terms: true });
  const launch = prepareExecution({ id: randomUUID(), operation: "cpc_launch", name: "Launch", creative_public_id: "cpcr_fixture", budget_total_cents: 10000, budget_daily_cents: 2000, max_bid_cents: 20 });
  await provider.execute(buy.operation, buy.payload.provider);
  await provider.execute(launch.operation, launch.payload.provider);
  await provider.execute("cpc_pause", { id: "cpcp_fixture" });
  assert.equal(calls[0].body.price_per_click, 0.2);
  assert.equal(calls[1].body.budget_total_cents, 10000);
  assert.equal(calls[1].body.budget_daily_cents, 2000);
  assert.deepEqual(calls[2].body, { status: "paused" });
  assert.ok(calls.every(({ method }) => method === "POST"));
  assert.throws(() => prepareExecution({ id: randomUUID(), operation: "cpl_purchase" }), { code: "PROVIDER_PRICE_UNCAPPED" });
});

test("optimization requires measured zero and preserves unknown conversion metrics", () => {
  const source = { status: "active", clicks: 200, spendCents: 8000, revenueCents: null };
  const [zero, unknown] = performanceActions([{ ...source, fans: 0 }, { ...source, fans: null }], 100, 5000);
  assert.equal(zero.shouldPause, true);
  assert.equal(zero.conversionRate, 0);
  assert.equal(unknown.shouldPause, false);
  assert.equal(unknown.conversionRate, null);
  assert.equal(unknown.profitCents, null);
});

test("image batches validate provider bytes and upload only approved asset data to creative review", async () => {
  const images = await createImageProvider({ key: "fixture", fetchImpl: async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/images/generations");
    assert.equal(JSON.parse(options.body).n, 2);
    return Response.json({ data: Array.from({ length: 2 }, () => ({ b64_json: fixturePng.toString("base64") })) });
  } }).generate({ prompt: "A banner", size: "1024x1024", count: 2 });
  assert.equal(images.length, 2);
  const provider = createOnlyTraffic({ key: "fixture", fetchImpl: async (url, options) => {
    assert.equal(url.pathname, "/api/external/v1/cpc/creatives");
    assert.equal(options.method, "POST");
    assert.equal(options.body.get("of_account_id"), "42");
    assert.equal(options.body.get("link_type"), "tracking");
    assert.equal(options.body.get("images[]").size, fixturePng.length);
    return Response.json({ success: true, data: { public_id: "cpcr_fixture" } });
  } });
  assert.equal(await provider.submitCreative({ accountId: 42, name: "Banner", description: "Copy", image: images[0] }), "cpcr_fixture");
});
