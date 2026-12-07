import { fault } from "./founder/supabase.mjs";

const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const imageBucket = "np-creative-assets";
export const maxImageBytes = 10_000_000;

export function pngBytes(value) {
  if (typeof value !== "string" || value.length > Math.ceil(maxImageBytes * 4 / 3) + 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw fault(502, "IMAGE_RESPONSE_INVALID", "The image response is invalid.");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > maxImageBytes || !bytes.subarray(0, 8).equals(pngMagic))
    throw fault(502, "IMAGE_RESPONSE_INVALID", "The image response is invalid or too large.");
  return bytes;
}

export function createImageProvider({ key = process.env.NP_OPENAI_API_KEY || process.env.OPENAI_API_KEY,
  model = process.env.NP_OPENAI_IMAGE_MODEL || "gpt-image-2.6-flare",
  fetchImpl = globalThis.fetch } = {}) {
  return {
    async generate({ prompt, size, count }) {
      if (!key) throw fault(503, "IMAGE_PROVIDER_SETUP", "Configure the server's OpenAI key for image generation.");
      let response;
      try {
        response = await fetchImpl("https://api.openai.com/v1/images/generations", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, prompt, size, n: count, output_format: "png" }),
          signal: AbortSignal.timeout(45000),
          redirect: "error",
        });
      } catch { throw fault(502, "IMAGE_PROVIDER_UNAVAILABLE", "Image generation timed out or could not reach OpenAI."); }
      if (!response.ok) throw fault(502, "IMAGE_PROVIDER_REJECTED", `Image generation returned HTTP ${response.status}. Check model access, limits and the brief.`);
      const body = await response.json().catch(() => null);
      if (!Array.isArray(body?.data) || body.data.length !== count)
        throw fault(502, "IMAGE_RESPONSE_INVALID", "The provider did not return the requested images.");
      return body.data.map((image) => pngBytes(image.b64_json));
    },
  };
}
