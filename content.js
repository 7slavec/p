const SEARCH_WRAPPER_SELECTOR = ".pl-wrapper.search-page";
const PRODUCT_CARD_SELECTOR = "article";
const PRODUCT_LINK_SELECTOR = "a";
const PRODUCT_TITLE_SELECTOR = ".unit-catalog-product-preview-title";
const TOOLTIP_CLASS = "magnit-nutrition-tooltip";
const TOOLTIP_VISIBLE_CLASS = "magnit-nutrition-tooltip--visible";
const HOVER_DELAY_MS = 220;
const REQUEST_TIMEOUT_MS = 2200;
const TOOLTIP_FADE_MS = 160;
const TOOLTIP_AUTO_HIDE_MS = 5000;

const nutritionCache = new Map();
const pendingRequests = new Map();
let activeCard = null;
let activeTooltip = null;
let hoverTimer = null;
let hoverToken = 0;
let autoHideTimer = null;

injectTooltipStyles();
registerHoverHandlers();

function registerHoverHandlers() {
  document.addEventListener("mouseover", onMouseOver, true);
  document.addEventListener("mouseout", onMouseOut, true);
  document.addEventListener("click", onDocumentClick, true);
  document.addEventListener("visibilitychange", onVisibilityChange, true);
  window.addEventListener("pagehide", clearActiveState, true);
  window.addEventListener("beforeunload", clearActiveState, true);
  window.addEventListener("scroll", repositionTooltipForActiveCard, true);
  window.addEventListener("resize", repositionTooltipForActiveCard);
}

function onMouseOver(event) {
  const wrapper = document.querySelector(SEARCH_WRAPPER_SELECTOR);
  if (!wrapper) {
    return;
  }

  const target = event.target;
  if (!(target instanceof Element)) {
    return;
  }

  const card = target.closest(PRODUCT_CARD_SELECTOR);
  if (!(card instanceof HTMLElement) || !wrapper.contains(card)) {
    return;
  }

  const related = event.relatedTarget;
  if (related instanceof Node && card.contains(related)) {
    return;
  }

  if (activeCard === card) {
    return;
  }

  startHoverIntent(card);
}

function onMouseOut(event) {
  const target = event.target;
  if (!(target instanceof Element)) {
    return;
  }

  const card = target.closest(PRODUCT_CARD_SELECTOR);
  if (!(card instanceof HTMLElement) || card !== activeCard) {
    return;
  }

  const related = event.relatedTarget;
  if (related instanceof Node && card.contains(related)) {
    return;
  }

  clearActiveState();
}

function onDocumentClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) {
    return;
  }

  const link = target.closest("a");
  if (link instanceof HTMLAnchorElement) {
    clearActiveState();
  }
}

function onVisibilityChange() {
  if (document.visibilityState !== "visible") {
    clearActiveState();
  }
}

function startHoverIntent(card) {
  clearHoverTimer();
  removeTooltip();
  activeCard = card;
  const token = ++hoverToken;
  const productLink = getProductLink(card);
  const loadingPromise = productLink
    ? getNutritionFacts(productLink.href)
    : Promise.resolve(["нет информации"]);

  hoverTimer = window.setTimeout(() => {
    if (token !== hoverToken || activeCard !== card) {
      return;
    }

    showTooltip(card, "Загрузка пищевой ценности...");
  }, HOVER_DELAY_MS);

  loadingPromise
    .then((facts) => {
      if (token !== hoverToken || activeCard !== card) {
        return;
      }

      clearHoverTimer();
      if (!activeTooltip) {
        showTooltip(card, "");
      }
      updateTooltip(card, facts, token);
    })
    .catch(() => {
      if (token !== hoverToken || activeCard !== card) {
        return;
      }

      clearHoverTimer();
      if (!activeTooltip) {
        showTooltip(card, "");
      }
      updateTooltip(card, ["нет информации"], token);
    });
}

function getProductLink(card) {
  const link = card.querySelector(PRODUCT_LINK_SELECTOR);
  if (!(link instanceof HTMLAnchorElement) || !link.href) {
    return null;
  }
  return link;
}

async function getNutritionFacts(url) {
  if (nutritionCache.has(url)) {
    return nutritionCache.get(url);
  }

  if (pendingRequests.has(url)) {
    return pendingRequests.get(url);
  }

  const promise = sendMessageWithTimeout(
    { type: "FETCH_PRODUCT_NUTRITION", productUrl: url },
    REQUEST_TIMEOUT_MS
  )
    .then((result) => {
      const response = result?.result;
      const facts = Array.isArray(response?.nutritionFacts)
        ? response.nutritionFacts.map(cleanText).filter(Boolean)
        : [];

      const finalFacts = facts.length > 0 ? facts : ["нет информации"];
      nutritionCache.set(url, finalFacts);
      return finalFacts;
    })
    .finally(() => {
      pendingRequests.delete(url);
    });

  pendingRequests.set(url, promise);
  return promise;
}

function sendMessageWithTimeout(message, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const timer = window.setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new Error("Таймаут ожидания ответа service worker."));
    }, timeoutMs);

    chrome.runtime.sendMessage(message, (result) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      if (!result?.ok) {
        reject(new Error(result?.error || "Не удалось получить пищевую ценность."));
        return;
      }

      resolve(result);
    });
  });
}

function showTooltip(card, loadingText) {
  removeTooltip();

  const tooltip = document.createElement("div");
  tooltip.className = TOOLTIP_CLASS;
  tooltip.setAttribute("role", "status");
  tooltip.textContent = loadingText;

  document.body.appendChild(tooltip);
  activeTooltip = tooltip;
  positionTooltip(card, tooltip);

  requestAnimationFrame(() => {
    if (tooltip === activeTooltip) {
      tooltip.classList.add(TOOLTIP_VISIBLE_CLASS);
      restartAutoHideTimer();
    }
  });
}

