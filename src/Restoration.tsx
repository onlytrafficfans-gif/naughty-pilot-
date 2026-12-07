import { useEffect, useState } from "react";
import { computeForecast, DEFAULT_ASSUMPTIONS } from "./lib/forecastEngine";
import { ExecutionPanel } from "./Execution";

type Api = (path: string, method?: string, body?: unknown) => Promise<any>;
const usd = (value: number | null | undefined) => value == null ? "—" :
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const number = (value: number | null | undefined) => value?.toLocaleString() ?? "—";
const label = (value: string) => value.replaceAll("_", " ");

export function TrafficEngine({ api, assetId }: { api: Api; assetId?: string }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<any>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [offer, setOffer] = useState("");
  const [pageType, setPageType] = useState("paid");
  const [quote, setQuote] = useState<any>();
  const [quoteError, setQuoteError] = useState("");
  const [pricing, setPricing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError("");
    setData(undefined);
    api(`/traffic/onlytraffic?page=${page}`).then((value) => {
      if (!cancelled) setData(value);
    }, (failure) => {
      if (!cancelled) setError(failure.message);
    });
    return () => { cancelled = true; };
  }, [api, page, reload]);

  async function preview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => fields.set(key, String(value)));
    setPricing(true);
    setQuote(undefined);
    setQuoteError("");
    try {
      setQuote(await api(`/traffic/onlytraffic/quote?${fields}`));
    } catch (failure) {
      setQuoteError(failure.message);
    } finally {
      setPricing(false);
    }
  }

  return <div className="np-x-stack">
    <section className="panel">
      <div className="panel-heading">
        <h2>OnlyTraffic Studio</h2>
        <a className="button" href="https://studio.onlytraffic.com/" target="_blank" rel="noreferrer">Open Studio</a>
      </div>
      {error ? <p role="alert">{error}</p> : !data ? <p role="status">Loading OnlyTraffic data…</p> :
        <p>Wallet balance <strong>{usd(data.balance)}</strong></p>}
      <button className="button" onClick={() => setReload((value) => value + 1)}>Refresh OnlyTraffic</button>
    </section>
    {data && <>
      <section className="panel">
        <h2>CPL offers</h2>
        {data.offers.length ? <div className="table-scroll"><table>
          <thead><tr><th>Source</th><th>Minimum subscribers</th><th>Price tiers per subscriber</th><th>Quote</th></tr></thead>
          <tbody>{data.offers.map((item: any) => <tr key={item.id}>
            <td>{item.source || "Source unavailable"}</td><td>{number(item.min_quantity)}</td>
            <td>{item.prices.length ? item.prices.map((tier: any) => `${number(tier.min_quantity)}+ at ${usd(tier.price)}`).join(", ") : "—"}</td>
            <td><button className="button" onClick={() => { setOffer(String(item.id)); setQuote(undefined); }}>Select offer {item.id}</button></td>
          </tr>)}</tbody>
        </table></div> : <p>No CPL offers on this page.</p>}
        <form className="np-x-form" onSubmit={preview}>
          <fieldset disabled={pricing}>
            <legend>Preview an order</legend>
            <label>Offer ID<input name="offer_id" type="number" min="1" value={offer} onChange={(event) => setOffer(event.target.value)} required /></label>
            <label>OnlyFans account<select name="of_account_id" required defaultValue="">
              <option value="" disabled>Select an account</option>
              {data.accounts.map((account: any) => <option key={account.id} value={account.id}>{account.username}</option>)}
            </select></label>
            <label>Subscribers<input name="quantity" type="number" min="1" required /></label>
            <label>Campaign type<select name="campaign_type" value={pageType} onChange={(event) => setPageType(event.target.value)}>
              <option value="paid">Paid page</option><option value="free">Free page</option><option value="paid_trial">Paid page with trial</option>
            </select></label>
            {pageType === "paid_trial" && <label>Trial days<select name="trial_days">{[1, 3, 7, 14, 30, 90, 180, 360].map((days) => <option key={days}>{days}</option>)}</select></label>}
            <button className="button primary">{pricing ? "Checking price…" : "Get OnlyTraffic quote"}</button>
          </fieldset>
        </form>
        {quoteError && <p role="alert">{quoteError}</p>}
        {quote && <div role="status">
          <p>{quote.eligible ? "Eligible" : "Ineligible"} · {usd(quote.total)} total · {usd(quote.unitPrice)} per subscriber</p>
          {quote.errors.map((item: string) => <p key={item}>{label(item)}</p>)}
          {quote.warnings.map((item: string) => <p key={item}>{label(item)}</p>)}
          <p>OnlyTraffic determines the final CPL price at purchase. Review and authorize that amount in Studio.</p>
          <a href="https://studio.onlytraffic.com/" target="_blank" rel="noreferrer">Place an eligible CPL order in Studio</a>
        </div>}
      </section>
      <section className="panel">
        <h2>CPL orders</h2>
        {data.orders.length ? <div className="table-scroll"><table>
          <thead><tr><th>Source</th><th>Status</th><th>Goal</th><th>Ordered</th><th>Delivered</th><th>Provider amount</th></tr></thead>
          <tbody>{data.orders.map((item: any) => <tr key={item.id}>
            <td>{item.source || item.id}</td><td>{item.status}</td>
            <td>{item.goal ? label(item.goal) : "—"}</td><td>{number(item.ordered)}</td><td>{number(item.delivered)}</td>
            <td>{usd(item.total)} {item.total == null ? "" : item.status === "completed" ? "delivered spend" : "provider reported"}</td>
          </tr>)}</tbody>
        </table></div> : <p>No CPL orders on this page.</p>}
      </section>
      <section className="panel">
        <h2>CPC campaigns</h2>
        {data.campaigns.length ? <div className="table-scroll"><table>
          <thead><tr><th>Campaign</th><th>Status</th><th>Impressions</th><th>Clicks</th><th>Spend</th><th>Subscribers</th><th>Revenue</th></tr></thead>
          <tbody>{data.campaigns.map((item: any) => <tr key={item.id}>
            <td>{item.name || item.id}</td><td>{item.status}</td>
            <td>{number(item.impressions)}</td><td>{number(item.clicks)}</td>
            <td>{usd(item.spendCents == null ? null : item.spendCents / 100)}</td>
            <td>{number(item.fans)}</td><td>{usd(item.revenueCents == null ? null : item.revenueCents / 100)}</td>
          </tr>)}</tbody>
        </table></div> : <p>No CPC campaigns on this page.</p>}
      </section>
      <div className="np-x-actions">
        <button className="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page} of {data.totalPages}</span>
        <button className="button" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </>}
    <ExecutionPanel api={api} assetId={assetId} accounts={data?.accounts} campaigns={data?.campaigns || []} orders={data?.orders || []} />
  </div>;
}

