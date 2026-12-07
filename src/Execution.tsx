import { useEffect, useState } from "react";

type Api = (path: string, method?: string, body?: any) => Promise<any>;
const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const show = (value: string) => value.replaceAll("_", " ");
const defaults = {
  enabled: false, automatic: false, optimize: false,
  max_order_cents: 0, daily_cents: 0, monthly_cents: 0,
  minimum_clicks: 100, zero_conversion_cents: 5000,
  ai_model: "", max_variations: 100, max_image_batch: 4, notifications: true, background_reports: true,
};

export function ExecutionSettings({ api }: { api: Api }) {
  const [settings, setSettings] = useState<typeof defaults>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let mounted = true;
    api("/execution").then(({ settings: saved }) => {
      if (mounted) setSettings(saved || defaults);
    }, (error) => { if (mounted) setFeedback(error.message); });
    return () => { mounted = false; };
  }, [api]);
  return <section className="panel np-x-settings-strip">
    <h2>Media buying permissions</h2>
    {settings && <form className="np-x-form" onSubmit={async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const cents = (key: string) => Math.round(Number(form.get(key)) * 100);
      setBusy(true);
      setFeedback("");
      try {
        const { settings: saved } = await api("/execution/settings", "PUT", {
          enabled: form.has("enabled"), automatic: form.has("automatic"), optimize: form.has("optimize"),
          max_order_cents: cents("max_order_cents"), daily_cents: cents("daily_cents"), monthly_cents: cents("monthly_cents"),
          minimum_clicks: Number(form.get("minimum_clicks")), zero_conversion_cents: cents("zero_conversion_cents"),
          ai_model: form.get("ai_model"), max_variations: Number(form.get("max_variations")),
          max_image_batch: Number(form.get("max_image_batch")), notifications: form.has("notifications"),
          background_reports: form.has("background_reports"),
        });
        setSettings(saved);
        setFeedback("Permissions saved.");
      } catch (error) { setFeedback(error.message); }
      finally { setBusy(false); }
    }}>
      <label className="checkline"><input type="checkbox" name="enabled" defaultChecked={settings.enabled} />Authorize OnlyTraffic spending</label>
      <label className="checkline"><input type="checkbox" name="automatic" defaultChecked={settings.automatic} />Allow scheduled purchases and launches</label>
      <label className="checkline"><input type="checkbox" name="optimize" defaultChecked={settings.optimize} />Automatically pause zero-conversion campaigns</label>
      <div className="form-grid">
        {[["max_order_cents", "Per-operation commitment limit (USD)"], ["daily_cents", "Daily commitment limit (USD)"],
          ["monthly_cents", "Monthly commitment limit (USD)"], ["zero_conversion_cents", "Zero-conversion spend threshold (USD)"]].map(([key, title]) =>
            <label key={key}>{title}<input name={key} type="number" min={key === "zero_conversion_cents" ? ".01" : "0"} step=".01" defaultValue={settings[key] / 100} required /></label>)}
        <label>Minimum measured clicks<input name="minimum_clicks" type="number" min="1" defaultValue={settings.minimum_clicks} required /></label>
      </div>
      <details>
        <summary>Intelligence and background reports</summary>
        <div className="form-grid">
          <label>OpenAI text model ID<input name="ai_model" defaultValue={settings.ai_model || ""} placeholder="Server default" maxLength={100} /></label>
          <label>Maximum text variations<input name="max_variations" type="number" min="1" max="1000" defaultValue={settings.max_variations} required /></label>
          <label>Maximum image batch<input name="max_image_batch" type="number" min="1" max="4" defaultValue={settings.max_image_batch} required /></label>
        </div>
        <label className="checkline"><input type="checkbox" name="background_reports" defaultChecked={settings.background_reports} />Refresh wallet and reports in the worker</label>
        <label className="checkline"><input type="checkbox" name="notifications" defaultChecked={settings.notifications} />Notify me about submitted and uncertain operations</label>
      </details>
      <p>Limits apply to commitments submitted through Naughty Pilot. An active CPC campaign can continue spending its reserved budget until paused in OnlyTraffic.</p>
      <button className="button primary" disabled={busy}>Save permissions</button>
    </form>}
    {feedback && <p role="status">{feedback}</p>}
  </section>;
}

