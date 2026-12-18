(() => {
  let account = { user: null, orders: [] };
  let activeTab = "pending";
  let selectedTab = false;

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

  function orderTitle(order) {
    const first = order.items?.[0];
    return first ? `${first.ticketTypeName} - ${first.eventName}` : `Orden ${order.id}`;
  }

  function ordersForTab() {
    if (activeTab === "pending") return account.orders.filter((order) => order.profileRequired);
    if (activeTab === "current") return account.orders.filter((order) => !order.profileRequired && ((order.tickets || []).length || (order.specialPasses || []).length));
    return account.orders;
  }

  function renderUser() {
    const node = HFC.$("#pitLaneUser");
    if (!account.user) {
      node.hidden = true;
      return;
    }
    node.hidden = false;
    const contact = [account.user.rut, account.user.email, account.user.phone].filter(Boolean).join(" · ");
    node.innerHTML = `
      <strong>${escapeHtml(account.user.name || "Asistente Honda Fest")}</strong>
      <span>${escapeHtml(contact)}</span>
    `;
  }

  function renderSpecialPass(pass) {
    const participation = pass.participation;
    const tickets = participation?.tickets || [];
    const registered = participation?.status === "registered" && tickets.length > 0;
    const inactive = participation?.status === "inactive";
    const label = registered ? "Participación confirmada" : inactive ? "Pase no vigente" : "Participación por confirmar";
    return `
      <section class="pit-draw" data-draw-state="${registered ? "registered" : inactive ? "inactive" : "pending"}" aria-label="Sorteo del Honda">
        <p class="pit-draw-kicker">Sorteo del Honda</p>
        <h4>${label}</h4>
        ${registered ? `
          <p>${tickets.length === 1 ? "Tu ticket está registrado." : `Tus ${tickets.length} tickets están registrados.`} No necesitas estar presente en el sorteo del Honda.</p>
          <ul class="pit-draw-tickets" aria-label="Tus tickets para el sorteo">
            ${tickets.map((code) => `<li><code>${escapeHtml(code)}</code></li>`).join("")}
          </ul>
        ` : `<p>${inactive ? "Este Pase no tiene tickets activos para el sorteo." : "Todavía no podemos confirmar tus tickets para el sorteo."}</p>`}
        <details class="pit-draw-pass">
          <summary>Ver detalles del Pase</summary>
          <div>
            <strong>${escapeHtml(pass.levelName || "Pase de Pistones")}</strong>
            <span>Código del Pase: <code>${escapeHtml(pass.code)}</code></span>
            ${pass.qrUrl ? `<img src="${escapeHtml(pass.qrUrl)}" alt="QR del Pase" width="128" height="128" loading="lazy" />` : ""}
            ${pass.code ? `<a href="/validar-pase?code=${encodeURIComponent(pass.code)}">Verificar Pase</a>` : ""}
            <small>El Pase no reemplaza una entrada al evento.</small>
          </div>
        </details>
      </section>
    `;
  }

  function renderOrder(order) {
    const pendingAction = order.profileRequired && order.enrollmentUrl
      ? `<a class="button primary" href="${escapeHtml(order.enrollmentUrl)}">Enrolar pendiente</a>`
      : "";
    const tickets = order.tickets || [];
    const specialPasses = order.specialPasses || [];
    const isPass = order.kind === "special_pass";
    return `
      <article class="purchase-card">
        <header>
          <div>
            <p class="section-kicker">${isPass ? order.status === "paid" ? "Compra pagada" : order.status === "cancelled_refunded" ? "Compra reembolsada" : "Compra de Pase" : escapeHtml(order.status || "")}</p>
            <h3>${escapeHtml(orderTitle(order))}</h3>
            <small>Orden ${escapeHtml(order.id || "")}</small>
          </div>
          <strong>${HFC.formatCurrency(order.total || 0)}</strong>
        </header>
        <ul class="order-items">
          ${(order.items || [])
            .map((item) => `<li>${escapeHtml(item.quantity)} x ${escapeHtml(item.ticketTypeName)} · ${escapeHtml(item.eventName)}</li>`)
            .join("")}
        </ul>
        ${isPass && specialPasses.length ? specialPasses.map(renderSpecialPass).join("") : tickets.length
          ? `<div class="ticket-grid">
              ${tickets
                .map(
                  (item) => `
                    <div class="ticket-pass">
                      <img src="${escapeHtml(item.qrUrl)}" alt="QR ${escapeHtml(item.code)}" />
                      <strong>${escapeHtml(item.levelName || item.ticketTypeName || "Entrada")}</strong>
                      <span>${escapeHtml(item.eventName || "")}</span>
                      <code>${escapeHtml(item.code)}</code>
                      <small>${escapeHtml(item.status || "")}</small>
                    </div>
                  `
                )
                .join("")}
            </div>`
          : `<div class="empty-state compact">Compra pagada pendiente de enrolamiento.</div>`}
        <div class="status-actions">
          ${pendingAction}
          ${order.invoice?.pdfUrl ? `<a class="button secondary" href="${escapeHtml(order.invoice.pdfUrl)}">Ver boleta</a>` : ""}
          ${!isPass && tickets[0]?.code ? `<a class="button secondary" href="/validar?code=${encodeURIComponent(tickets[0].code)}">Probar QR</a>` : ""}
        </div>
      </article>
    `;
  }

  function renderOrders() {
    renderUser();
    const list = HFC.$("#pitLaneList");
    const orders = ordersForTab();
    if (!orders.length) {
      const label = activeTab === "pending" ? "No tienes enrolamientos pendientes." : "No hay compras en esta vista.";
      list.innerHTML = `<div class="empty-state">${label}</div>`;
      return;
    }
    list.innerHTML = orders.map(renderOrder).join("");
  }

  function setAccount(data) {
    account = {
      user: data.user || null,
      orders: data.orders || []
    };
    if (data.token || data.user) HFC.saveAccountSession(data);
    HFC.$("#pitLaneLoginPanel").hidden = Boolean(data.user);
    if (!selectedTab && account.orders.some((order) => order.specialPasses?.length)) {
      activeTab = "current";
      HFC.$$("[data-pit-tab]").forEach((tab) => tab.classList.toggle("active", tab.dataset.pitTab === activeTab));
    }
    renderOrders();
  }

  async function loadSession(fromEmail) {
    try {
      const data = await HFC.api("/api/account/pit-lane");
      setAccount(data);
      if (fromEmail && data.user) HFC.$("#pitLaneBoard").scrollIntoView({ block: "start", behavior: "instant" });
    } catch {
      renderOrders();
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const accessParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const accessToken = accessParams.get("access_token");
    if (accessToken) {
      HFC.saveAccountSession({ token: accessToken });
      history.replaceState(null, "", `${location.pathname}${location.search}`);
    }
    const stored = HFC.getAccountUser();
    if (stored) {
      account.user = stored;
      renderUser();
    }

    HFC.$$("[data-pit-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        selectedTab = true;
        activeTab = button.dataset.pitTab;
        HFC.$$("[data-pit-tab]").forEach((tab) => tab.classList.toggle("active", tab === button));
        renderOrders();
      });
    });

    HFC.$("#pitLaneLoginForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const status = HFC.$("#pitLaneStatus");
      const submit = form.querySelector("button[type='submit']");
      submit.disabled = true;
      HFC.setStatus(status, "Preparando tu acceso seguro...");
      try {
        const data = await HFC.api("/api/account/access", {
          method: "POST",
          body: JSON.stringify({
            rut: form.rut.value,
            contact: form.contact.value
          })
        });
        HFC.setStatus(status, escapeHtml(data.message || "Revisa el correo registrado para abrir Mi Pit Lane."));
      } catch (error) {
        HFC.setStatus(status, error.message, true);
      } finally {
        submit.disabled = false;
      }
    });

    loadSession(Boolean(accessToken));
  });
})();
