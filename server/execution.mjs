import { fault, result } from "./founder/supabase.mjs";
import { requiredUUID, text } from "./founder/validation.mjs";

const invalid = (message) => fault(400, "INVALID_INPUT", message);
export const providerId = (id, prefix) => {
  if (typeof id !== "string" || id.length > 40 || !id.startsWith(prefix + "_") || !/^[a-z0-9_]+$/.test(id))
    throw invalid("Choose a valid OnlyTraffic resource.");
  return id;
};
const whole = (value, min, max, label) => {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw invalid(`${label} must be a whole number between ${min} and ${max}.`);
  return value;
};
export function executionSettings(body) {
  if (typeof body.enabled !== "boolean" || typeof body.automatic !== "boolean")
    throw invalid("Choose spending and scheduling permissions.");
  const max = whole(body.max_order_cents, body.enabled ? 1 : 0, 100_000_000, "Per-operation limit");
  const daily = whole(body.daily_cents, max, 100_000_000, "Daily limit");
  const monthly = whole(body.monthly_cents, daily, 100_000_000, "Monthly limit");
  if (typeof body.optimize !== "boolean") throw invalid("Choose whether to apply automatic pauses.");
  const model = typeof body.ai_model === "string" ? body.ai_model.trim() : "";
  if (model && !/^[a-zA-Z0-9_.:-]{1,100}$/.test(model)) throw invalid("Enter an OpenAI model ID.");
  return { enabled: body.enabled, automatic: body.enabled && body.automatic, max_order_cents: max, daily_cents: daily, monthly_cents: monthly,
    optimize: body.optimize,
    minimum_clicks: whole(body.minimum_clicks, 1, 1000000, "Minimum measured clicks"),
    zero_conversion_cents: whole(body.zero_conversion_cents, 1, 100000000, "Zero-conversion threshold"),
    ai_model: model || null,
    max_variations: whole(body.max_variations ?? 100, 1, 1000, "Maximum text variations"),
    max_image_batch: whole(body.max_image_batch ?? 4, 1, 4, "Maximum image batch"),
    notifications: body.notifications !== false,
    background_reports: body.background_reports !== false,
  };
}

export function cpcOrder(body) {
  const unitCents = whole(body.unit_cents, 1, 100_000_000, "Price per click (cents)");
  return {
    creative_public_id: providerId(body.creative_public_id, "cpcr"),
    offer_id: whole(body.offer_id, 1, Number.MAX_SAFE_INTEGER, "Offer ID"),
    clicks: whole(body.clicks, 1, Math.floor(100_000_000 / unitCents), "Clicks"),
    price_per_click: unitCents / 100,
  };
}

export function prepareExecution(body) {
  const id = requiredUUID(body.id, "Request ID");
  const operation = body.operation;
  const scheduled = body.run_at != null;
  const runAt = scheduled ? new Date(body.run_at) : new Date();
  if (scheduled && (typeof body.run_at !== "string" || !Number.isFinite(runAt.getTime())))
    throw invalid("Choose a valid execution time.");
  const repeats = whole(body.repeats ?? 0, 0, 365, "Additional purchases");
  const intervalDays = repeats ? whole(body.interval_days, 1, 365, "Days between purchases") : null;
  if (repeats && operation !== "cpc_purchase") throw invalid("Recurring execution is available for fixed-price CPC purchases.");
  let provider;
  let amount = 0;
  if (operation === "cpl_purchase") {
    throw fault(422, "PROVIDER_PRICE_UNCAPPED", "OnlyTraffic sets the final CPL price during purchase. Place CPL orders in Studio, where you can authorize that price.");
  } else if (operation === "cpc_launch" || operation === "cpc_update") {
    amount = whole(body.budget_total_cents, 10000, 100000000, "Total budget (cents)");
    provider = {
      name: text(body.name, "Campaign name", 100),
      ...(operation === "cpc_launch"
        ? { creative_public_id: providerId(body.creative_public_id, "cpcr") }
        : { id: providerId(body.provider_id, "cpcp") }),
      max_bid_cents: whole(body.max_bid_cents, 10, 200, "Maximum bid (cents)"),
      budget_total_cents: amount,
      budget_daily_cents: whole(body.budget_daily_cents, 2000, Math.min(amount, 5000000), "Daily budget (cents)"),
      status: "active",
    };
  } else if (operation === "cpc_purchase") {
    if (body.approved_cpc_terms !== true) throw invalid("Accept the OnlyTraffic CPC placement terms for this order.");
    provider = { ...cpcOrder(body), approved_cpc_terms: true };
    amount = provider.clicks * body.unit_cents;
  } else {
    const prefixes = { cpc_pause: "cpcp", cpc_archive: "cpcp", cpc_stop: "cpco", cpl_cancel: "cplo" };
    if (!Object.hasOwn(prefixes, operation)) throw invalid("Choose a supported OnlyTraffic operation.");
    provider = { id: providerId(body.provider_id, prefixes[operation]) };
  }
  const asset = body.asset_id ? requiredUUID(body.asset_id, "Library asset") : null;
  return { id, operation, amount, runAt: runAt.toISOString(), payload: { provider, asset, scheduled: scheduled || repeats > 0, repeats, intervalDays } };
}

export function executionService({ db, actor, provider }) {
  const rpc = (name, args = {}) => result(db.rpc(name, { p_actor: actor, ...args }));
  async function tick() {
    const job = await rpc("np_claim_execution");
    if (!job) return null;
    let outcome;
    let id;
    let message;
    let sending = false;
    try {
      const payload = job.payload.provider;
      if (job.operation === "cpc_purchase") {
        const { approved_cpc_terms, ...quoteRequest } = payload;
        const quote = await provider.cpcQuote(quoteRequest);
        if (!quote.eligible || quote.total == null || Math.round(quote.total * 100) !== job.reservation_cents)
          throw fault(409, "QUOTE_CHANGED", "Quote or eligibility changed. Review a new quote.");
      }
      if (job.payload.automatic_pause) {
        const stats = await provider.campaignStats(payload.id);
        if (stats?.totals?.fans !== 0)
          throw fault(409, "MEASUREMENT_CHANGED", "The campaign no longer has a confirmed zero conversion count.");
      }
      await rpc("np_check_execution", { p_id: job.id });
      sending = true;
      id = await provider.execute(job.operation, payload);
      outcome = "submitted";
    } catch (error) {
      const rejected = ["ONLYTRAFFIC_SETUP_REQUIRED", "ONLYTRAFFIC_REJECTED", "ONLYTRAFFIC_ACCESS_DENIED", "ONLYTRAFFIC_RATE_LIMIT"].includes(error.code);
      outcome = sending && !rejected ? "review" : "failed";
      message = error.status ? error.message : "Execution stopped. Check the worker and provider before taking further action.";
    }
    return rpc("np_finish_execution", { p_id: job.id, p_status: outcome, p_provider_id: id ?? null, p_error: message ?? null });
  }
  return { tick };
}