function updateTooltip(card, facts, token) {
  if (token !== hoverToken || card !== activeCard || !activeTooltip) {
    return;
  }

  const tooltip = activeTooltip;
  tooltip.replaceChildren();

  const title = card.querySelector(PRODUCT_TITLE_SELECTOR);
  const titleText = cleanText(title?.textContent || "");
  if (titleText) {
    const heading = document.createElement("div");
    heading.className = "magnit-nutrition-tooltip__title";
    heading.textContent = titleText;
    tooltip.appendChild(heading);
  }

  const list = document.createElement("ul");
  list.className = "magnit-nutrition-tooltip__list";

  const values = Array.isArray(facts) && facts.length > 0 ? facts : ["нет информации"];
  values.forEach((fact) => {
    const item = document.createElement("li");
    item.className = "magnit-nutrition-tooltip__row";
    const parsed = splitNutritionFact(fact);

    const label = document.createElement("span");
    label.className = "magnit-nutrition-tooltip__label";
    label.textContent = parsed.label;
    item.appendChild(label);

    if (parsed.value) {
      const value = document.createElement("span");
      value.className = "magnit-nutrition-tooltip__value";
      value.textContent = parsed.value;
      item.appendChild(value);
    }

    list.appendChild(item);
  });

  tooltip.appendChild(list);
  positionTooltip(card, tooltip);
  restartAutoHideTimer();
}

function clearActiveState() {
  clearHoverTimer();
  clearAutoHideTimer();
  ++hoverToken;
  activeCard = null;
  removeTooltip();
}

function clearHoverTimer() {
  if (hoverTimer !== null) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
}

function removeTooltip() {
  if (!activeTooltip) {
    return;
  }

  const tooltip = activeTooltip;
  activeTooltip = null;

  tooltip.classList.remove(TOOLTIP_VISIBLE_CLASS);
  window.setTimeout(() => {
    tooltip.remove();
  }, TOOLTIP_FADE_MS);
}

function restartAutoHideTimer() {
  clearAutoHideTimer();
  autoHideTimer = window.setTimeout(() => {
    clearActiveState();
  }, TOOLTIP_AUTO_HIDE_MS);
}

function clearAutoHideTimer() {
  if (autoHideTimer !== null) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }
}

function repositionTooltipForActiveCard() {
  if (!activeCard || !activeTooltip) {
    return;
  }
  positionTooltip(activeCard, activeTooltip);
}

function positionTooltip(card, tooltip) {
  const rect = card.getBoundingClientRect();
  const top = window.scrollY + rect.top - tooltip.offsetHeight - 10;
  const rawLeft =
    window.scrollX + rect.left + rect.width / 2 - tooltip.offsetWidth / 2;
  const minLeft = window.scrollX + 8;
  const maxLeft =
    window.scrollX + document.documentElement.clientWidth - tooltip.offsetWidth - 8;
  const left = Math.max(minLeft, Math.min(rawLeft, maxLeft));

  tooltip.style.top = `${Math.max(8, top)}px`;
  tooltip.style.left = `${left}px`;
}

function injectTooltipStyles() {
  if (document.getElementById("magnit-nutrition-tooltip-styles")) {
    return;
  }

  const style = document.createElement("style");
  style.id = "magnit-nutrition-tooltip-styles";
  style.textContent = `
    .${TOOLTIP_CLASS} {
      position: absolute;
      z-index: 2147483640;
      max-width: 320px;
      min-width: 220px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid rgba(13, 19, 30, 0.12);
      background: #ffffff;
      color: #1b1f23;
      box-shadow: 0 8px 24px rgba(12, 25, 40, 0.16);
      font-family: "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Arial, sans-serif;
      font-size: 13px;
      line-height: 1.42;
      pointer-events: none;
      opacity: 0;
      transform: translateY(4px);
      transition: opacity ${TOOLTIP_FADE_MS}ms ease, transform ${TOOLTIP_FADE_MS}ms ease;
    }

    .${TOOLTIP_VISIBLE_CLASS} {
      opacity: 1;
      transform: translateY(0);
    }

    .${TOOLTIP_CLASS}__title {
      margin: 0 0 8px;
      font-weight: 700;
      font-size: 14px;
      color: #1a2533;
    }

    .${TOOLTIP_CLASS}__list {
      margin: 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 4px;
    }

    .${TOOLTIP_CLASS}__row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: baseline;
      column-gap: 12px;
      padding: 5px 8px;
      border-radius: 6px;
      background: #f5f8fb;
    }

    .${TOOLTIP_CLASS}__label {
      color: #334155;
      font-weight: 500;
      letter-spacing: 0.1px;
    }

    .${TOOLTIP_CLASS}__value {
      color: #0f172a;
      font-variant-numeric: tabular-nums;
      font-weight: 700;
      white-space: nowrap;
    }
  `;

  document.documentElement.appendChild(style);
}

function cleanText(value) {
  return (value || "").replace(/\s+/g, " ").trim();
}

function splitNutritionFact(fact) {
  const text = cleanText(fact);
  const match = text.match(/^([\p{L}\s.%/()-]+?)\s*([0-9]+(?:[.,][0-9]+)?\s*[\p{L}%/]*?)$/u);

  if (!match) {
    return { label: text, value: "" };
  }

  return {
    label: cleanText(match[1].replace(/[:\s]+$/, "")),
    value: cleanText(match[2])
  };
}
