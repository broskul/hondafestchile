(() => {
  let catalog = null;
  let selectedLevel = null;

  const escapeHtml = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

  function pistonLabel(count) {
    return Number(count) === 1 ? "Pistón" : "Pistones";
  }

  function pistonIconRow(count) {
    const visible = Math.min(Number(count || 0), 9);
    return `<div class="piston-row" aria-label="${visible} ${pistonLabel(visible)}">${Array.from(
      { length: visible },
      () => '<span class="mini-piston" aria-hidden="true"></span>'
    ).join("")}</div>`;
  }

  function renderLevels() {
    const grid = HFC.$("#passLevelGrid");
    const purchaseAvailable = Boolean(catalog.active);
    grid.innerHTML = catalog.levels
      .map(
        (level) => `
          <article class="pass-level-card accent-${escapeHtml(level.accent)} ${level.featured ? "featured" : ""}" data-level-card="${escapeHtml(level.id)}">
            ${level.featured ? '<span class="level-featured">Nivel destacado</span>' : ""}
            <div class="pass-level-number"><strong>${level.pistons}</strong><span>${pistonLabel(level.pistons)}</span></div>
            ${pistonIconRow(level.pistons)}
            <h3>${escapeHtml(level.name)}</h3>
            <p>Activa beneficios exclusivos con ${escapeHtml(catalog.physicalFormat.toLowerCase())} y experiencias presenciales. Sus ${level.pistons} ${pistonLabel(level.pistons).toLowerCase()} quedan asociados al RUT del titular para participar en los sorteos.</p>
            <strong class="pass-level-price">${HFC.formatCurrency(level.price)}</strong>
            <button class="button ${level.featured ? "primary" : "secondary"} full" type="button" data-select-level="${escapeHtml(level.id)}" ${purchaseAvailable ? "" : "disabled"}>${purchaseAvailable ? "Elegir este Pase" : "Próximamente"}</button>
            <small>NO ES VÁLIDO COMO ENTRADA</small>
          </article>`
      )
      .join("");

    HFC.$$('[data-select-level]').forEach((button) => {
      button.addEventListener("click", () => selectLevel(button.dataset.selectLevel));
    });
  }

  function renderBenefits() {
    HFC.$("#commonBenefitList").innerHTML = catalog.commonBenefits
      .map((benefit) => `<div><span aria-hidden="true">✓</span><p>${escapeHtml(benefit)}</p></div>`)
      .join("");
    HFC.$("#pickupEventDay").textContent = catalog.pickup.eventDay;
    HFC.$("#pickupPreEvent").textContent = catalog.pickup.preEvent;
  }

  function selectLevel(levelId) {
    if (!catalog.active) return;
    selectedLevel = catalog.levels.find((level) => level.id === levelId) || null;
    if (!selectedLevel) return;
    HFC.$$('[data-level-card]').forEach((card) => card.classList.toggle("selected", card.dataset.levelCard === levelId));
    const form = HFC.$("#specialPassCheckoutForm");
    form.levelId.value = selectedLevel.id;
    const payButton = HFC.$("#specialPassPayButton");
    payButton.disabled = false;
    payButton.textContent = `Pagar ${HFC.formatCurrency(selectedLevel.price)}`;
    HFC.$("#selectedPassSummary").innerHTML = `
      <p class="section-kicker">Tu selección</p>
      <div class="selected-pass-lockup"><span>${selectedLevel.pistons}</span><div><small>${pistonLabel(selectedLevel.pistons)}</small><h2>${escapeHtml(selectedLevel.name)}</h2></div></div>
      <strong>${HFC.formatCurrency(selectedLevel.price)}</strong>
      <p>Incluye ${escapeHtml(catalog.physicalFormat.toLowerCase())}, experiencias presenciales y ${selectedLevel.pistons} ${pistonLabel(selectedLevel.pistons).toLowerCase()} asociados al RUT del titular. Próximamente se publicarán nuevos beneficios por nivel.</p>
      <div class="not-entry-inline">${escapeHtml(catalog.notEntryLabel)}</div>`;
    HFC.$("#comprar").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function validEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
  }

  function validName(value) {
    return String(value || "").trim().replace(/\s+/g, " ").length >= 3;
  }

  function validRut(value) {
    const clean = String(value || "").replace(/[^0-9kK]/g, "").toUpperCase();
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
    return String(value || "").replace(/\D/g, "").length >= 8;
  }

  async function handleCreatedOrder(data, status) {
    HFC.savePassCheckoutAccess(data);
    if (data.paymentMode === "mercadopago_api") {
      await HFC.renderInternalPayment(status, data);
      return;
    }
    if (data.paymentMode === "mercadopago") {
      HFC.setStatus(status, `<strong>Orden creada.</strong><br>Te llevamos a Mercado Pago para completar la compra.<div class="status-actions"><a class="button primary" href="${escapeHtml(data.checkoutUrl)}">Ir a pagar</a></div>`);
      window.location.href = data.checkoutUrl;
      return;
    }
    HFC.setStatus(status, `<strong>Orden demo creada.</strong><br>Total: ${HFC.formatCurrency(data.order.total)}<div class="status-actions"><button class="button primary" type="button" data-pass-demo-pay>Confirmar pago demo</button></div>`);
    HFC.$("[data-pass-demo-pay]", status)?.addEventListener("click", async () => {
      HFC.setStatus(status, "Confirmando el pago y preparando el enrolamiento...");
      const paid = await HFC.api(`/api/orders/${encodeURIComponent(data.order.id)}/simulate-payment`, { method: "POST", body: "{}" });
      await HFC.renderOrderResult(status, paid);
    });
  }

  async function mountCheckout() {
    const form = HFC.$("#specialPassCheckoutForm");
    const status = HFC.$("#checkoutStatus");
    form.rulesVersion.value = catalog.rulesVersion || form.rulesVersion.value;
    HFC.$("#rulesVersionLabel").textContent = form.rulesVersion.value;
    const stored = HFC.getAccountUser?.();
    if (stored?.name) form.name.value = stored.name;
    if (stored?.rut) form.rut.value = stored.rut;
    if (stored?.email) form.email.value = stored.email;
    if (stored?.phone) form.phone.value = stored.phone;
    if (!catalog.active) {
      form.querySelectorAll("input, button").forEach((field) => {
        field.disabled = true;
      });
      HFC.setStatus(status, catalog.unavailableMessage || "Los Pases estarán disponibles próximamente.");
      return;
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!selectedLevel) return HFC.setStatus(status, "Selecciona un Pase.", true);
      const payload = Object.fromEntries(new FormData(form).entries());
      payload.termsAccepted = form.termsAccepted.checked;
      payload.rulesAccepted = form.rulesAccepted.checked;
      payload.notEntryAccepted = form.notEntryAccepted.checked;
      payload.rulesVersion = catalog.rulesVersion || form.rulesVersion.value;
      if (!validName(payload.name)) return HFC.setStatus(status, "Ingresa el nombre completo del titular.", true);
      if (!validRut(payload.rut)) return HFC.setStatus(status, "Ingresa un RUT válido para asociar el Pase y cada Pistón.", true);
      if (!validEmail(payload.email)) return HFC.setStatus(status, "Ingresa un correo válido.", true);
      if (!validPhone(payload.phone)) return HFC.setStatus(status, "Ingresa un teléfono válido.", true);
      if (!payload.termsAccepted || !payload.rulesAccepted || !payload.notEntryAccepted) return HFC.setStatus(status, "Debes aceptar las tres confirmaciones para continuar.", true);
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      HFC.setStatus(status, "Creando tu Pase...");
      try {
        const data = await HFC.api("/api/special-passes/orders", { method: "POST", body: JSON.stringify(payload) });
        await handleCreatedOrder(data, status);
      } catch (error) {
        const actionError = error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
        HFC.setStatus(
          status,
          actionError
            ? escapeHtml(error.message)
            : "No pudimos abrir el pago en este momento. Espera unos segundos y vuelve a intentarlo. Si ya ingresaste tu tarjeta, revisa el estado en Mercado Pago antes de volver a pagar.",
          true
        );
      } finally {
        submit.disabled = false;
      }
    });
  }

  async function init() {
    try {
      const data = await HFC.api("/api/special-passes/catalog");
      catalog = data.specialPass;
      renderLevels();
      renderBenefits();
      await mountCheckout();
    } catch (error) {
      HFC.$("#passLevelGrid").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
