(() => {
  const { get, element, request, photoUrl, money, statuses } = window.merch;
  const storageKey = "hfc-merch-cart";
  const checkout = get("checkout");
  const cartDialog = get("cart");
  const orderDialog = get("orderDialog");
  const cartStatus = get("cartStatus");
  let inventory = [];
  let activeCategory = "";
  let shippingPrice = null;
  let salesOpen = false;
  let catalogLoaded = false;
  let paying = false;
  let orderId = "";
  let orderTimer;
  let cart = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
    cart = new Map(saved.filter(([sku, qty]) => typeof sku === "string" && Number.isInteger(qty) && qty > 0 && qty <= 10));
  } catch { /* Cart remains available in memory. */ }

  function saveCart() {
    try { localStorage.setItem(storageKey, JSON.stringify([...cart])); } catch { /* Storage is optional. */ }
  }

  function changeCart(sku, quantity) {
    const product = inventory.find((row) => row.sku === sku);
    if (quantity > Math.min(product?.stock || 0, 10)) return false;
    if (quantity < 1) cart.delete(sku);
    else cart.set(sku, quantity);
    orderId = "";
    saveCart();
    renderCart();
    return true;
  }

  function renderCart() {
    let subtotal = 0;
    let invalid = false;
    const rows = [];
    for (const [sku, quantity] of cart) {
      const row = element("div", null, { class: "cart-row" });
      const product = inventory.find((entry) => entry.sku === sku);
      const label = element("div");
      const missing = !product || product.stock < quantity;
      invalid ||= missing;
      const name = [product?.name || sku, product?.variant].filter(Boolean).join(" · ");
      label.append(element("strong", name));
      if (product) {
        subtotal += product.price * quantity;
        label.append(element("small", missing ? `Disponibles: ${product.stock}` : money(product.price * quantity)));
      } else {
        label.append(element("small", "Producto no disponible"));
      }
      const qty = element("input", null, {
        type: "number", min: 1, max: Math.min(product?.stock || 0, 10), value: quantity,
        "aria-label": `Cantidad de ${name}`
      });
      qty.disabled = paying || !product?.stock;
      qty.onchange = () => {
        if (!Number.isInteger(qty.valueAsNumber) || qty.valueAsNumber < 1 || !changeCart(sku, qty.valueAsNumber)) {
          qty.value = quantity;
          cartStatus.textContent = "Revisa la cantidad disponible.";
        } else {
          [...get("cartItems").querySelectorAll("input")].find((input) => input.getAttribute("aria-label") === qty.getAttribute("aria-label"))?.focus();
        }
      };
      const remove = element("button", "Quitar", { type: "button", class: "outline", "aria-label": `Quitar ${name}` });
      remove.disabled = paying;
      remove.onclick = () => changeCart(sku, 0);
      row.append(label, qty, remove);
      rows.push(row);
    }
    get("cartCount").textContent = [...cart.values()].reduce((sum, n) => sum + n, 0);
    get("cartItems").replaceChildren(...(rows.length ? rows : [element("p", "Tu carrito está vacío.")]));
    checkout.hidden = !cart.size || !salesOpen;
    get("subtotal").textContent = money(subtotal);
    get("shipping").textContent = shippingPrice === 0 ? "Gratis" : money(shippingPrice);
    get("total").textContent = money(subtotal + (shippingPrice || 0));
    get("pay").disabled = invalid || paying;
    cartStatus.textContent = !catalogLoaded ? "Consultando disponibilidad…" : invalid && cart.size
      ? "Revisa los productos y las cantidades del carrito." : !salesOpen && cart.size ? "Los pagos aún no están disponibles." : "";
  }

  function renderCatalog() {
    const categories = [...new Set(inventory.map((row) => row.category))];
    if (activeCategory && !categories.includes(activeCategory)) activeCategory = "";
    const choices = categories.length ? ["", ...categories] : [];
    get("filters").replaceChildren(...choices.map((category) => {
      const button = element("button", category || "Todas", { type: "button", class: "outline", "aria-pressed": category === activeCategory });
      button.onclick = () => {
        activeCategory = category;
        renderCatalog();
        get("filters").querySelector('[aria-pressed="true"]')?.focus();
      };
      return button;
    }));
    const products = new Map();
    for (const row of inventory) {
      if (activeCategory && row.category !== activeCategory) continue;
      const key = JSON.stringify([row.category, row.name]);
      if (!products.has(key)) products.set(key, []);
      products.get(key).push(row);
    }
    get("catalog").replaceChildren(...[...products.values()].map((variants) => {
      const first = variants.find((variant) => variant.stock > 0) || variants[0];
      const article = element("article", null, { class: "product" });
      const photo = element("div", null, { class: "product-photo" });
      const body = element("div", null, { class: "product-body" });
      const title = element("h3", first.name);
      const notes = element("p");
      const price = element("strong", null, { class: "price" });
      const stock = element("p", null, { "aria-live": "polite" });
      const buy = element("div", null, { class: "product-buy" });
      const add = element("button", "Añadir al carrito", { type: "button", class: "primary" });
      const selection = element("select", null, { "aria-label": `Variante de ${first.name}` });
      const needsSelection = variants.length > 1 || Boolean(first.variant);
      let selected = first;
      variants.forEach((variant) => selection.append(element("option", variant.variant || variant.sku, { value: variant.sku })));
      selection.value = first.sku;
      function showVariant() {
        const pictured = selected.has_photo ? selected : variants.find((variant) => variant.has_photo);
        photo.replaceChildren(pictured
          ? element("img", null, { src: photoUrl(pictured), alt: [pictured.name, pictured.variant].filter(Boolean).join(" · "), loading: "lazy" })
          : element("span", "Foto próximamente"));
        notes.textContent = selected.description;
        notes.hidden = !selected.description;
        price.textContent = money(selected.price);
        stock.textContent = selected.stock ? `${selected.stock} disponible${selected.stock === 1 ? "" : "s"}` : "Agotado";
        add.disabled = !salesOpen || !selected.stock;
      }
      selection.onchange = () => {
        selected = variants.find((row) => row.sku === selection.value);
        showVariant();
      };
      add.onclick = () => {
        const quantity = (cart.get(selected.sku) || 0) + 1;
        const added = changeCart(selected.sku, quantity);
        if (!cartDialog.open) cartDialog.showModal();
        if (!added) cartStatus.textContent = "Alcanzaste la cantidad disponible para este producto.";
      };
      if (needsSelection) buy.append(selection);
      buy.append(stock, add);
      body.append(element("p", first.category, { class: "eyebrow" }), title, notes, price, buy);
      article.append(photo, body);
      showVariant();
      return article;
    }));
  }

  async function refreshCatalog() {
    try {
      const data = await request("/api/merch/catalog");
      inventory = data.products;
      shippingPrice = data.shipping;
      salesOpen = data.salesOpen;
      catalogLoaded = true;
      get("catalogStatus").textContent = inventory.length
        ? (salesOpen ? "" : "Ya puedes explorar la colección. Las ventas abrirán próximamente.")
        : "Pronto podrás conocer el merchandising oficial.";
    } catch (error) {
      salesOpen = false;
      get("catalogStatus").textContent = error.status === 503
        ? "Pronto podrás conocer el merchandising oficial." : "No pudimos cargar la colección. Intenta recargar la página.";
    }
    renderCatalog();
    renderCart();
  }

  get("openCart").onclick = () => {
    renderCart();
    cartDialog.showModal();
  };
  checkout.onsubmit = async (event) => {
    event.preventDefault();
    if (paying || !salesOpen || !cart.size) return;
    paying = true;
    orderId ||= crypto.randomUUID();
    const values = new FormData(checkout);
    const data = {
      id: orderId, items: [...cart].map(([sku, quantity]) => ({ sku, quantity })),
      customer: Object.fromEntries(values), acceptedDelivery: values.has("acceptedDelivery")
    };
    delete data.customer.acceptedDelivery;
    renderCart();
    cartStatus.textContent = "Abriendo Mercado Pago…";
    try {
      const { checkoutUrl } = await request("/api/merch/orders", { method: "POST", body: data });
      try { sessionStorage.setItem("hfc-merch-last-order", orderId); } catch { /* Optional. */ }
      window.location.assign(checkoutUrl);
    } catch (error) {
      paying = false;
      if (error.status === 409) await refreshCatalog();
      else renderCart();
      cartStatus.textContent = error.message;
    }
  };

  const returned = new URLSearchParams(location.search).get("order")?.replace(/^merch_/, "");
  async function refreshOrder() {
    clearTimeout(orderTimer);
    const status = get("orderStatus");
    status.textContent = "Consultando pago…";
    try {
      const { order } = await request(`/api/merch/orders/${encodeURIComponent(returned)}`);
      status.textContent = statuses[order.status];
      get("orderTotal").textContent = `Total ${money(order.total)}`;
      get("orderBookmark").hidden = false;
      const retry = get("retryCheckout");
      retry.hidden = !order.retry_checkout;
      if (order.retry_checkout) retry.href = order.retry_checkout;
      const tracking = get("orderTracking");
      if (order.tracking) {
        tracking.hidden = false;
        tracking.replaceChildren(`Código Blue Express: ${order.tracking} · `, element("a", "Seguimiento", {
          href: "https://www.blue.cl/", target: "_blank", rel: "noopener"
        }));
      }
      if (["paid", "packing", "shipped", "delivered"].includes(order.status)) {
        try {
          if (sessionStorage.getItem("hfc-merch-last-order") === returned) {
            cart.clear();
            saveCart();
            sessionStorage.removeItem("hfc-merch-last-order");
            renderCart();
          }
        } catch { /* Browser storage is optional. */ }
      }
      if (order.status === "pending" && orderDialog.open) orderTimer = setTimeout(refreshOrder, 7000);
    } catch (error) {
      status.textContent = error.message;
    }
  }
  get("refreshOrder").onclick = refreshOrder;
  orderDialog.addEventListener("close", () => clearTimeout(orderTimer));
  if (returned && /^[\da-f-]{36}$/i.test(returned)) {
    history.replaceState(null, "", `/tienda?order=${encodeURIComponent(returned)}`);
    orderDialog.showModal();
    void refreshOrder();
  }
  void refreshCatalog();
})();
