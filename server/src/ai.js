// Support answers are grounded in docs.html. Claude is called only on the server.
import fs from "node:fs";
import { config, DOCS_PATH } from "./config.js";
import { cleanText } from "./util.js";

let cache = { mtime: 0, text: "", sections: [] };

export function loadDocs() {
  const stat = fs.statSync(DOCS_PATH);
  if (stat.mtimeMs === cache.mtime && cache.text) return cache;
  const html = fs.readFileSync(DOCS_PATH, "utf8");
  const marked = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<h[12][^>]*>/gi, "\n## ")
    .replace(/<\/(p|li|h[1-6]|div|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = marked
    .replace(/&/g, "&")
    .replace(/</g, "<")
    .replace(/>/g, ">")
    .replace(/"/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const sections = text
    .split(/\n## /)
    .map((part) => part.trim())
    .filter((part) => part.length > 40);
  cache = { mtime: stat.mtimeMs, text, sections };
  return cache;
}

function tokens(value) {
  return cleanText(value, 500)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2);
}

function extractive(question) {
  const docs = loadDocs();
  const words = new Set(tokens(question));
  let best = null;
  let bestScore = 0;
  for (const section of docs.sections) {
    const hay = tokens(section);
    let score = 0;
    for (const word of hay) if (words.has(word)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = section;
    }
  }
  if (!best || bestScore < 2) {
    return {
      inDocs: false,
      answer:
        "I don't have that in the 3vela guide, so I don't want to guess. I can connect you with an agent if you'd like.",
    };
  }
  const paragraph = best.replace(/^#+\s*/, "").split("\n").filter(Boolean).slice(0, 4).join(" ");
  return { inDocs: true, answer: paragraph.slice(0, 900) };
}

export async function answerQuestion(question, history = []) {
  const normalized = cleanText(question, 500).toLowerCase();
  if (/^(hi|hello|hey|good morning|good afternoon|good evening|howdy|what\x27s up)[!.\s]*$/.test(normalized)) {
    return { inDocs: true, answer: "Hello! 👋 Welcome to 3vela. How can I help you today? You can ask me about finding products, your dashboard, or using the marketplace." };
  }
  const navigation = [
    { keys: ["dashboard", "saved products", "saved items"], label: "your dashboard", url: "/dashboard", steps: "Choose Dashboard from the top navigation, or use the link below." },
    { keys: ["market", "browse products", "homepage", "home page"], label: "the marketplace", url: "/", steps: "Choose Market from the navigation bar, or use the link below." },
    { keys: ["sign up", "signup", "create account", "register"], label: "the sign-up page", url: "/signup", steps: "Open the account menu and choose Join, or use the link below." },
    { keys: ["sign in", "login", "log in"], label: "the sign-in page", url: "/login", steps: "Choose Sign in from the top navigation, or use the link below." },
    { keys: ["find a product", "product search", "search products"], label: "product search", url: "/?search=1", steps: "Use the search bar at the top of the marketplace, or return to the market using the link below." },
    { keys: ["help", "support", "guide"], label: "the help page", url: "/help", steps: "Open Help from the site navigation, or use the link below." },
  ];
  const match = navigation.find((item) => item.keys.some((key) => normalized.includes(key)));
  if (match) return { inDocs: true, answer: `You can find ${match.label}. ${match.steps}\n<a href="${match.url}">Open ${match.label}</a>` };
  const docs = loadDocs();
  if (!config.anthropicKey) return extractive(question);
  const prior = history
    .filter((message) => message.sender === "user" || message.sender === "ai")
    .slice(-8)
    .map((message) => ({
      role: message.sender === "user" ? "user" : "assistant",
      content: message.body.slice(0, 1200),
    }));
  const messages = prior.length ? prior : [{ role: "user", content: question }];
  if (messages[messages.length - 1].role !== "user") messages.push({ role: "user", content: question });
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": config.anthropicKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: config.anthropicModel,
        max_tokens: 500,
        system: `You are 3vela support. Answer ONLY using the guide below. If the guide does not contain the answer, set in_docs to false and say you don't have that information and can connect an agent. Do not invent policies, prices, or order status. Reply with JSON only: {"in_docs": boolean, "answer": string}. Keep the answer under 120 words.\n\nGUIDE:\n${docs.text.slice(0, 20000)}`,
        messages,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      console.error("[ai] Claude HTTP", response.status);
      return extractive(question);
    }
    const payload = await response.json();
    const text = payload?.content?.find((part) => part.type === "text")?.text || "";
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return extractive(question);
    const parsed = JSON.parse(match[0]);
    const answer = cleanText(parsed.answer, 1200);
    if (!answer) return extractive(question);
    return { inDocs: parsed.in_docs !== false, answer };
  } catch (err) {
    console.error("[ai]", err?.message || err);
    return extractive(question);
  }
}
