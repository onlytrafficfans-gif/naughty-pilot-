import { fault } from "./founder/supabase.mjs";

const base = "https://studio-api.onlytraffic.com/api/external/v1";
const integer = (value) => /^\d+$/.test(value ?? "") && Number.isSafeInteger(Number(value)) && Number(value) > 0;
const numeric = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function createOnlyTraffic({ key = process.env.NP_ONLYTRAFFIC_API_KEY, fetchImpl = globalThis.fetch } = {}) {
  async function get(path, query = {}) {
    if (!key) throw fault(503, "ONLYTRAFFIC_SETUP_REQUIRED", "Set NP_ONLYTRAFFIC_API_KEY on the server to connect OnlyTraffic.");
    const url = new URL(base + path);
    url.search = new URLSearchParams(query).toString();
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { "X-API-Key": key, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw fault(502, "ONLYTRAFFIC_UNAVAILABLE", "OnlyTraffic is temporarily unreachable.");
    }
    if ([401, 403].includes(response.status))
      throw fault(503, "ONLYTRAFFIC_ACCESS_DENIED", "OnlyTraffic rejected the server key or its permissions.");
    if (response.status === 429)
      throw fault(429, "ONLYTRAFFIC_RATE_LIMIT", "OnlyTraffic rate limit reached. Try again later.");
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.success !== true || body.data == null)
      throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic could not return the requested data.");
    return body;
  }

  async function campaignReport(page = 1) {
    if (!integer(page)) throw fault(400, "INVALID_INPUT", "Enter a valid page number.");
    const report = await get("/cpc/campaigns", { page });
    if (!Array.isArray(report.data))
      throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic returned an unexpected campaign list.");
    return {
      campaigns: report.data.map(({ campaign_id, name, status, stats }) => ({
        id: campaign_id, name, status,
        impressions: numeric(stats?.impressions),
        clicks: numeric(stats?.clicks),
        spendCents: numeric(stats?.spend_cents),
        fans: numeric(stats?.fans),
        revenueCents: numeric(stats?.revenue_cents),
      })),
      totalPages: report.pagination?.total_pages,
    };
  }

  return {
    campaignReport,
    async overview(page) {
      if (!integer(page)) throw fault(400, "INVALID_INPUT", "Enter a valid page number.");
      const [account, offers, campaigns, accounts, orders] = await Promise.all([
        get("/account/info"),
        get("/cpl/offers", { page }),
        campaignReport(page),
        get("/accounts", { page_size: "100" }),
        get("/cpl/orders", { page }),
      ]);
      if (![offers, accounts, orders].every(({ data }) => Array.isArray(data)))
        throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic returned an unexpected list.");
      return {
        balance: numeric(account.data.balance),
        accounts: accounts.data.map(({ of_account_id, username }) => ({ id: of_account_id, username })),
        orders: orders.data.map(({ order_id, source, status, goal, quantity_ordered, quantity_delivered, total_spent }) => ({
          id: order_id, source, status, goal,
          ordered: numeric(quantity_ordered), delivered: numeric(quantity_delivered), total: numeric(total_spent),
        })),
        offers: offers.data.map(({ id, source, min_quantity, max_quantity, prices }) => ({
          id, source, min_quantity, max_quantity,
          prices: Array.isArray(prices) ? prices.map(({ min_quantity, price }) => ({ min_quantity, price: numeric(price) })) : [],
        })),
        campaigns: campaigns.campaigns,
        page: Number(page),
        totalPages: Math.max(1, offers.pagination?.total_pages || 0, campaigns.totalPages || 0, orders.pagination?.total_pages || 0),
        campaignsComplete: Number(page) === 1 && Number.isInteger(campaigns.totalPages) && campaigns.totalPages <= 1,
      };
    },
    async quote({ offer_id, of_account_id, quantity, campaign_type, trial_days }) {
      if (![offer_id, of_account_id, quantity].every(integer) ||
          !["free", "paid", "paid_trial"].includes(campaign_type) ||
          (campaign_type === "paid_trial" && ![1, 3, 7, 14, 30, 90, 180, 360].includes(Number(trial_days))))
        throw fault(400, "INVALID_INPUT", "Provide the offer, OnlyFans account, quantity and page type.");
      const params = { offer_id, of_account_id, quantity, campaign_type };
      if (campaign_type === "paid_trial") params.trial_days = trial_days;
      const { data } = await get("/cpl/orders/quote", params);
      if (typeof data.eligible !== "boolean")
        throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic returned an unexpected quote.");
      return {
        eligible: data.eligible,
        total: numeric(data.pricing?.total_cost),
        unitPrice: numeric(data.pricing?.price_per_fan),
        errors: Array.isArray(data.errors) ? data.errors.filter((item) => typeof item === "string") : [],
        warnings: Array.isArray(data.warnings) ? data.warnings.filter((item) => typeof item === "string") : [],
      };
    },
  };
}
