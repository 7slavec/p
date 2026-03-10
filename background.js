const FAST_FETCH_TIMEOUT_MS = 1800;
const LOG_KEY = "nutritionDebugLogs";
const LOG_LIMIT = 200;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "FETCH_PRODUCT_NUTRITION") {
    fetchProductNutrition(message.productUrl)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => {
        const err = toError(error);
        void writeLog("error", "FETCH_PRODUCT_NUTRITION failed", {
          message: err.message,
          stack: err.stack || ""
        });
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (message?.type === "GET_DEBUG_LOGS") {
    getLogs()
      .then((logs) => sendResponse({ ok: true, logs }))
      .catch((error) => {
        const err = toError(error);
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (message?.type === "CLEAR_DEBUG_LOGS") {
    chrome.storage.local.set({ [LOG_KEY]: [] }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  return false;
});

self.addEventListener("unhandledrejection", (event) => {
  const err = toError(event.reason);
  void writeLog("error", "Unhandled promise rejection", {
    message: err.message,
    stack: err.stack || ""
  });
});

self.addEventListener("error", (event) => {
  void writeLog("error", "Service worker runtime error", {
    message: event.message || "Unknown error",
    filename: event.filename || "",
    lineno: event.lineno || 0,
    colno: event.colno || 0
  });
});

async function fetchProductNutrition(productUrlInput) {
  const startedAt = Date.now();
  const productUrl = validateProductUrl(productUrlInput);

  try {
    const response = await fetchWithTimeout(productUrl, {
      credentials: "include",
      cache: "force-cache"
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const html = await response.text();
    const facts = extractNutritionFactsFromHtml(html);
    const outputFacts = facts.length > 0 ? facts : ["нет информации"];

    await writeLog("info", "Fetched nutrition via HTTP", {
      productUrl,
      factsCount: outputFacts.length,
      found: facts.length > 0,
      elapsedMs: Date.now() - startedAt
    });

    return {
      url: productUrl,
      found: facts.length > 0,
      nutritionFacts: outputFacts
    };
  } catch (error) {
    const err = toError(error);

    await writeLog("warn", "HTTP nutrition fetch failed", {
      productUrl,
      message: err.message,
      elapsedMs: Date.now() - startedAt
    });

    return {
      url: productUrl,
      found: false,
      nutritionFacts: ["нет информации"]
    };
  }
}

function extractNutritionFactsFromHtml(html) {
  const sectionHtml = extractNutritionSection(html);
  if (!sectionHtml) {
    return [];
  }

  const pairsByTestId = extractFactsByTestIds(sectionHtml);
  if (pairsByTestId.length > 0) {
    return dedupeFacts(pairsByTestId);
  }

  const itemTextFacts = extractFactsByListItemText(sectionHtml);
  if (itemTextFacts.length > 0) {
    return dedupeFacts(itemTextFacts);
  }

  return [];
}

function extractNutritionSection(html) {
  const match = html.match(
    /<section[^>]*class="[^"]*product-details-nutrition-facts[^"]*"[^>]*>([\s\S]*?)<\/section>/i
  );
  return match?.[1] || "";
}

function extractFactsByTestIds(sectionHtml) {
  const pairRegex =
    /data-test-id="v-product-details-nutrition-fact-name"[^>]*>([\s\S]*?)<\/[^>]+>[\s\S]{0,240}?data-test-id="v-product-details-nutrition-fact-value"[^>]*>([\s\S]*?)<\/[^>]+>/gi;

  const facts = [];
  let match;

  while ((match = pairRegex.exec(sectionHtml))) {
    const rawName = sanitizeText(decodeHtml(stripTags(match[1] || "")));
    const rawValue = sanitizeText(decodeHtml(stripTags(match[2] || "")));

    const name = normalizeNutritionLabel(rawName);
    const value = normalizeNutritionValue(rawValue);

    if (!name || !value) {
      continue;
    }

    facts.push(`${name} ${value}`);
  }

  return facts;
}

function extractFactsByListItemText(sectionHtml) {
  const itemRegex =
    /<([a-z0-9]+)[^>]*class="[^"]*product-details-nutrition-facts__list-item[^"]*"[^>]*>([\s\S]*?)<\/\1>/gi;

  const facts = [];
  let match;

  while ((match = itemRegex.exec(sectionHtml))) {
    const itemText = sanitizeText(decodeHtml(stripTags(match[2] || "")));
    const fact = normalizeNutritionFact(itemText);
    if (fact) {
      facts.push(fact);
    }
  }

  return facts;
}

function normalizeNutritionFact(text) {
  const clean = sanitizeText(text);
  if (!clean || !/\d/.test(clean)) {
    return "";
  }

  const found = clean.match(/(ккал|белки?|жиры?|углеводы?)\s*([0-9]+(?:[.,][0-9]+)?)/i);
  if (!found) {
    return "";
  }

  const name = normalizeNutritionLabel(found[1]);
  const value = normalizeNutritionValue(found[2]);
  if (!name || !value) {
    return "";
  }

  return `${name} ${value}`;
}

function normalizeNutritionLabel(label) {
  const clean = sanitizeText(label).toLowerCase();
  if (!clean) {
    return "";
  }

  if (clean.includes("ккал") || clean.includes("калор")) {
    return "Ккал";
  }
  if (clean.includes("бел")) {
    return "Белки";
  }
  if (clean.includes("жир")) {
    return "Жиры";
  }
  if (clean.includes("углев")) {
    return "Углеводы";
  }

  return "";
}

function normalizeNutritionValue(value) {
  const clean = sanitizeText(value).replace(",", ".");
  const found = clean.match(/[0-9]+(?:\.[0-9]+)?/);
  return found ? found[0] : "";
}

function dedupeFacts(facts) {
  const output = [];
  const seen = new Set();

  for (const fact of facts) {
    const value = sanitizeText(fact);
    if (!value) {
      continue;
    }

    const key = value.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    output.push(value);
  }

  return output;
}

function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FAST_FETCH_TIMEOUT_MS);

  return fetch(url, {
    ...options,
    signal: controller.signal
  }).finally(() => {
    clearTimeout(timer);
  });
}

function validateProductUrl(url) {
  if (typeof url !== "string") {
    throw new Error("Некорректный URL товара.");
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Некорректный URL товара.");
  }

  if (parsed.protocol !== "https:" || parsed.hostname !== "magnit.ru") {
    throw new Error("Разрешены только ссылки на magnit.ru.");
  }

  return parsed.toString();
}

function stripTags(value) {
  return value.replace(/<[^>]*>/g, " ");
}

function decodeHtml(value) {
  return value
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function sanitizeText(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.replace(/\s+/g, " ").trim();
}

function toError(error) {
  if (error instanceof Error) {
    return error;
  }
  return new Error(typeof error === "string" ? error : "Unknown error");
}

function getLogs() {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get([LOG_KEY], (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      const logs = Array.isArray(result[LOG_KEY]) ? result[LOG_KEY] : [];
      resolve(logs);
    });
  });
}

async function writeLog(level, message, details = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    message,
    details
  };

  if (level === "error") {
    console.error("[MagnitNutrition]", message, details);
  } else if (level === "warn") {
    console.warn("[MagnitNutrition]", message, details);
  } else {
    console.log("[MagnitNutrition]", message, details);
  }

  const logs = await getLogs().catch(() => []);
  logs.push(entry);
  const trimmed = logs.slice(-LOG_LIMIT);

  await new Promise((resolve) => {
    chrome.storage.local.set({ [LOG_KEY]: trimmed }, () => {
      resolve();
    });
  });
}