export type Run = { id: string; created_at: string; result: { tool: string; output: any } };
export function Intelligence({ api, tool, brief, onDraft, initialRun }: {
  api: Api; tool: string; brief: string; onDraft: (name: string) => void; initialRun?: Run;
}) {
  const [selected, setSelected] = useState(tool);
  const [prompt, setPrompt] = useState(brief);
  const [catalog, setCatalog] = useState<{ skills: { id: string; name: string }[]; history: Run[] }>({ skills: [], history: [] });
  const [run, setRun] = useState(initialRun);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [landing, setLanding] = useState<any>();
  const [forecast, setForecast] = useState<ReturnType<typeof computeForecast>>();

  useEffect(() => {
    let cancelled = false;
    api("/intelligence").then((value) => {
      if (!cancelled) setCatalog(value);
    }, (failure) => {
      if (!cancelled) setError(failure.message);
    });
    return () => { cancelled = true; };
  }, [api]);

  async function execute(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  const output = run?.result.output;
  const contentText = output?.text || output?.copy?.join("\n\n") || "";
  return <div className="np-x-stack">
    <section className="panel">
      <h2>{tool === "creative" ? "Generate content" : "Run intelligence"}</h2>
      <form className="np-x-form" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setSaved(false);
        void execute(async () => {
          const result = await api("/intelligence", "POST", { tool: selected, brief: prompt, count: Number(fields.get("count")) });
          setRun(result.run);
          setCatalog((previous) => ({ ...previous, history: [result.run, ...previous.history].slice(0, 30) }));
        });
      }}>
        <label>Tool<select value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="campaign">Campaign plan</option><option value="creative">Creative copy</option><option value="optimize">Optimize Everything</option>
          {catalog.skills.map((skill) => <option key={skill.id} value={skill.id}>{skill.name}</option>)}
        </select></label>
        <label>Brief<textarea rows={5} value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={6000} required /></label>
        <label>Variations<input name="count" type="number" min="1" defaultValue="1" required /></label>
        <button className="button primary" disabled={busy}>{busy ? "Working…" : "Run tool"}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {output && <div className="np-x-result">
        <h3>{output.objective || "Generated result"}</h3>
        {output.audienceNotes && <p>{output.audienceNotes}</p>}
        {output.summary && <p>{output.summary}</p>}
        {output.text && <p className="np-x-copy">{output.text}</p>}
        {output.adCopy?.map((item: any, index: number) => <article key={index}><strong>{item.variant}</strong><p>{item.hook} {item.cta}</p></article>)}
        {["recommendations", "copy", "risks"].map((key) => Array.isArray(output[key]) && output[key].length > 0 && <div key={key}>
          <h4>{key === "copy" ? "Creative copy" : key === "risks" ? "Risks" : "Recommendations"}</h4>
          <ul>{output[key].map((item: string, index: number) => <li key={index}>{item}</li>)}</ul>
        </div>)}
        {output.adCopy && <button className="button" onClick={() => onDraft(String(output.objective || "").slice(0, 100))}>Open tracked campaign draft</button>}
        {contentText && <button className="button" disabled={busy || saved} onClick={() => void execute(async () => {
          await api(`/intelligence/${run.id}/save-copy`, "POST", {});
          setSaved(true);
        })}>{saved ? "Saved to Content Library" : "Save copy to Content Library"}</button>}
      </div>}
    </section>
    <section className="panel">
      <h2>Landing page analysis</h2>
      <form className="np-x-form" onSubmit={(event) => {
        event.preventDefault();
        const url = new FormData(event.currentTarget).get("url");
        setLanding(undefined);
        void execute(async () => setLanding(await api("/intelligence/landing-page", "POST", { url })));
      }}>
        <label>Public landing page URL<input name="url" type="url" placeholder="https://example.com" required /></label>
        <button className="button" disabled={busy}>Analyze page</button>
      </form>
      {landing && <div className="np-x-result">
        <h3>{landing.title || landing.url}</h3><p>{landing.description}</p>
        <p>HTML fetch: {number(landing.checks?.serverFetchMs)} ms · {number(landing.checks?.documentBytes)} bytes</p>
        <p>Mobile viewport {landing.checks?.hasViewport ? "present" : "missing"} · Canonical tag {landing.checks?.hasCanonical ? "present" : "missing"} · H1 {landing.checks?.hasPrimaryHeading ? "present" : "missing"}</p>
        <p>Calls to action found: {landing.callsToAction?.join(", ") || "None detected"}</p>
        <button className="button" onClick={() => {
          setSelected("campaign");
          setPrompt(`Draft a campaign for ${landing.url}. Page evidence: ${JSON.stringify({ title: landing.title, description: landing.description, headings: landing.headings, callsToAction: landing.callsToAction, checks: landing.checks })}`.slice(0, 6000));
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}>Use analysis in campaign brief</button>
      </div>}
    </section>
    <section className="panel">
      <h2>Forecast</h2>
      <form className="np-x-form" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const value = (key: string) => Number(fields.get(key));
        setForecast(computeForecast({ ...DEFAULT_ASSUMPTIONS, totalBudget: value("budget"), subscriptionPrice: value("price"), refundRatePct: 0 }, [{
          id: "planned-source", name: "Planned traffic source", enabled: true, allocationPct: 100,
          cpc: value("cpc"), clickToLandingPct: value("arrival"), landingToPaidPct: value("rate"), uncertaintyPct: 0,
        }]));
      }}>
        <div className="form-grid">
          {[["budget", "Budget (USD)", 0], ["price", "Revenue per conversion (USD)", 0], ["cpc", "Cost per click (USD)", 0.01], ["arrival", "Click-to-landing rate (%)", 0, 100], ["rate", "Landing-to-paid rate (%)", 0, 100]].map(([id, title, minimum, maximum]) => <label key={id}>
            {title}<input name={String(id)} type="number" step="0.01" min={minimum} max={maximum} required />
          </label>)}
        </div>
        <button className="button">Calculate forecast</button>
      </form>
      {forecast && <p role="status">Estimate from your inputs: {number(Math.round(forecast.totalClicks))} clicks · {number(forecast.midpoint)} conversions · {usd(forecast.totalRevenue)} revenue</p>}
    </section>
    {catalog.history.length > 0 && <section className="panel">
      <h2>Recent completed runs</h2>
      <div className="np-x-actions">{catalog.history.map((item) => <button className="button" key={item.id} onClick={() => { setRun(item); setSaved(false); window.scrollTo(0, 0); }}>
        {item.result.tool.replaceAll("-", " ")} · {new Date(item.created_at).toLocaleString()}
      </button>)}</div>
    </section>}
  </div>;
}