export function ExecutionPanel({ api, campaigns, orders, assetId, accounts = [] }: {
  api: Api; campaigns: any[]; orders: any[]; assetId?: string; accounts?: any[];
}) {
  const [options, setOptions] = useState<any>();
  const [snapshot, setSnapshot] = useState<any>();
  const [feedback, setFeedback] = useState("");
  const [connection, setConnection] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("cpc_launch");
  const [asset, setAsset] = useState(assetId || "");
  const [creativeCopy, setCreativeCopy] = useState("");
  const [page, setPage] = useState(1);
  const [quote, setQuote] = useState<any>();
  const [stats, setStats] = useState<any>();
  const [editCampaign, setEditCampaign] = useState<any>();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFeedback("");
    try { await action(); } catch (error) { setFeedback(error.message); }
    finally { setBusy(false); }
  }
  function fields(form: HTMLFormElement) {
    const data = new FormData(form);
    const cents = (key: string) => Math.round(Number(data.get(key)) * 100);
    return { name: data.get("name"), creative_public_id: data.get("creative_public_id"),
      budget_total_cents: cents("total"), budget_daily_cents: cents("daily"), max_bid_cents: cents("bid"),
      unit_cents: cents("unit"), offer_id: Number(data.get("offer_id")), clicks: Number(data.get("clicks")),
      approved_cpc_terms: data.has("terms"),
      repeats: Number(data.get("repeats")),
      interval_days: Number(data.get("interval_days")),
      run_at: data.get("run_at") ? new Date(String(data.get("run_at"))).toISOString() : undefined,
    };
  }
  async function queue(operation: string, data: Record<string, unknown>) {
    const { job } = await api("/execution", "POST", { ...data, operation, id: requestId });
    setRequestId(crypto.randomUUID());
    setFeedback(`Recorded ${show(job.operation)} · ${show(job.status)}. Check execution history for the provider result.`);
    if (!data.run_at) {
      try { await api("/execution/tick", "POST", {}); }
      finally { setSnapshot(await api("/execution")); }
    } else setSnapshot(await api("/execution"));
  }
  useEffect(() => {
    let mounted = true;
    api("/execution").then((value) => {
      if (mounted) setSnapshot(value);
    }, (error) => { if (mounted) setFeedback(error.message); });
    return () => { mounted = false; };
  }, [api]);
  const selectedAsset = snapshot?.assets.find((item: any) => item.id === asset);

  return <section className="panel">
    <h2>Execute in OnlyTraffic</h2>
    <div className="np-x-actions">
      <button className="button" disabled={busy} onClick={() => void run(async () => {
        setConnection("");
        const value = await api("/traffic/connection");
        setConnection(value.balance == null ? "Connected" : `Connected · ${money(value.balance * 100)} in wallet`);
      })}>Test connection</button>
      <button className="button" disabled={busy} onClick={() => void run(async () => {
        setOptions(await api(`/traffic/buying-options?page=${page}`));
      })}>Load CPC buying options</button>
      <button className="button" disabled={busy} onClick={() => void run(async () => setSnapshot(await api("/execution")))}>Refresh execution history</button>
    </div>
    {connection && <p role="status">{connection}</p>}
    {options && <>
      <label>Provider results page<input type="number" min="1" max={options.pages} value={page} onChange={(event) => setPage(Number(event.target.value))} /></label>
      <form className="np-x-form" onChange={() => setQuote(undefined)} onSubmit={(event) => {
        event.preventDefault();
        const data = fields(event.currentTarget);
        void run(() => queue(mode, { ...data, asset_id: asset || undefined }));
      }}>
        <label>Operation<select value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="cpc_launch">Launch a budgeted CPC campaign</option><option value="cpc_purchase">Buy a fixed number of clicks</option>
        </select></label>
        <label>OnlyTraffic creative<select name="creative_public_id" required defaultValue="">
          <option value="" disabled>Select an approved creative</option>
          {options.creatives.filter((item: any) => item.status === "active").map((item: any) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
        </select></label>
        <label>Content Library reference<select value={asset} onChange={(event) => setAsset(event.target.value)}>
          <option value="">None</option>
          {snapshot?.assets.map((item: any) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        {selectedAsset?.imageUrl && <img width="175" src={selectedAsset.imageUrl} alt={selectedAsset.title} />}
        {selectedAsset && <p className="np-x-copy">{selectedAsset.caption || selectedAsset.url}</p>}
        {mode === "cpc_launch" ? <div className="form-grid">
          <label>Campaign name<input name="name" maxLength={100} defaultValue={selectedAsset?.title?.slice(0, 100)} required /></label>
          <label>Total budget (USD)<input name="total" type="number" min="100" step=".01" required /></label>
          <label>Daily budget (USD)<input name="daily" type="number" min="20" step=".01" required /></label>
          <label>Maximum bid per click (USD)<input name="bid" type="number" min=".10" max="2" step=".01" required /></label>
        </div> : <>
          <label>CPC offer<select name="offer_id" required defaultValue="">
            <option value="" disabled>Select an offer</option>
            {options.offers.map((item: any) => <option key={item.id} value={item.id}>{item.source || "Offer"} {item.id}</option>)}
          </select></label>
          <label>Clicks<input name="clicks" type="number" min="1" required /></label>
          <label>Price per click (USD)<input name="unit" type="number" min=".01" step=".01" required /></label>
          <button type="button" className="button" disabled={busy} onClick={(event) => {
            const data = fields(event.currentTarget.form);
            void run(async () => setQuote(await api("/traffic/cpc-quote", "POST", data)));
          }}>Get CPC quote</button>
          {quote && <p role="status">{quote.eligible ? "Eligible" : "Ineligible"} · {quote.total == null ? "Price unavailable" : money(quote.total * 100)} {quote.errors?.map(show).join(", ")}</p>}
          <label className="checkline"><input name="terms" type="checkbox" required />I accept the OnlyTraffic CPC placement terms</label>
          <label>Additional purchases<input name="repeats" type="number" min="0" max="365" defaultValue="0" /></label>
          <label>Days between purchases<input name="interval_days" type="number" min="1" max="365" defaultValue="7" /></label>
        </>}
        <label>Schedule (optional, local time)<input name="run_at" type="datetime-local" /></label>
        <button className="button primary" disabled={busy || (mode === "cpc_purchase" && !quote?.eligible)}>Queue {mode === "cpc_launch" ? "launch" : "purchase"}</button>
      </form>
      <details><summary>CPC orders and CPL payment records</summary>
        <ul>{options.orders.map((order: any) => <li key={order.order_id}>{order.order_id} · {order.status}{" "}
          <button className="button" disabled={busy} onClick={() => void run(() => queue("cpc_stop", { provider_id: order.order_id }))}>Stop CPC order</button></li>)}</ul>
        {options.payments.length ? <div className="table-scroll"><table>
          <thead><tr><th>Order</th><th>Type</th><th>Amount</th><th>Date</th></tr></thead>
          <tbody>{options.payments.map((payment: any, index: number) => <tr key={payment.wallet_tx_uuid || index}>
            <td>{payment.order_id}</td><td>{show(payment.type || "unknown")}</td>
            <td>{payment.amount == null ? "—" : money(payment.amount * 100)}</td>
            <td>{payment.date ? new Date(payment.date).toLocaleString() : "—"}</td>
          </tr>)}</tbody>
        </table></div> : <p>No CPL payments on this page.</p>}
      </details>
    </>}
    {snapshot?.assets.some((item: any) => item.imageUrl) && accounts.length > 0 && <details>
      <summary>Submit a library image for OnlyTraffic review</summary>
      <form className="np-x-form" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void run(async () => {
          const { id } = await api("/traffic/creatives", "POST", {
            asset_id: fields.get("asset_id"), of_account_id: Number(fields.get("of_account_id")),
            name: fields.get("name"), description: fields.get("description"),
          });
          setFeedback(`OnlyTraffic received creative ${id}. Load buying options after the provider marks it active.`);
        });
      }}>
        <label>Library image<select name="asset_id" defaultValue={assetId || ""} required>
          <option value="" disabled>Select a generated image</option>
          {snapshot.assets.filter((item: any) => item.imageUrl).map((item: any) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <label>Creative account<select name="of_account_id" defaultValue="" required>
          <option value="" disabled>Select an OnlyFans account</option>
          {accounts.map((account) => <option key={account.id} value={account.id}>{account.username}</option>)}
        </select></label>
        <label>Creative name<input name="name" maxLength={255} defaultValue={snapshot.assets.find((item: any) => item.id === assetId)?.title} required /></label>
        <label>Copy from Content Library<select value="" onChange={(event) => {
          const item = snapshot.assets.find((entry: any) => entry.id === event.target.value);
          if (item) setCreativeCopy(item.caption.slice(0, 2000));
        }}>
          <option value="">Select copy to prefill</option>
          {snapshot.assets.filter((item: any) => !item.imageUrl && item.caption).map((item: any) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <label>Public creative copy<textarea name="description" maxLength={2000} value={creativeCopy} onChange={(event) => setCreativeCopy(event.target.value)} required /></label>
        <button className="button" disabled={busy}>Submit creative to OnlyTraffic</button>
      </form>
    </details>}
    <details><summary>Manage provider campaigns</summary>
      <ul>{campaigns.map((campaign) => <li key={campaign.id}>{campaign.name || campaign.id} · {campaign.status}{" "}
        <button className="button" disabled={busy} onClick={() => void run(() => queue("cpc_pause", { provider_id: campaign.id }))}>Pause</button>{" "}
        <button className="button" disabled={busy} onClick={() => setEditCampaign(campaign)}>Update budget or resume</button>{" "}
        <button className="button" disabled={busy} onClick={() => {
          if (window.confirm(`Archive ${campaign.name || campaign.id} in OnlyTraffic?`))
            void run(() => queue("cpc_archive", { provider_id: campaign.id }));
        }}>Archive</button>{" "}
        <button className="button" disabled={busy} onClick={() => void run(async () => setStats(await api(`/traffic/cpc-stats/${campaign.id}`)))}>Performance</button>
      </li>)}</ul>
      {editCampaign && <form className="np-x-form" key={editCampaign.id} onSubmit={(event) => {
        event.preventDefault();
        const data = fields(event.currentTarget);
        void run(() => queue("cpc_update", { ...data, provider_id: editCampaign.id }));
      }}>
        <h3>Update and activate {editCampaign.name || editCampaign.id}</h3>
        <label>Campaign name<input name="name" defaultValue={editCampaign.name} maxLength={100} required /></label>
        <label>Total budget (USD)<input name="total" type="number" min="100" step=".01" required /></label>
        <label>Daily budget (USD)<input name="daily" type="number" min="20" step=".01" required /></label>
        <label>Maximum bid per click (USD)<input name="bid" type="number" min=".10" max="2" step=".01" required /></label>
        <p>The full selected budget is reserved against your limits.</p>
        <button className="button primary" disabled={busy}>Queue update and activation</button>
      </form>}
      {stats && <section aria-label="Campaign performance">
        <h3>Lifetime performance · {stats.campaign_id}</h3>
        <dl>{[["Impressions", stats.totals?.impressions], ["Clicks", stats.totals?.clicks], ["Spend", stats.totals?.spend_cents == null ? null : money(stats.totals.spend_cents)],
          ["Budget used", stats.totals?.budget_used_pct == null ? null : `${stats.totals.budget_used_pct}%`],
          ["Subscribers", stats.totals?.fans], ["Revenue", stats.totals?.revenue_cents == null ? null : money(stats.totals.revenue_cents)]].map(([label, value]) =>
            <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}</dl>
      </section>}
      <ul>{orders.filter((order) => ["waiting", "accepted"].includes(order.status)).map((order) => <li key={order.id}>{order.source || order.id} · {order.status}{" "}
        <button className="button" disabled={busy} onClick={() => {
          if (window.confirm(`Cancel CPL order ${order.id} in OnlyTraffic?`))
            void run(() => queue("cpl_cancel", { provider_id: order.id }));
        }}>Cancel CPL order</button>
      </li>)}</ul>
    </details>
    <h3>Execution history</h3>
    {!snapshot?.jobs.length && <p>No execution records yet.</p>}
    {snapshot?.jobs.map((job: any) => <article key={job.id}>
      <p>{show(job.operation)} · {show(job.status)} · {money(job.reservation_cents)}{job.provider_id && ` · ${job.provider_id}`}</p>
      {job.provider_synced_at && <p>Provider status {job.provider_status ? show(job.provider_status) : "unavailable"} · {new Date(job.provider_synced_at).toLocaleString()}</p>}
      {job.status === "queued" && <p>{new Date(job.run_at).toLocaleString()}{" "}
        <button className="button" disabled={busy} onClick={() => void run(async () => {
          await api(`/execution/${job.id}/cancel`, "POST", {});
          setSnapshot(await api("/execution"));
        })}>Cancel queued operation</button></p>}
      {job.error && <p>{job.error}</p>}
      {job.status === "review" && <form className="np-x-form" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const provider_id = String(data.get("provider_id")).trim();
        void run(async () => {
          await api(`/execution/${job.id}/reconcile`, "POST", { found: Boolean(provider_id), provider_id, note: data.get("note") });
          setSnapshot(await api("/execution"));
        });
      }}>
        <label>Provider ID (leave blank only if verified absent in Studio)<input name="provider_id" /></label>
        <label>Reconciliation evidence<input name="note" required maxLength={300} /></label>
        <button className="button" disabled={busy}>Record reconciliation</button>
      </form>}
    </article>)}
    {snapshot?.report && <details><summary>Latest wallet and optimization report</summary>
      <p>{new Date(snapshot.report.synced_at).toLocaleString()} · Wallet {snapshot.report.snapshot.wallet == null ? "—" : money(snapshot.report.snapshot.wallet * 100)}</p>
      {snapshot.report.snapshot.totalPages > snapshot.report.snapshot.pagesScanned && <p>Analyzed the first {snapshot.report.snapshot.pagesScanned} provider pages.</p>}
      <div className="table-scroll"><table>
        <thead><tr><th>Campaign</th><th>Cost per click</th><th>Conversion rate</th><th>Cost per subscriber</th><th>Revenue less ad spend</th><th>Action</th></tr></thead>
        <tbody>{snapshot.report.snapshot.campaigns.map((item: any) => <tr key={item.id}>
          <td>{item.name || item.id}</td>
          <td>{item.costPerClickCents == null ? "—" : money(item.costPerClickCents)}</td>
          <td>{item.conversionRate == null ? "—" : `${(item.conversionRate * 100).toFixed(2)}%`}</td>
          <td>{item.acquisitionCostCents == null ? "—" : money(item.acquisitionCostCents)}</td>
          <td>{item.profitCents == null ? "—" : money(item.profitCents)}</td>
          <td>{item.shouldPause ? "Meets pause rule" : "—"}</td>
        </tr>)}</tbody>
      </table></div>
    </details>}
    {feedback && <p role="status">{feedback}</p>}
  </section>;
}

export function ImageStudio({ api, onAsset }: { api: Api; onAsset: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [assets, setAssets] = useState<{ id: string; title: string; url: string }[]>([]);
  return <section className="panel np-x-settings-strip">
    <h2>Generate campaign images</h2>
    <form className="np-x-form" onSubmit={async (event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      setBusy(true);
      setError("");
      try {
        const result = await api("/content/images", "POST", {
          title: fields.get("title"), prompt: fields.get("prompt"), size: fields.get("size"), count: Number(fields.get("count")),
        });
        setAssets(result.assets);
      } catch (failure) { setError(failure.message); }
      finally { setBusy(false); }
    }}>
      <label>Asset title<input name="title" maxLength={90} required /></label>
      <label>Image brief<textarea name="prompt" maxLength={6000} rows={4} required /></label>
      <label>Format<select name="size"><option value="1024x1024">Square</option><option value="1024x1536">Portrait</option><option value="1536x1024">Landscape</option></select></label>
      <label>Images per batch<input name="count" type="number" min="1" max="4" defaultValue="1" required /></label>
      <button className="button primary" disabled={busy}>{busy ? "Generating…" : "Generate and save images"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <div className="np-x-actions">{assets.map((asset) => <figure key={asset.id}>
      <img width="175" src={asset.url} alt={asset.title} />
      <figcaption>{asset.title}</figcaption>
      <div className="np-x-actions">
        <a className="button" href={asset.url} download={`${asset.title}.png`}>Download</a>
        <button className="button" onClick={() => onAsset(asset.id)}>Use in Traffic Engine</button>
      </div>
    </figure>)}</div>
  </section>;
}
