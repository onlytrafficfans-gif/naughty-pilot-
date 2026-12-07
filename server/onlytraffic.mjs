import { fault } from "./founder/supabase.mjs";

const base = "https://studio-api.onlytraffic.com/api/external/v1";
const integer = (value) => /^\d+$/.test(value ?? "") && Number.isSafeInteger(Number(value)) && Number(value) > 0;
const numeric = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function createOnlyTraffic({ key = process.env.NP_ONLYTRAFFIC_API_KEY, fetchImpl = globalThis.fetch } = {}) {
  async function request(path, query = {}, body) {
    if (!key) throw fault(503, "ONLYTRAFFIC_SETUP_REQUIRED", "Set NP_ONLYTRAFFIC_API_KEY on the server to connect OnlyTraffic.");
    const url = new URL(base + path);
    url.search = new URLSearchParams(query).toString();
    const multipart = body instanceof FormData;
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { "X-API-Key": key, Accept: "application/json", ...(body && !multipart ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { method: "POST", body: multipart ? body : JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw fault(502, "ONLYTRAFFIC_UNAVAILABLE", "OnlyTraffic is temporarily unreachable.");
    }
    if ([401, 403].includes(response.status))
      throw fault(503, "ONLYTRAFFIC_ACCESS_DENIED", "OnlyTraffic rejected the server key or its permissions.");
    const envelope = await response.json().catch(() => null);
    if (response.status === 429 && envelope?.error !== "action_in_progress")
      throw fault(429, "ONLYTRAFFIC_RATE_LIMIT", "OnlyTraffic rate limit reached. Try again later.");
    if (body && [400, 402, 404, 409, 422, 426].includes(response.status) && envelope?.success === false) {
      const detail = typeof envelope.error === "string" && /^[a-z0-9_]+$/.test(envelope.error) ? envelope.error : "request_rejected";
      throw fault(response.status, "ONLYTRAFFIC_REJECTED", `OnlyTraffic rejected the request (${detail}).`);
    }
    if (!response.ok || envelope?.success !== true || envelope.data == null)
      throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic could not return the requested data.");
    return envelope;
  }
  const get = (path, query) => request(path, query);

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
    async connection() {
      const { data } = await get("/account/info");
      return { connected: true, balance: numeric(data.balance) };
    },
    async buyingOptions(page) {
      if (!integer(page)) throw fault(400, "INVALID_INPUT", "Enter a valid page number.");
      const [creatives, offers, orders, payments] = await Promise.all([
        get("/cpc/creatives", { page }), get("/cpc/offers", { page }),
        get("/cpc/orders", { page }), get("/cpl/payments", { page }),
      ]);
      if (![creatives, offers, orders, payments].every(({ data }) => Array.isArray(data)))
        throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic returned an unexpected buying report.");
      return {
        creatives: creatives.data.map(({ public_id, internal_name, display_name, status }) => ({ id: public_id, name: internal_name || display_name, status })),
        offers: offers.data,
        orders: orders.data,
        payments: payments.data,
        pages: Math.max(1, ...[creatives, offers, orders, payments].map((value) => value.pagination?.total_pages || 0)),
      };
    },
    async cpcQuote(provider) {
      const { data } = await get("/cpc/orders/quote", provider);
      if (typeof data.eligible !== "boolean") throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic returned an invalid CPC quote.");
      return { eligible: data.eligible, total: numeric(data.pricing?.total_cost),
        unitPrice: numeric(data.pricing?.price_per_click),
        errors: Array.isArray(data.errors) ? data.errors.filter((item) => typeof item === "string") : [] };
    },
    async campaignStats(id) {
      if (typeof id !== "string" || !/^cpcp_[a-z0-9_]+$/.test(id))
        throw fault(400, "INVALID_INPUT", "Choose a valid CPC campaign.");
      return (await get(`/cpc/campaigns/${id}/stats`)).data;
    },
    async executionStatus(operation, id) {
      const isCpl = operation === "cpl_cancel";
      const isCpcOrder = ["cpc_purchase", "cpc_stop"].includes(operation);
      const prefix = isCpl ? "cplo" : isCpcOrder ? "cpco" : "cpcp";
      if (typeof id !== "string" || !new RegExp(`^${prefix}_[a-z0-9_]+$`).test(id))
        throw fault(400, "INVALID_INPUT", "Choose a valid order or campaign.");
      const path = isCpl ? "/cpl/orders" : isCpcOrder ? "/cpc/orders" : "/cpc/campaigns";
      const field = isCpl || isCpcOrder ? "order_id" : "campaign_id";
      const { data } = await get(path, { [field]: id });
      if (!Array.isArray(data)) throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic returned an unexpected status report.");
      const item = data.find((row) => row[field] === id);
      return item ? { id, status: item.status } : null;
    },
    async submitCreative({ accountId, name, description, image }) {
      const form = new FormData();
      form.set("of_account_id", String(accountId));
      form.set("display_name", name);
      form.set("description", description);
      form.set("link_type", "tracking");
      form.append("images[]", new Blob([image], { type: "image/png" }), "creative.png");
      const { data } = await request("/cpc/creatives", {}, form);
      if (typeof data.public_id !== "string" || !/^cpcr_[a-z0-9_]+$/.test(data.public_id))
        throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic did not confirm a creative ID. Check Studio before retrying.");
      return data.public_id;
    },
    async execute(operation, provider) {
      const paths = {
        cpc_launch: "/cpc/campaigns",
        cpc_update: `/cpc/campaigns/${provider.id}/settings`,
        cpc_purchase: "/cpc/orders",
        cpc_pause: `/cpc/campaigns/${provider.id}/settings`,
        cpc_archive: `/cpc/campaigns/${provider.id}/archive`,
        cpc_stop: `/cpc/orders/${provider.id}/stop`,
        cpl_cancel: `/cpl/orders/${provider.id}/cancel`,
      };
      if (!Object.hasOwn(paths, operation)) throw fault(400, "INVALID_INPUT", "Unsupported provider operation.");
      const { id: resourceId, ...fields } = provider;
      const payload = operation === "cpc_pause" ? { status: "paused" } :
        resourceId && operation !== "cpc_update" ? {} : fields;
      const { data } = await request(paths[operation], {}, payload);
      const id = data.campaign_id || data.order_id;
      if (typeof id !== "string" || !/^[a-z0-9_]+$/.test(id) || (provider.id && id !== provider.id))
        throw fault(502, "ONLYTRAFFIC_BAD_RESPONSE", "OnlyTraffic did not confirm the expected resource ID.");
      return id;
    },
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
