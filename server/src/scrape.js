// Pulls title, description, price, and image from a public affiliate page.
import * as cheerio from "cheerio";
import { storeImage } from "./media.js";
import { safeFetch } from "./security.js";
import { cleanText, HttpError, suggestTermsFromTitle } from "./util.js";

function meta($, key) {
  return (
    $(`meta[property="${key}"]`).attr("content") ||
    $(`meta[name="${key}"]`).attr("content") ||
    $(`meta[property="${key.toLowerCase()}"]`).attr("content") ||
    ""
  );
}

function productNodes(value, out = []) {
  if (!value) return out;
  if (Array.isArray(value)) {
    value.forEach((item) => productNodes(item, out));
    return out;
  }
  if (typeof value === "object") {
    out.push(value);
    if (Array.isArray(value["@graph"])) productNodes(value["@graph"], out);
  }
  return out;
}

function firstImage(image) {
  if (!image) return "";
  if (typeof image === "string") return image;
  if (Array.isArray(image)) return firstImage(image[0]);
  if (typeof image === "object") return image.url || image.contentUrl || "";
  return "";
}

export async function scrapeUrl(rawUrl) {
  let fetched;
  try {
    fetched = await safeFetch(rawUrl);
  } catch (err) {
    throw new HttpError(
      400,
      err instanceof HttpError
        ? `${err.message} You can still upload an image and enter the details yourself.`
        : "Could not fetch that link. Upload an image and enter the details yourself.",
    );
  }
  if (fetched.status >= 400) {
    throw new HttpError(
      400,
      "That site blocked the preview. Upload an image and enter the title, price, and description yourself.",
    );
  }
  if (fetched.contentType.toLowerCase().startsWith("image/")) {
    const imageUrl = await storeImage({ buffer: fetched.body, contentType: fetched.contentType, folder: "posts" });
    return {
      title: "",
      description: "",
      price: null,
      image_url: imageUrl,
      suggested_terms: [],
      affiliate_url: fetched.finalUrl,
      blocked: false,
    };
  }
  const $ = cheerio.load(fetched.body.toString("utf8"));
  let title = meta($, "og:title") || $("title").first().text();
  let description = meta($, "og:description") || meta($, "description");
  let image = meta($, "og:image") || meta($, "twitter:image");
  let price = meta($, "product:price:amount") || meta($, "og:price:amount");

  $('script[type="application/ld+json"]').each((_, el) => {
    let parsed;
    try {
      parsed = JSON.parse($(el).text());
    } catch {
      return;
    }
    for (const node of productNodes(parsed)) {
      const type = [].concat(node["@type"] || []).join(" ");
      if (!/Product/i.test(type)) continue;
      title = title || node.name || "";
      description = description || (typeof node.description === "string" ? node.description : "");
      image = image || firstImage(node.image);
      const offer = Array.isArray(node.offers) ? node.offers[0] : node.offers;
      if (!price && offer?.price != null) price = String(offer.price);
    }
  });

  if (image) {
    try {
      image = new URL(image, fetched.finalUrl).href;
    } catch {
      image = "";
    }
  }
  const numeric = price == null || price === "" ? null : Number(String(price).replace(/[^0-9.]/g, ""));
  const cleanTitle = cleanText(title, 160);
  return {
    title: cleanTitle,
    description: cleanText(description, 600),
    price: Number.isFinite(numeric) ? numeric : null,
    image_url: image || null,
    suggested_terms: suggestTermsFromTitle(cleanTitle),
    affiliate_url: fetched.finalUrl,
    blocked: false,
  };
}
