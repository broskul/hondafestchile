(() => {
  const CART_KEY = "hfc_cart";
  const BUYER_KEY = "hfc_buyer";
  const ACCOUNT_TOKEN_KEY = "hfc_account_token";
  const ACCOUNT_USER_KEY = "hfc_account_user";
  const TICKET_VAT_RATE = 0.19;
  const TICKET_SERVICE_CHARGE_RATE = 0.08;
  const TICKET_TOTAL_FACTOR = (1 + TICKET_VAT_RATE) * (1 + TICKET_SERVICE_CHARGE_RATE);

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function formatCurrency(value) {
    return new Intl.NumberFormat("es-CL", {
      style: "currency",
      currency: "CLP",
      maximumFractionDigits: 0
    }).format(value || 0);
  }

  function roundCurrency(value) {
    return Math.max(0, Math.round(Number(value || 0)));
  }

  function inferNetPriceFromGross(grossPrice) {
    return roundCurrency(Number(grossPrice || 0) / TICKET_TOTAL_FACTOR);
  }

  function priceBreakdownFromNet(netPrice) {
    const net = roundCurrency(netPrice);
    const netWithVat = roundCurrency(net * (1 + TICKET_VAT_RATE));
    const netWithServiceCharge = roundCurrency(net * (1 + TICKET_SERVICE_CHARGE_RATE));
    const serviceCharge = roundCurrency(netWithVat * TICKET_SERVICE_CHARGE_RATE);
    const total = roundCurrency(netWithVat + serviceCharge);
    return {
      netPrice: net,
      netWithVat,
      netWithServiceCharge,
      serviceCharge,
      total,
      vatRate: TICKET_VAT_RATE,
      serviceChargeRate: TICKET_SERVICE_CHARGE_RATE
    };
  }

  function priceBreakdownFromGross(grossPrice) {
    return priceBreakdownFromNet(inferNetPriceFromGross(grossPrice));
  }

  function priceBreakdownFromAvailability(availability = {}) {
    return availability.pricing || priceBreakdownFromNet(availability.netPrice ?? inferNetPriceFromGross(availability.price || 0));
  }

  function savePassCheckoutAccess(data) {
    if (!data.order?.id || !data.checkoutToken) return;
    sessionStorage.setItem(`hfc_pass_checkout:${data.order.id}`, data.checkoutToken);
  }

  async function api(path, options = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...(options.headers || {})
    };
    const accountToken = localStorage.getItem(ACCOUNT_TOKEN_KEY);
    if (accountToken && !headers.Authorization) {
      headers.Authorization = `Bearer ${accountToken}`;
    }
    const orderId = /^\/api\/orders\/([\w-]+)(?:\/|\?|$)/.exec(path)?.[1];
    const checkoutToken = orderId ? sessionStorage.getItem(`hfc_pass_checkout:${orderId}`) : null;
    if (checkoutToken) headers["x-checkout-token"] = checkoutToken;

    const response = await fetch(path, {
      ...options,
      headers
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const error = new Error(data.message || "No se pudo completar la accion");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function setStatus(element, html, isError = false) {
    if (!element) return;
    element.hidden = false;
    element.classList.toggle("error", isError);
    element.innerHTML = html;
  }

  function toast(message) {
    let node = $("#toast");
    if (!node) {
      node = document.createElement("div");
      node.id = "toast";
      node.className = "toast";
      node.setAttribute("role", "status");
      node.setAttribute("aria-live", "polite");
      document.body.appendChild(node);
    }

    node.textContent = message;
    node.hidden = false;
    clearTimeout(window.__hfcToastTimer);
    window.__hfcToastTimer = setTimeout(() => {
      node.hidden = true;
    }, 5200);
  }

  async function getCatalog() {
    if (!window.__hfcCatalog) {
      window.__hfcCatalog = api("/api/catalog");
    }
    return window.__hfcCatalog;
  }

  function ticketAvailability(ticket, eventId) {
    const fallbackPricing = ticket?.pricing || priceBreakdownFromNet(ticket?.netPrice ?? inferNetPriceFromGross(ticket?.price || 0));
    return (
      ticket?.availabilityByEvent?.[eventId] || {
        price: fallbackPricing.total,
        netPrice: fallbackPricing.netPrice,
        pricing: fallbackPricing,
        maxQuantity: ticket?.maxQuantity || 1,
        salePhaseId: ticket?.salePhaseId || null,
        salePhaseName: ticket?.salePhaseName || "No disponible",
        salePhaseKind: ticket?.salePhaseKind || null,
        saleRemaining: ticket?.saleRemaining,
        available: Boolean(ticket?.available)
      }
    );
  }

  function readCart() {
    try {
      return JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    } catch {
      return [];
    }
  }

  function saveCart(items) {
    localStorage.setItem(CART_KEY, JSON.stringify(items));
    updateCartBadge();
  }

  function lineKey(item) {
    return `${item.eventId}::${item.ticketTypeId}`;
  }

  function normalizeCartItem(item) {
    const quantity = Math.floor(Number(item.quantity || 1));
    return {
      eventId: String(item.eventId || ""),
      ticketTypeId: String(item.ticketTypeId || ""),
      quantity: Number.isFinite(quantity) ? Math.max(1, quantity) : 1
    };
  }

  function sameCartPayload(left, right) {
    return JSON.stringify(left.map(normalizeCartItem)) === JSON.stringify(right.map(normalizeCartItem));
  }

  function addToCart(item) {
    const cart = readCart();
    const existing = cart.find((candidate) => lineKey(candidate) === lineKey(item));
    if (existing) {
      existing.quantity += Number(item.quantity || 1);
    } else {
      cart.push({
        eventId: item.eventId,
        ticketTypeId: item.ticketTypeId,
        quantity: Number(item.quantity || 1)
      });
    }
    saveCart(cart);
    toast("Entrada agregada al carrito.");
    openCartDrawer();
  }

  function removeFromCart(eventId, ticketTypeId) {
    saveCart(readCart().filter((item) => item.eventId !== eventId || item.ticketTypeId !== ticketTypeId));
  }

  function clearCart() {
    saveCart([]);
  }

  function updateQuantity(eventId, ticketTypeId, quantity) {
    const safeQuantity = Math.max(1, Number(quantity || 1));
    const cart = readCart().map((item) =>
      item.eventId === eventId && item.ticketTypeId === ticketTypeId ? { ...item, quantity: safeQuantity } : item
    );
    saveCart(cart);
  }

  function getBuyer() {
    try {
      return JSON.parse(localStorage.getItem(BUYER_KEY) || "null");
    } catch {
      return null;
    }
  }

  function saveBuyer(buyer) {
    localStorage.setItem(BUYER_KEY, JSON.stringify(buyer));
  }

  function validEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
  }

  function cleanRut(value) {
    return String(value || "").replace(/[^0-9kK]/g, "").toUpperCase();
  }

  function validRut(value) {
    const clean = cleanRut(value);
    if (clean.length < 2) return false;
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1);
    let sum = 0;
    let multiplier = 2;
    for (let index = body.length - 1; index >= 0; index -= 1) {
      sum += Number(body[index]) * multiplier;
      multiplier = multiplier === 7 ? 2 : multiplier + 1;
    }
    const expected = 11 - (sum % 11);
    const expectedDv = expected === 11 ? "0" : expected === 10 ? "K" : String(expected);
    return dv === expectedDv;
  }

  function validPhone(value) {
    return String(value || "").replace(/[^\d]/g, "").length >= 8;
  }

  function getAccountUser() {
    try {
      return JSON.parse(localStorage.getItem(ACCOUNT_USER_KEY) || "null");
    } catch {
      return null;
    }
  }

  function saveAccountSession(data) {
    if (data.token) localStorage.setItem(ACCOUNT_TOKEN_KEY, data.token);
    if (data.user) localStorage.setItem(ACCOUNT_USER_KEY, JSON.stringify(data.user));
    if (data.user) {
      saveBuyer({
        email: data.user.email || "",
        rut: data.user.rut || "",
        phone: data.user.phone || "",
        termsAccepted: true
      });
    }
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => {
      const entities = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      };
      return entities[char];
    });
  }

  function updateEmailCheck(form) {
    const check = $("[data-email-check]", form);
    if (!check || !form.email) return;
    const email = String(form.email.value || "").trim();
    if (!email) {
      check.hidden = true;
      check.classList.remove("valid", "invalid");
      check.textContent = "";
      return;
    }

    const ok = validEmail(email);
    check.hidden = false;
    check.classList.toggle("valid", ok);
    check.classList.toggle("invalid", !ok);
    check.innerHTML = ok ? "<strong>Email verificado</strong>" : "<strong>Revisa el formato del correo</strong>";
  }

  function mountEmailChecks(root = document) {
    $$("[data-checkout-form]", root).forEach((form) => {
      if (!form.email || form.dataset.emailCheckMounted === "1") return;
      form.dataset.emailCheckMounted = "1";
      form.email.addEventListener("input", () => updateEmailCheck(form));
      form.email.addEventListener("blur", () => updateEmailCheck(form));
      updateEmailCheck(form);
    });
  }

  function applyCheckoutMode(root, catalog) {
    const internalCheckout = catalog?.integrations?.paymentMode === "mercadopago_api";
    const salesPaused = catalog?.sales?.enabled === false;
    $$("[data-checkout-form]", root).forEach((form) => {
      const wrapper = $("[data-rut-wrapper]", form);
      if (wrapper && form.rut) {
        wrapper.hidden = internalCheckout;
        form.rut.required = !internalCheckout;
      }
      const submit = $('button[type="submit"]', form);
      if (submit) {
        submit.disabled = salesPaused;
        submit.textContent = salesPaused ? "Venta temporalmente pausada" : "Pagar ahora";
      }
      let notice = $("[data-sales-hold-notice]", form);
      if (salesPaused && !notice) {
        notice = document.createElement("p");
        notice.className = "checkout-sales-hold-notice";
        notice.dataset.salesHoldNotice = "";
        submit?.before(notice);
      }
      if (notice) {
        notice.textContent = catalog.sales?.message || "La venta online está temporalmente pausada.";
        notice.hidden = !salesPaused;
      }
    });
  }

  async function configureCheckoutForms(root = document) {
    try {
      applyCheckoutMode(root, await getCatalog());
    } catch {
      // El backend validara si no logramos leer el modo de pago.
    }
  }

  function loadMercadoPagoSdk() {
    if (window.MercadoPago) return Promise.resolve();
    if (window.__hfcMercadoPagoSdkPromise) return window.__hfcMercadoPagoSdkPromise;

    window.__hfcMercadoPagoSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://sdk.mercadopago.com/js/v2";
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("No se pudo cargar Mercado Pago"));
      document.head.appendChild(script);
    });

    return window.__hfcMercadoPagoSdkPromise;
  }

  async function destroyMercadoPagoBrick() {
    if (!window.__hfcCardPaymentBrickController) return;
    try {
      await window.__hfcCardPaymentBrickController.unmount();
    } catch {
      // Mercado Pago may already have destroyed the iframe.
    }
    window.__hfcCardPaymentBrickController = null;
  }

  function cleanCartWithCatalog(catalog) {
    const rawItems = readCart();
    const detailsByKey = new Map();
    let removedCount = 0;
    let changed = false;

    rawItems.forEach((rawItem) => {
      const item = normalizeCartItem(rawItem);
      const event = catalog.events.find((candidate) => candidate.id === item.eventId);
      const ticket = catalog.ticketTypes.find((candidate) => candidate.id === item.ticketTypeId);

      if (!event || !ticket || ticket.entryType === "guest") {
        removedCount += item.quantity;
        changed = true;
        return;
      }

      const availability = ticketAvailability(ticket, event.id);
      if (!availability.available && catalog?.sales?.enabled !== false) {
        removedCount += item.quantity;
        changed = true;
        return;
      }

      const maxQuantity = Math.max(1, Number(availability.maxQuantity || ticket.maxQuantity || 1));
      const pricing = priceBreakdownFromAvailability(availability);
      const unitPrice = pricing.netWithVat;
      const paymentUnitPrice = pricing.total;
      const key = lineKey(item);
      const existing = detailsByKey.get(key);
      const quantity = Math.min((existing?.quantity || 0) + item.quantity, maxQuantity);

      if (existing) {
        changed = true;
        existing.quantity = quantity;
        existing.netSubtotal = pricing.netPrice * quantity;
        existing.vatAmount = (pricing.netWithVat - pricing.netPrice) * quantity;
        existing.subtotal = unitPrice * quantity;
        existing.serviceCharge = pricing.serviceCharge * quantity;
        existing.total = paymentUnitPrice * quantity;
        return;
      }

      if (item.quantity > maxQuantity) changed = true;
      detailsByKey.set(key, {
        eventId: item.eventId,
        ticketTypeId: item.ticketTypeId,
        quantity,
        eventName: event.name,
        ticketTypeName: ticket.name,
        description: ticket.description,
        unitPrice,
        paymentUnitPrice,
        pricing,
        netSubtotal: pricing.netPrice * quantity,
        vatAmount: (pricing.netWithVat - pricing.netPrice) * quantity,
        subtotal: unitPrice * quantity,
        serviceCharge: pricing.serviceCharge * quantity,
        total: paymentUnitPrice * quantity,
        maxQuantity
      });
    });

    const details = Array.from(detailsByKey.values());
    const items = details.map((item) => ({
      eventId: item.eventId,
      ticketTypeId: item.ticketTypeId,
      quantity: item.quantity
    }));

    if (!sameCartPayload(rawItems, items) || changed) {
      saveCart(items);
    }

    return { details, items, removedCount };
  }

  async function cleanCart() {
    const catalog = await getCatalog();
    return cleanCartWithCatalog(catalog);
  }

  async function cartDetails() {
    const cart = await cleanCart();
    return cart.details;
  }

  function updateCartBadge() {
    const count = readCart().reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    $$("[data-cart-count]").forEach((node) => {
      node.textContent = String(count);
    });
  }

  async function renderCart(container, options = {}) {
    if (!container) return;
    const catalog = await getCatalog();
    const { details, removedCount } = cleanCartWithCatalog(catalog);
    const netSubtotal = details.reduce((sum, item) => sum + item.netSubtotal, 0);
    const vatAmount = details.reduce((sum, item) => sum + item.vatAmount, 0);
    const subtotal = details.reduce((sum, item) => sum + item.subtotal, 0);
    const serviceCharge = details.reduce((sum, item) => sum + item.serviceCharge, 0);
    const total = details.reduce((sum, item) => sum + item.total, 0);
    const serviceChargeRates = Array.from(
      new Set(
        details
          .map((item) => Number(item.pricing?.serviceChargeRate))
          .filter((rate) => Number.isFinite(rate) && rate >= 0)
      )
    );
    const serviceChargeLabel =
      serviceChargeRates.length === 1
        ? `Cargo (${Math.round(serviceChargeRates[0] * 100)}%)`
        : "Cargo de servicio";
    const cleanupNotice = removedCount
      ? `<div class="status-box">Actualizamos tu carrito porque una entrada ya no esta disponible.</div>`
      : "";
    const salesHoldNotice = catalog?.sales?.enabled === false
      ? `<div class="cart-sales-hold">${escapeHtml(catalog.sales.message)}</div>`
      : "";

    if (!details.length) {
      container.innerHTML = `${cleanupNotice}${salesHoldNotice}<div class="empty-state">Tu carrito esta vacio.</div>`;
      return;
    }

    container.innerHTML = `
      ${cleanupNotice}
      ${salesHoldNotice}
      <div class="cart-lines">
        ${details
          .map(
            (item) => `
              <article class="cart-line">
                <div>
                  <strong>${item.ticketTypeName}</strong>
                  <span>${item.eventName}</span>
                  <small>${formatCurrency(item.pricing.netPrice)} neto c/u · IVA ${formatCurrency(item.pricing.netWithVat - item.pricing.netPrice)}</small>
                </div>
                <div class="cart-quantity-control" aria-label="Cantidad de ${escapeHtml(item.ticketTypeName)}">
                  <button class="icon-button" type="button" data-cart-quantity-step="-1"
                    data-event-id="${item.eventId}" data-ticket-type-id="${item.ticketTypeId}" data-quantity="${item.quantity}"
                    aria-label="Disminuir cantidad de ${escapeHtml(item.ticketTypeName)}" ${item.quantity <= 1 ? "disabled" : ""}>−</button>
                  <strong aria-live="polite">${item.quantity}</strong>
                  <button class="icon-button" type="button" data-cart-quantity-step="1"
                    data-event-id="${item.eventId}" data-ticket-type-id="${item.ticketTypeId}" data-quantity="${item.quantity}" data-max-quantity="${item.maxQuantity}"
                    aria-label="Aumentar cantidad de ${escapeHtml(item.ticketTypeName)}" ${item.quantity >= item.maxQuantity ? "disabled" : ""}>+</button>
                </div>
                <strong>${formatCurrency(item.subtotal)}</strong>
                <button class="icon-button" type="button" data-cart-remove data-event-id="${item.eventId}"
                  data-ticket-type-id="${item.ticketTypeId}" aria-label="Quitar">x</button>
              </article>
            `
          )
          .join("")}
      </div>
      <div class="cart-payment-summary">
        <div>
          <span>Neto entradas</span>
          <strong>${formatCurrency(netSubtotal)}</strong>
        </div>
        <div class="cart-tax-row">
          <span>IVA (19%)</span>
          <strong>${formatCurrency(vatAmount)}</strong>
        </div>
        <div>
          <span>Subtotal con IVA</span>
          <strong>${formatCurrency(subtotal)}</strong>
        </div>
        <div>
          <span>${serviceChargeLabel}</span>
          <strong>${formatCurrency(serviceCharge)}</strong>
        </div>
        <div class="cart-total">
          <span>Total pago</span>
          <strong>${formatCurrency(total)}</strong>
        </div>
      </div>
      <section class="cart-pistons-upgrade" aria-label="Mejora tu experiencia">
        <div>
          <p>Upgrade de experiencia</p>
          <h3>Accede a beneficios exclusivos.</h3>
          <span>Elige un Pase de 1 a 9 Pistones y participa por el sorteo de un Honda. Se compra por separado y no reemplaza tu entrada.</span>
        </div>
        <a class="button upgrade-button" href="/pases-especiales#niveles">Comprar Pistones</a>
      </section>
      ${options.full ? "" : `<a class="button secondary full" href="/carrito">Abrir carrito completo</a>`}
    `;

    $$('[data-cart-quantity-step]', container).forEach((button) => {
      button.addEventListener("click", async () => {
        const current = Number(button.dataset.quantity || 1);
        const maxQuantity = Number(button.dataset.maxQuantity || Number.MAX_SAFE_INTEGER);
        const next = Math.min(
          maxQuantity,
          Math.max(1, current + Number(button.dataset.cartQuantityStep || 0))
        );
        updateQuantity(button.dataset.eventId, button.dataset.ticketTypeId, next);
        await renderAllCarts();
      });
    });

    $$("[data-cart-remove]", container).forEach((button) => {
      button.addEventListener("click", async () => {
        removeFromCart(button.dataset.eventId, button.dataset.ticketTypeId);
        await renderAllCarts();
      });
    });
  }

  async function renderAllCarts() {
    await Promise.all(
      $$("[data-cart-list]").map((container) =>
        renderCart(container, { full: container.dataset.cartList === "full" })
      )
    );
    updateCartBadge();
  }

  function buyerFromForm(form) {
    return {
      email: String(form.email.value || "").trim().toLowerCase(),
      rut: String(form.rut?.value || "").trim(),
      phone: String(form.phone?.value || "").trim(),
      termsAccepted: Boolean(form.termsAccepted?.checked)
    };
  }

  async function checkoutCart(form, statusElement) {
    const catalog = await getCatalog();
    if (catalog.sales?.enabled === false) {
      setStatus(statusElement, catalog.sales.message || "La venta online está temporalmente pausada.");
      return;
    }
    const cart = cleanCartWithCatalog(catalog);
    const items = cart.items;

    if (cart.removedCount) {
      await renderAllCarts();
      setStatus(statusElement, "Actualizamos tu carrito porque una entrada ya no esta disponible. Continuaremos solo con las entradas vigentes.");
    }

    if (!items.length) {
      setStatus(statusElement, "El carrito no tiene entradas disponibles. Vuelve a la ticketera y elige una entrada vigente.", true);
      return;
    }

    if (catalog.integrations?.paymentMode !== "demo" && catalog.integrations?.checkoutStorageReady === false) {
      setStatus(
        statusElement,
        "La venta online esta casi lista. Falta conectar la base persistente antes de aceptar pagos.",
        true
      );
      return;
    }

    const buyer = buyerFromForm(form);
    if (!validEmail(buyer.email)) {
      setStatus(statusElement, "Ingresa un correo valido para recibir tus entradas.", true);
      return;
    }
    const rutRequired = catalog.integrations?.paymentMode !== "mercadopago_api";
    if (rutRequired && !validRut(buyer.rut)) {
      setStatus(statusElement, "Ingresa un RUT valido para asociar la compra a tu cuenta.", true);
      return;
    }
    if (!validPhone(buyer.phone)) {
      setStatus(statusElement, "Ingresa un telefono valido para recuperar tu cuenta si el correo falla.", true);
      return;
    }
    if (!buyer.termsAccepted) {
      setStatus(statusElement, "Acepta los terminos de uso de datos personales para continuar.", true);
      return;
    }
    saveBuyer(buyer);
    setStatus(statusElement, "Reservando tu carrito...");

    const data = await api("/api/orders/from-cart", {
      method: "POST",
      body: JSON.stringify({
        ...buyer,
        items
      })
    });
    if (data.accountToken || data.user) {
      saveAccountSession({ token: data.accountToken, user: data.user });
    }

    if (data.paymentMode === "mercadopago_api") {
      await renderInternalPayment(statusElement, data);
      return;
    }

    if (data.paymentMode === "mercadopago") {
      setStatus(
        statusElement,
        `<strong>Cuenta asociada.</strong><br />Te llevamos a Mercado Pago. Los datos del asistente se completan despues del pago.
        <div class="status-actions"><a class="button primary" href="${data.checkoutUrl}">Pagar</a></div>`
      );
      window.location.href = data.checkoutUrl;
      return;
    }

    setStatus(
      statusElement,
      `<strong>Orden demo creada.</strong><br />Total: ${formatCurrency(data.order.total)}
      <div class="status-actions"><button class="button primary" type="button" data-demo-pay="${data.order.id}">Confirmar pago</button></div>`
    );

    $(`[data-demo-pay="${data.order.id}"]`, statusElement)?.addEventListener("click", async () => {
      setStatus(statusElement, "Confirmando pago y emitiendo tickets...");
      const paid = await api(`/api/orders/${data.order.id}/simulate-payment`, {
        method: "POST",
        body: JSON.stringify({})
      });
      await renderOrderResult(statusElement, paid);
    });
  }

  async function renderInternalPayment(statusElement, data) {
    const order = data.order;
    const integrations = data.mercadoPagoPublicKey && typeof data.testMode === "boolean"
      ? null
      : (await getCatalog()).integrations;
    const publicKey = data.mercadoPagoPublicKey || integrations?.mercadoPagoPublicKey;
    if (!order || !publicKey) {
      setStatus(statusElement, "Mercado Pago no esta listo para pago interno.", true);
      return;
    }

    await destroyMercadoPagoBrick();
    const containerId = `cardPaymentBrick_${order.id}`;
    const feedbackId = `cardPaymentFeedback_${order.id}`;
    const testModeNotice = ((data.testMode ?? integrations?.testMode) || /^TEST-/i.test(publicKey))
      ? `<div class="payment-test-warning"><strong>Pago de prueba.</strong> No se emitiran compras reales en este ambiente.</div>`
      : "";
    setStatus(
      statusElement,
      `<strong>Orden registrada.</strong><br />Paga aqui mismo con tarjeta. Si Mercado Pago pide RUT, sera solo para procesar el pago.
      ${testModeNotice}
      <div class="internal-payment-shell">
        <div id="${containerId}" class="mp-card-brick"></div>
        <div id="${feedbackId}" class="payment-inline-status" role="status" aria-live="polite">Preparando pago seguro...</div>
      </div>`
    );

    const feedback = document.getElementById(feedbackId);

    try {
      await loadMercadoPagoSdk();
      const mp = new window.MercadoPago(publicKey, { locale: "es-CL" });
      const bricksBuilder = mp.bricks();
      const idempotencyKey = `${order.id}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

      window.__hfcCardPaymentBrickController = await bricksBuilder.create("cardPayment", containerId, {
        initialization: {
          amount: Number(order.total || 0)
        },
        callbacks: {
          onReady: () => {
            if (feedback) feedback.textContent = "Completa los datos de la tarjeta para confirmar.";
          },
          onSubmit: (formData) =>
            new Promise(async (resolve, reject) => {
              try {
                if (feedback) feedback.textContent = "Procesando pago...";
                const result = await api(`/api/orders/${order.id}/pay`, {
                  method: "POST",
                  headers: {
                    "x-idempotency-key": idempotencyKey
                  },
                  body: JSON.stringify({ formData })
                });
                resolve();
                await renderOrderResult(statusElement, result);
              } catch (error) {
                if (feedback) feedback.textContent = error.message;
                reject(error);
              }
            }),
          onError: (error) => {
            if (feedback) {
              feedback.textContent = error?.message || "Mercado Pago no pudo mostrar el formulario.";
            }
          }
        }
      });
    } catch (error) {
      setStatus(statusElement, error.message, true);
    }
  }

  async function renderOrderResult(statusElement, data) {
    await destroyMercadoPagoBrick();
    const order = data.order;
    if (!order) return;
    if (data.user?.email) {
      saveBuyer({
        email: data.user.email,
        rut: data.user.rut || "",
        phone: data.user.phone || "",
        termsAccepted: true
      });
    }

    if (order.status === "paid" && order.profileRequired) {
      if (order.kind !== "special_pass") {
        clearCart();
        await renderAllCarts();
      }
      const enrollmentAction = data.enrollmentUrl
        ? `<div class="status-actions"><a class="button primary" href="${escapeHtml(data.enrollmentUrl)}">Completar datos</a></div>`
        : "";
      setStatus(
        statusElement,
        `<strong>Pago confirmado.</strong><br />Te enviamos un correo con el botón y QR para completar los datos de ${order.kind === "special_pass" ? "tu Pase" : "enrolamiento"}.
        ${enrollmentAction}`
      );
      return;
    }

    if (order.status === "paid") {
      if (order.kind !== "special_pass") {
        clearCart();
        await renderAllCarts();
      }
      const tickets = data.tickets || [];
      const specialPasses = data.specialPasses || [];
      const issuedCodes = order.kind === "special_pass" ? specialPasses : tickets;
      setStatus(
        statusElement,
        `<strong>${order.kind === "special_pass" ? "Pase confirmado" : "Compra confirmada"}.</strong><br />${issuedCodes
          .map((item) => `<code>${item.code}</code>`)
          .join(" ")}
        <div class="status-actions"><a class="button secondary" href="/mi-pit-lane">Ver ${order.kind === "special_pass" ? "mi pase" : "mis entradas"}</a></div>`
      );
      return;
    }

    const isPass = order.kind === "special_pass";
    const retryUrl = isPass ? "/pases-especiales#comprar" : data.retryUrl || order.checkoutUrl || "/carrito";
    const supportEventName = orderEventNameForSupport(order);
    const whatsappUrl =
      data.whatsappUrl ||
      `https://wa.me/56975766596?text=${encodeURIComponent(`Hola Pablo, necesito ayuda con mi compra o entrada ${supportEventName}. Orden ${order.id}.`)}`;
    if (order.status === "payment_failed") {
      setStatus(
        statusElement,
        `<strong>${data.payment?.status === "rejected" ? "Tu pago fue rechazado." : "Compra no finalizada."}</strong><br />Puedes volver a intentarlo o consultar a soporte.
        <div class="status-actions">
          <a class="button primary" href="${escapeHtml(retryUrl)}">Intentar nuevamente</a>
          <a class="button secondary" href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noreferrer">Ayuda compra</a>
        </div>${bankTransferDetails(order)}`,
        true
      );
      bindTransferReceipt(statusElement, order);
      return;
    }

    if (isPass && order.status === "payment_pending") {
      setStatus(statusElement, `<strong>Tu pago está pendiente.</strong><br />Espera la confirmación de Mercado Pago antes de volver a pagar.
        <div class="status-actions"><a class="button secondary" href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noreferrer">Ayuda compra</a></div>`);
      return;
    }

    setStatus(
      statusElement,
      `<strong>Estamos comprobando la transaccion.</strong><br />Apenas Mercado Pago confirme el pago, te enviaremos el correo de confirmacion. Si cancelaste o no pudiste pagar, puedes intentarlo nuevamente o escribir a soporte de ticketera.
      <div class="status-actions">
        <a class="button secondary" href="${escapeHtml(retryUrl)}">Intentar nuevamente</a>
        <a class="button ghost-light" href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noreferrer">Ayuda compra</a>
      </div>`
    );
  }

  function bankTransferDetails(order) {
    const t = order.transfer;
    if (!t) return "";
    const rows = [
      ["Titular", t.holder], ["RUT", t.rut], ["Banco", t.bank], ["Tipo", t.type],
      ["N.º de cuenta", t.number], ["Monto", formatCurrency(t.amount)]
    ];
    const subject = encodeURIComponent("Comprobante de transferencia " + order.id);
    const canUpload = localStorage.getItem(ACCOUNT_TOKEN_KEY) || sessionStorage.getItem(`hfc_pass_checkout:${order.id}`);
    return `<details style="margin-top:16px;">
      <summary><strong>Pagar por transferencia</strong></summary>
      <p>${rows.map(([k, v]) => `<strong>${k}:</strong> ${escapeHtml(v)}`).join("<br>")}</p>
      <p>Envía el comprobante a <strong>${escapeHtml(t.email)}</strong> e indica la orden <strong>${escapeHtml(order.id)}</strong> antes del ${escapeHtml(t.closes)}.</p>
      <p>Ticketera debe verificar el abono antes de confirmar la compra. Si transfieres, no vuelvas a pagar en línea.</p>
      ${canUpload ? `<div class="form-grid stacked-form">
        <label>Comprobante JPG, PNG o PDF (máx. 2 MB) <input type="file" accept="image/jpeg,image/png,application/pdf" data-transfer-file></label>
        <div class="status-actions">
          <button class="button primary" type="button" data-transfer-upload>Subir comprobante</button>
          <button class="button secondary" type="button" data-transfer-paste>Pegar imagen</button>
        </div>
        <p data-transfer-receipt-status role="status" aria-live="polite" hidden></p>
      </div>` : ""}
      <a class="button secondary" href="mailto:${escapeHtml(t.email)}?subject=${subject}">Enviar comprobante por correo</a>
    </details>`;
  }

  function bindTransferReceipt(panel, order) {
    const input = $("[data-transfer-file]", panel);
    if (!input) return;
    const upload = $("[data-transfer-upload]", panel);
    const paste = $("[data-transfer-paste]", panel);
    const status = $("[data-transfer-receipt-status]", panel);
    const report = (message) => { status.hidden = false; status.textContent = message; };

    async function submit(file) {
      if (upload.disabled) return;
      if (!file || !["image/jpeg", "image/png", "application/pdf"].includes(file.type) || file.size > 2 * 1024 * 1024) {
        report("Selecciona una imagen JPG/PNG o un PDF de hasta 2 MB.");
        return;
      }
      upload.disabled = paste.disabled = input.disabled = true;
      report("Enviando comprobante…");
      try {
        const result = await api(`/api/orders/${encodeURIComponent(order.id)}/transfer-receipt`, {
          method: "POST", headers: { "Content-Type": file.type }, body: file
        });
        report(result.status === "accepted" ? "Comprobante recibido para revisión. La compra aún no está confirmada."
          : "La recepción está por confirmar. No lo envíes de nuevo todavía.");
      } catch (error) {
        const validation = [401, 403, 404, 409, 413, 415, 503].includes(error.status);
        report(validation ? error.message : "No pudimos confirmar la recepción. No lo envíes de nuevo todavía.");
        if (validation) upload.disabled = paste.disabled = input.disabled = false;
      }
    }

    upload.addEventListener("click", () => submit(input.files[0]));
    paste.addEventListener("click", async () => {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const type = item.types.find((type) => ["image/png", "image/jpeg"].includes(type));
          if (type) { await submit(await item.getType(type)); return; }
        }
      } catch { /* The browser may require the native paste shortcut. */ }
      report("Pega la imagen con Ctrl+V o elige un archivo.");
    });
    input.closest("details").addEventListener("paste", (event) => {
      const file = [...(event.clipboardData?.files || [])].find((file) => file.type.startsWith("image/"));
      if (!file) return;
      event.preventDefault();
      submit(file);
    });
  }

  function orderEventNameForSupport(order) {
    const eventNames = Array.from(
      new Set((order?.items || []).map((item) => String(item.eventName || "").trim()).filter(Boolean))
    );
    if (eventNames.length === 1) return eventNames[0];
    if (eventNames.length > 1) return eventNames.join(" y ");
    return "Honda Fest Chile";
  }

  async function inspectCheckoutReturn() {
    const params = new URLSearchParams(window.location.search);
    const payment = params.get("payment") || params.get("status") || params.get("collection_status");
    const orderId = params.get("order") || params.get("external_reference");
    if (!payment || !orderId) return;

    const statusElement = $("#checkoutStatus") || $("[data-checkout-status]");
    if (!statusElement) return;

    setStatus(statusElement, "Consultando estado de la orden...");
    try {
      const paymentId = params.get("payment_id") || params.get("collection_id");
      const data =
        paymentId && paymentId !== "null"
          ? await api(`/api/orders/${orderId}/sync-payment`, {
              method: "POST",
              body: JSON.stringify({ paymentId })
            })
          : await api(`/api/orders/${orderId}/checkout-return`, {
              method: "POST",
              body: JSON.stringify({
                payment,
                status: params.get("status"),
                collectionStatus: params.get("collection_status")
              })
            });
      await renderOrderResult(statusElement, data);
    } catch (error) {
      setStatus(statusElement, error.message, true);
    }
  }

  function prefillBuyerForms() {
    const buyer = getBuyer() || {};
    const accountUser = getAccountUser();
    if (!buyer.email && !accountUser) return;
    $$("[data-checkout-form]").forEach((form) => {
      const source = accountUser || buyer;
      if (form.email) form.email.value = buyer.email || "";
      if (source?.email && form.email) form.email.value = source.email || "";
      if (source?.rut && form.rut) form.rut.value = source.rut || "";
      if (source?.phone && form.phone) form.phone.value = source.phone || "";
      if (form.termsAccepted) form.termsAccepted.checked = Boolean(buyer.termsAccepted);
      updateEmailCheck(form);
    });
  }

  function openCartDrawer() {
    const drawer = $("#cartDrawer");
    if (!drawer) return;
    document.body.classList.add("cart-open");
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    renderAllCarts();
  }

  function closeCartDrawer() {
    const drawer = $("#cartDrawer");
    if (!drawer) return;
    document.body.classList.remove("cart-open");
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }

  function mountCartDrawer() {
    if ($("#cartDrawer")) return;
    const drawer = document.createElement("aside");
    drawer.id = "cartDrawer";
    drawer.className = "cart-drawer";
    drawer.setAttribute("aria-hidden", "true");
    drawer.innerHTML = `
      <div class="cart-backdrop" data-cart-close></div>
      <div class="cart-shell" role="dialog" aria-modal="true" aria-labelledby="cartDrawerTitle">
        <header class="cart-header">
          <div>
            <p class="section-kicker">Carrito</p>
            <h2 id="cartDrawerTitle">Tu seleccion</h2>
          </div>
          <button class="icon-button" type="button" data-cart-close aria-label="Cerrar">x</button>
        </header>
        <div data-cart-list></div>
        <form class="checkout-box" data-checkout-form>
          <label>
            Correo electronico
            <input name="email" type="email" required placeholder="tu@correo.cl" />
          </label>
          <label data-rut-wrapper>
            RUT
            <input name="rut" required placeholder="12.345.678-5" />
          </label>
          <label>
            Telefono
            <input name="phone" type="tel" required placeholder="+56 9 1234 5678" />
          </label>
          <label class="terms-check">
            <input name="termsAccepted" type="checkbox" required />
            <span>Acepto el <a href="/terminos-datos-personales" target="_blank" rel="noreferrer">uso de mis datos personales</a></span>
          </label>
          <div class="email-check" data-email-check hidden></div>
          <button class="button primary full" type="submit">Pagar ahora</button>
        </form>
        <div class="status-box" data-checkout-status hidden></div>
      </div>
    `;
    document.body.appendChild(drawer);

    $$("[data-cart-close]", drawer).forEach((node) => node.addEventListener("click", closeCartDrawer));
    const form = $("[data-checkout-form]", drawer);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        await checkoutCart(form, $("[data-checkout-status]", drawer));
      } catch (error) {
        setStatus($("[data-checkout-status]", drawer), error.message, true);
      }
    });
    prefillBuyerForms();
    mountEmailChecks(drawer);
    configureCheckoutForms(drawer);
    renderAllCarts();
  }

  document.addEventListener("DOMContentLoaded", () => {
    mountCartDrawer();
    updateCartBadge();
    prefillBuyerForms();
    mountEmailChecks();
    configureCheckoutForms();
    inspectCheckoutReturn();
    $$("[data-cart-open]").forEach((button) => button.addEventListener("click", openCartDrawer));
  });

  window.HFC = {
    $,
    $$,
    addToCart,
    api,
    cartDetails,
    checkoutCart,
    clearCart,
    formatCurrency,
    getAccountUser,
    getCatalog,
    inferNetPriceFromGross,
    priceBreakdownFromAvailability,
    priceBreakdownFromGross,
    priceBreakdownFromNet,
    ticketAvailability,
    openCartDrawer,
    prefillBuyerForms,
    renderAllCarts,
    renderInternalPayment,
    renderOrderResult,
    saveAccountSession,
    savePassCheckoutAccess,
    setStatus,
    toast
  };
})();
