import { lookup } from "node:dns";
import { get } from "node:https";
import ipaddr from "ipaddr.js";

export async function readPublicPage(value) {
  const url = new URL(/^https?:\/\//i.test(value) ? value : "https://" + value);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !url.hostname.includes(".") || ipaddr.isValid(url.hostname))
    throw new Error("Enter a public HTTPS landing page on a DNS hostname.");
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const request = get(url, {
      headers: { "User-Agent": "NaughtyPilotWebsiteAnalyzer/2.0", Accept: "text/html", "Accept-Encoding": "identity" },
      signal: AbortSignal.timeout(12000),
      agent: false,
      lookup(hostname, options, callback) {
        // Validate the DNS answers used by this socket.
        lookup(hostname, { all: true, family: options.family || 0 }, (error, addresses) => {
          if (error) return callback(error);
          if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== "unicast"))
            return callback(new Error("The landing page must resolve to a public address."));
          if (options.all) return callback(null, addresses);
          callback(null, addresses[0].address, addresses[0].family);
        });
      },
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400) {
        response.destroy();
        return reject(new Error("This page redirects. Enter the final landing page URL."));
      }
      if (response.statusCode !== 200 || !/^text\/html\b/i.test(response.headers["content-type"] || "")) {
        response.destroy();
        return reject(new Error(`Could not read HTML from the landing page (HTTP ${response.statusCode}).`));
      }
      let bytes = 0;
      const chunks = [];
      response.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 1_500_000) return response.destroy(new Error("The landing page exceeds the analysis size limit."));
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({
        url: url.href, html: Buffer.concat(chunks).toString("utf8"),
        bytes, fetchMs: Date.now() - started,
      }));
    });
    request.on("error", reject);
  });
}
