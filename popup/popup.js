const productsContainer = document.getElementById("products");
const statusNode = document.getElementById("status");
const subtitleNode = document.getElementById("subtitle");
const scanAllButton = document.getElementById("scanAll");

let renderedItems = [];
let scanAllInProgress = false;

scanAllButton.addEventListener("click", () => {
  if (scanAllInProgress) {
    return;
  }
  void scanAllProducts();
});

init().catch((error) => {
  setStatus(
    `Ошибка запуска: ${error instanceof Error ? error.message : "Unknown error"}`,
    "warn"
  );
});

async function init() {
  const activeTab = await getActiveTab();

  if (!activeTab?.id || !isMagnitPage(activeTab.url)) {
    subtitleNode.textContent = "Откройте страницу magnit.ru с товарами.";
    setStatus("Сейчас активная вкладка не подходит для сканирования.", "warn");
    return;
  }

  subtitleNode.textContent = "Найдены товары на странице поиска.";
  const products = await requestProductsFromTab(activeTab.id);

  if (products.length === 0) {
    setStatus(
      "Товары не найдены. Откройте страницу со списком в блоке pl-wrapper search-page.",
      "warn"
    );
    return;
  }

  setStatus(`Найдено товаров: ${products.length}`, "ok");
  renderProducts(products);
  scanAllButton.disabled = false;
}

function getActiveTab() {
  return chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => tabs[0]);
}

function requestProductsFromTab(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, { type: "GET_PRODUCTS" }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      if (!response?.ok) {
        reject(new Error(response?.error || "Контент-скрипт не вернул данные."));
        return;
      }

      resolve(Array.isArray(response.products) ? response.products : []);
    });
  });
}

function renderProducts(products) {
  productsContainer.replaceChildren();
  renderedItems = [];

  products.forEach((product) => {
    const card = document.createElement("article");
    card.className = "card";

    const title = document.createElement("h2");
    title.textContent = product.title;
    card.appendChild(title);

    const meta = document.createElement("div");
    meta.className = "meta";

    const composition = document.createElement("p");
    setCompositionText(composition, "пока не загружен");
    meta.appendChild(composition);

    const facts = document.createElement("ul");
    facts.className = "facts";
    const emptyFacts = document.createElement("li");
    emptyFacts.textContent = "Пищевая ценность не загружена";
    facts.appendChild(emptyFacts);
    meta.appendChild(facts);
    card.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "actions";

    const loadButton = document.createElement("button");
    loadButton.type = "button";
    loadButton.textContent = "Загрузить данные";
    loadButton.addEventListener("click", async () => {
      await loadDetailsForProduct(product, loadButton, composition, facts);
    });

    const openLink = document.createElement("a");
    openLink.className = "link-btn";
    openLink.href = product.url;
    openLink.target = "_blank";
    openLink.rel = "noreferrer";
    openLink.textContent = "Открыть карточку";

    actions.appendChild(loadButton);
    actions.appendChild(openLink);
    card.appendChild(actions);
    productsContainer.appendChild(card);
    renderedItems.push({ product, loadButton, composition, facts });
  });
}

async function scanAllProducts() {
  if (renderedItems.length === 0) {
    setStatus("Нет товаров для сканирования.", "warn");
    return;
  }

  scanAllInProgress = true;
  scanAllButton.disabled = true;
  scanAllButton.textContent = "Сканирование...";

  for (const item of renderedItems) {
    await loadDetailsForProduct(
      item.product,
      item.loadButton,
      item.composition,
      item.facts
    );
  }

  scanAllInProgress = false;
  scanAllButton.disabled = false;
  scanAllButton.textContent = "Сканировать всё";
  setStatus("Сканирование всех товаров завершено.", "ok");
}

async function loadDetailsForProduct(product, button, compositionNode, factsNode) {
  button.disabled = true;
  button.textContent = "Загрузка...";
  setStatus(`Сканирую: ${product.title}`, "");

  try {
    const response = await chrome.runtime.sendMessage({
      type: "FETCH_PRODUCT_DETAILS",
      product
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Service worker вернул ошибку.");
    }

    const details = response.result;
    fillCardDetails(compositionNode, factsNode, details);

    if (details.found) {
      setStatus(`Данные получены: ${product.title}`, "ok");
    } else {
      setStatus(`Для "${product.title}" данные не найдены`, "warn");
    }
  } catch (error) {
    setStatus(
      `Ошибка для "${product.title}": ${
        error instanceof Error ? error.message : "Unknown error"
      }`,
      "warn"
    );
  } finally {
    button.disabled = false;
    button.textContent = "Обновить";
  }
}

function fillCardDetails(compositionNode, factsNode, details) {
  const composition = details?.composition || "данных нет";
  setCompositionText(compositionNode, composition);
  factsNode.replaceChildren();
  const facts = Array.isArray(details?.nutritionFacts) ? details.nutritionFacts : [];

  if (facts.length === 0) {
    const item = document.createElement("li");
    item.textContent = "данных нет";
    factsNode.appendChild(item);
    return;
  }

  facts.forEach((fact) => {
    const item = document.createElement("li");
    item.textContent = fact;
    factsNode.appendChild(item);
  });
}

function setCompositionText(node, composition) {
  const label = document.createElement("strong");
  label.textContent = "Состав:";
  node.replaceChildren(label, document.createTextNode(` ${composition}`));
}

function isMagnitPage(url) {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.hostname === "magnit.ru";
  } catch {
    return false;
  }
}

function setStatus(text, type) {
  statusNode.textContent = text;
  statusNode.className = "status";
  if (type === "ok") {
    statusNode.classList.add("status--ok");
  }
  if (type === "warn") {
    statusNode.classList.add("status--warn");
  }
}
