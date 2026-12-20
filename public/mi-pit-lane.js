(() => {
  let account = { user: null, orders: [] };
  let activeTab = "pending";
  let selectedTab = false;
  const drawAccessKey = "hfc_draw_access";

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

  function verifiedDraw(draw) {
    return draw?.status === "registered" && draw.folio && Array.isArray(draw.numbers) &&
      draw.numbers.length > 0 && draw.numbers.every((number) => Number.isSafeInteger(number) && number >= 0);
  }

  function renderDraw(draws = account.orders.filter((order) => order.status === "paid")
    .flatMap((order) => (order.specialPasses || []).map((pass) => pass.participation))) {
    const node = HFC.$("#pitLaneDraw");
    const groups = new Map();
    for (const draw of draws) {
      if (!verifiedDraw(draw)) continue;
      const { folio, numbers, drawDate } = draw;
      if (!groups.has(folio)) groups.set(folio, { tickets: new Set(), drawDate });
      for (const number of numbers) groups.get(folio).tickets.add(number);
    }
    node.hidden = !groups.size;
    node.innerHTML = Array.from(groups, ([folio, { tickets, drawDate }]) => `
      <section class="pit-race" aria-label="Sorteo del Honda">
        <header>
          <div><span>/// SORTEO DEL HONDA</span><i class="pit-flag" aria-hidden="true"></i></div>
          <h2>¡Ya estás en carrera!</h2>
        </header>
        <div class="pit-race-body">
          <h3>Participación confirmada</h3>
          <p>${tickets.size === 1 ? "Tienes un boleto registrado a tu nombre." : `Tienes ${tickets.size} boletos registrados a tu nombre, uno por cada Pistón.`} No necesitas activar nada.</p>
          <small>Folio del sorteo: <strong>${escapeHtml(folio)}</strong></small>
          <ul class="pit-draw-tickets" aria-label="Tus boletos para el sorteo">
            ${[...tickets].sort((a, b) => a - b).map((number) => `
              <li>
                <div><span>HONDA FEST CHILE</span><strong><small>N.º</small> <b>${number}</b></strong></div>
                <div aria-hidden="true">HFC<i class="pit-flag"></i></div>
              </li>`).join("")}
          </ul>
          <p>${drawDate ? `El sorteo del Honda se realiza el <strong>${escapeHtml(drawDate)}</strong>. ` : ""}No necesitas estar presente. Si ganas, te contactaremos por correo y teléfono.</p>
          <a href="/bases-sorteo-honda">Consultar las bases del sorteo</a>
        </div>
      </section>`).join("");
  }

  function renderSpecialPass(pass) {
    const participation = pass.participation;
    const registered = verifiedDraw(participation);
    const inactive = participation?.status === "inactive";
    const label = inactive ? "Pase no vigente" : "Participación por confirmar";
    return `
      <section class="pit-draw" data-draw-state="${registered ? "registered" : inactive ? "inactive" : "pending"}" aria-label="Sorteo del Honda">
        ${registered ? `<strong>${participation.numbers.length === 1 ? "Boleto" : "Boletos"} de este pase: ${participation.numbers.join(", ")}</strong>`
          : `<h4>${label}</h4><p>${inactive ? "Este Pase no tiene boletos activos para el sorteo." : "Todavía no podemos confirmar tus boletos para el sorteo."}</p>`}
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
    renderDraw();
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

  function scrollToPanel(panel) {
    const header = HFC.$(".site-header");
    if (header) {
      const stickyTop = parseFloat(getComputedStyle(header).top) || 0;
      panel.style.scrollMarginTop = `${Math.ceil(header.getBoundingClientRect().height + stickyTop + 12)}px`;
    }
    panel.scrollIntoView({ block: "start", behavior: "instant" });
  }

  async function loadSession(fromEmail) {
    try {
      const data = await HFC.api("/api/account/pit-lane");
      setAccount(data);
      if (data.user && (fromEmail || !HFC.$("#pitLaneDraw").hidden)) {
        const target = HFC.$("#pitLaneDraw").hidden ? "#pitLaneBoard" : "#pitLaneDraw";
        scrollToPanel(HFC.$(target));
      }
    } catch {
      renderOrders();
    }
  }

  async function openDrawLink(token) {
    const login = HFC.$("#pitLaneLoginPanel");
    const status = HFC.$("#pitLaneDrawStatus");
    const draw = HFC.$("#pitLaneDraw");
    login.hidden = true;
    HFC.$("#pitLaneTabs").hidden = true;
    HFC.$("#pitLaneList").hidden = true;
    HFC.setStatus(status, "Abriendo tus boletos…");
    try {
      if (!token) throw Object.assign(new Error(), { status: 401 });
      const data = await HFC.api("/api/account/draw-tickets", { headers: { Authorization: `Bearer ${token}` } });
      renderDraw(data.draws || []);
      status.hidden = true;
      if (draw.hidden) HFC.setStatus(status, "No hay boletos vigentes para mostrar.");
      scrollToPanel(draw.hidden ? HFC.$("#pitLaneBoard") : draw);
    } catch (error) {
      login.hidden = false;
      if (error.status === 401) {
        sessionStorage.removeItem(drawAccessKey);
        HFC.setStatus(HFC.$("#pitLaneStatus"), "Este enlace ya no está disponible. Ingresa para solicitar un nuevo enlace por correo.", true);
      } else {
        HFC.setStatus(HFC.$("#pitLaneStatus"), "No pudimos cargar tus boletos. Recarga la página para intentarlo de nuevo.", true);
      }
      status.hidden = true;
      scrollToPanel(login);
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const accessParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const drawLink = accessParams.has("boletos") || location.hash === "#mis-boletos";
    if (accessParams.has("boletos")) {
      sessionStorage.setItem(drawAccessKey, accessParams.get("boletos"));
      history.replaceState(null, "", `${location.pathname}${location.search}#mis-boletos`);
    }
    const accessToken = accessParams.get("access_token");
    if (!drawLink && accessToken) {
      HFC.saveAccountSession({ token: accessToken });
      history.replaceState(null, "", `${location.pathname}${location.search}`);
    }
    const stored = drawLink ? null : HFC.getAccountUser();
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

    if (drawLink) openDrawLink(sessionStorage.getItem(drawAccessKey));
    else loadSession(Boolean(accessToken));
  });
})();
