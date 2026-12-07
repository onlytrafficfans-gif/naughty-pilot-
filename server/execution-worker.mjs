import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { clients, configuration, result } from "./founder/supabase.mjs";
import { createOnlyTraffic } from "./onlytraffic.mjs";
import { executionService } from "./execution.mjs";

export function performanceActions(campaigns, minimumClicks, limitCents) {
  return campaigns.map((campaign) => {
    const { clicks, spendCents, fans, revenueCents } = campaign;
    const observed = {
      conversionRate: clicks > 0 && fans != null ? fans / clicks : null,
      acquisitionCostCents: fans > 0 && spendCents != null ? spendCents / fans : null,
      costPerClickCents: clicks > 0 && spendCents != null ? spendCents / clicks : null,
      profitCents: revenueCents != null && spendCents != null ? revenueCents - spendCents : null,
    };
    const shouldPause = campaign.status === "active" && clicks >= minimumClicks && spendCents >= limitCents && fans === 0;
    return { ...campaign, ...observed, shouldPause };
  });
}

export async function synchronize({ db, actor, provider, apply = false, background = false }) {
  const settings = await result(db.from("np_execution_settings").select("*").eq("creator_id", actor).maybeSingle());
  if (background && settings?.background_reports === false) return null;
  const [wallet, report] = await Promise.all([provider.connection(), provider.campaignReport()]);
  const pages = Math.min(5, report.totalPages || 1);
  const extraPages = await Promise.all(Array.from({ length: pages - 1 }, (_, index) => provider.campaignReport(index + 2)));
  const campaigns = [...new Map([report, ...extraPages].flatMap((page) => page.campaigns).map((item) => [item.id, item])).values()];
  const analysis = performanceActions(campaigns, settings?.minimum_clicks ?? 100, settings?.zero_conversion_cents ?? 5000);
  const snapshot = { wallet: wallet.balance, campaigns: analysis, totalPages: report.totalPages, pagesScanned: pages };
  if (apply && settings?.optimize) {
    for (const campaign of analysis.filter((item) => item.shouldPause)) {
      await result(db.rpc("np_queue_optimization_pause", {
        p_actor: actor, p_id: randomUUID(), p_provider_id: campaign.id,
        p_clicks: campaign.clicks, p_spend: campaign.spendCents,
      }));
    }
  }
  await result(db.from("np_execution_reports").upsert({
    creator_id: actor, snapshot, synced_at: new Date().toISOString(),
  }, { onConflict: "creator_id" }));
  return snapshot;
}

async function main() {
  const config = configuration();
  const { db } = clients(config);
  const provider = createOnlyTraffic();
  const actor = config.adminId;
  const worker = executionService({ db, actor, provider });
  let nextSync = 0;
  let syncBackoff = 15000;
  let stopped = false;
  let timer;
  async function syncOrders() {
    const rows = await result(db.rpc("np_execution_sync_targets", { p_actor: actor }));
    for (const row of rows) {
      try {
        const resource = await provider.executionStatus(row.operation, row.provider_id);
        await result(db.from("np_execution_jobs").update({
          provider_status: resource?.status ?? null, provider_synced_at: new Date().toISOString(),
        }).eq("id", row.id).eq("creator_id", actor));
      } catch (error) {
        console.error("Order sync:", error.code ?? "sync_failure");
        break;
      }
    }
  }
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    stopped = true;
    clearTimeout(timer);
  });
  async function cycle() {
    try {
      await worker.tick();
    } catch (error) {
      console.error("Execution worker:", error.code ?? "worker_failure");
    }
    if (!stopped && Date.now() >= nextSync) {
      try {
        await synchronize({ db, actor, provider, apply: true, background: true });
        if (!stopped) await syncOrders();
        nextSync = Date.now() + 300000;
        syncBackoff = 15000;
      } catch (error) {
        console.error("Provider sync:", error.code ?? "sync_failure");
        nextSync = Date.now() + syncBackoff;
        syncBackoff = Math.min(syncBackoff * 2, 300000);
      }
    }
    if (!stopped) timer = setTimeout(cycle, 15000);
  }
  await cycle();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main().catch((error) => {
    console.error("Worker startup:", error.code ?? "invalid_configuration");
    process.exitCode = 1;
  });
