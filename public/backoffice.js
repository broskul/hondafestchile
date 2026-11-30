let adminToken = localStorage.getItem("hfc_admin_token") || "";
let backofficeData = null;
let activeTab = "bi";

async function adminApi(path, options = {}) {
  return HFC.api(path, {
    ...options,
    headers: {
      "x-admin-token": adminToken,
      ...(options.headers || {})
    }
  });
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

function dateInputValue(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset();
  const local = new Date(date.getTime() - offset * 60000);
  return local.toISOString().slice(0, 16);
}

function readNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function phasePricing(phase = {}) {
  return phase.pricing || HFC.priceBreakdownFromNet(phase.netPrice ?? HFC.inferNetPriceFromGross(phase.price || 0));
}

function phaseWithPricing(phase = {}, fallbackPrice = 0) {
  const hasNetPrice = phase.netPrice !== undefined && phase.netPrice !== null && phase.netPrice !== "";
  const pricing = HFC.priceBreakdownFromNet(
    hasNetPrice ? phase.netPrice : HFC.inferNetPriceFromGross(phase.price || fallbackPrice)
  );
  return {
    ...phase,
    price: pricing.total,
    netPrice: pricing.netPrice,
    pricing
  };
}

function makeId(prefix, value = "") {
  const slug = String(value || prefix)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  const uuid = globalThis.crypto?.randomUUID?.();
  const suffix = uuid?.slice(0, 8) || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}-${slug || "nuevo"}-${suffix}`;
}

function optionList(items, selected) {
  return items
    .map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === selected ? "selected" : ""}>${escapeHtml(item.name)}</option>`)
    .join("");
}

const ENTRY_TYPE_OPTIONS = [
  { id: "attendee", name: "Asistente" },
  { id: "pilot", name: "Piloto" },
  { id: "guest", name: "Invitado (organizacion)" }
];

function normalizeEntryType(value) {
  return ENTRY_TYPE_OPTIONS.some((option) => option.id === value) ? value : "attendee";
}

function entryTypeOptions(selected) {
  const value = normalizeEntryType(selected);
  return ENTRY_TYPE_OPTIONS.map(
    (option) => `<option value="${option.id}" ${option.id === value ? "selected" : ""}>${escapeHtml(option.name)}</option>`
  ).join("");
}

function phaseBadge(phase) {
  const limit = phase.quota ? `${phase.quota} cupos` : "sin limite";
  const pricing = phasePricing(phase);
  return `${escapeHtml(phase.name)} - neto ${HFC.formatCurrency(pricing.netPrice)} / final ${HFC.formatCurrency(pricing.total)} - ${limit}`;
}

function defaultPhase(kind, ticket = {}) {
  const labels = {
    preventa: "Preventa",
    general: "Venta general",
    puerta: "Puerta"
  };
  const sortOrder = {
    preventa: 10,
    general: 20,
    puerta: 30
  };
  const pricing = HFC.priceBreakdownFromNet(ticket.netPrice ?? HFC.inferNetPriceFromGross(ticket.price || 0));
  return phaseWithPricing({
    id: kind,
    kind,
    name: labels[kind] || kind,
    price: pricing.total,
    netPrice: pricing.netPrice,
    pricing,
    quota: kind === "preventa" ? 100 : null,
    startsAt: "",
    endsAt: "",
    perOrderLimit: Number(ticket.maxQuantity || 1),
    enabled: kind !== "puerta",
    sortOrder: sortOrder[kind] || 99
  });
}

function ensureTicketPhases(ticket) {
  const phases = Array.isArray(ticket.phases) ? ticket.phases : [];
  return ["preventa", "general", "puerta"].map((kind) => {
    const existing = phases.find((phase) => (phase.kind || phase.id) === kind);
    const base = defaultPhase(kind, ticket);
    if (!existing) return base;
    const merged = { ...base, ...existing, id: kind, kind };
    if (existing.netPrice === undefined && existing.basePrice === undefined && existing.priceNet === undefined) {
      delete merged.netPrice;
      delete merged.pricing;
    }
    return phaseWithPricing(merged, existing.price || base.price);
  });
}

function newEventDraft() {
  return {
    id: makeId("event", "evento"),
    name: "Nuevo evento",
    eyebrow: "Evento",
    dateLabel: "",
    eventDate: "",
    venue: "",
    city: "Chile",
    summary: "",
    highlights: [],
    accent: "honda",
    active: true
  };
}

function newTicketDraft() {
  const ticket = {
    id: makeId("ticket", "entrada"),
    name: "Nueva entrada",
    description: "",
    price: 0,
    netPrice: 0,
    pricing: HFC.priceBreakdownFromNet(0),
    entryType: "attendee",
    maxQuantity: 6,
    eventIds: [],
    active: true
  };
  ticket.phases = ensureTicketPhases(ticket);
  return ticket;
}

function phaseRule(kind) {
  if (kind === "preventa") return "La venta general espera a que estos cupos lleguen a 0.";
  if (kind === "general") return "Se activa sola cuando no quedan cupos de preventa.";
  if (kind === "puerta") return "Solo se publica el dia indicado como fecha real del evento.";
  return "";
}

function renderKpis(data) {
  return `
    <div class="kpi-grid">
      <div class="kpi"><span>Ventas</span><strong>${data.summary.orders}</strong></div>
      <div class="kpi"><span>Pagadas</span><strong>${data.summary.paidOrders}</strong></div>
      <div class="kpi"><span>Ingresos</span><strong>${HFC.formatCurrency(data.summary.revenue)}</strong></div>
      <div class="kpi"><span>Entradas</span><strong>${data.summary.tickets}</strong></div>
      <div class="kpi"><span>Invitados</span><strong>${data.summary.guestTickets}</strong></div>
      <div class="kpi"><span>Enrolados</span><strong>${data.summary.enrolados}</strong></div>
    </div>
  `;
}

function renderBi(data) {
  const rows = (title, items) => `
    <section class="admin-table-section">
      <h2>${title}</h2>
      <div class="table-scroll">
        <table class="admin-table">
          <thead><tr><th>Nombre</th><th>Vendidas</th><th>Invitados</th><th>Ingresos</th></tr></thead>
          <tbody>
            ${items
              .map(
                (item) => `
                  <tr>
                    <td>${escapeHtml(item.name)}</td>
                    <td>${item.sold}</td>
                    <td>${item.guests}</td>
                    <td>${HFC.formatCurrency(item.revenue)}</td>
                  </tr>
                `
              )
              .join("") || `<tr><td colspan="4">Sin ventas todavia.</td></tr>`}
          </tbody>
        </table>
      </div>
    </section>
  `;

  return `
    ${renderKpis(data)}
    <div class="admin-grid two">
      ${rows("BI por evento", data.bi.byEvent)}
      ${rows("BI por tipo de entrada", data.bi.byTicket)}
    </div>
    ${rows("BI por etapa de venta", data.bi.byPhase)}
  `;
}

function renderTicketing(data) {
  const events = data.ticketing.events || [];
  const ticketTypes = (data.ticketing.ticketTypes || []).map((ticket) => ({
    ...ticket,
    entryType: normalizeEntryType(ticket.entryType),
    phases: ensureTicketPhases(ticket)
  }));
  return `
    <form id="ticketingForm" class="admin-editor">
      <section class="admin-table-section">
        <div class="admin-toolbar">
          <h2>Eventos</h2>
          <button class="button secondary" type="button" data-add-event>Crear evento</button>
        </div>
        <div class="admin-card-grid">
          ${
            events
            .map(
              (event) => `
                <article class="admin-card" data-event-card="${escapeHtml(event.id)}">
                  <div class="admin-card-heading">
                    <div>
                      <strong>${escapeHtml(event.name)}</strong>
                      <small>${escapeHtml(event.venue || event.dateLabel || "Evento sin fecha publicada")}</small>
                    </div>
                    <button class="button ghost-light" type="button" data-remove-event="${escapeHtml(event.id)}">Eliminar</button>
                  </div>
                  <label>Nombre <input data-event-field="name" value="${escapeHtml(event.name)}" /></label>
                  <label>Fecha visible <input data-event-field="dateLabel" value="${escapeHtml(event.dateLabel || "")}" /></label>
                  <label>Fecha real <input data-event-field="eventDate" type="datetime-local" value="${dateInputValue(event.eventDate)}" /></label>
                  <label>Recinto <input data-event-field="venue" value="${escapeHtml(event.venue || "")}" /></label>
                  <label class="full">Resumen <input data-event-field="summary" value="${escapeHtml(event.summary || "")}" /></label>
                </article>
              `
            )
            .join("") || `<div class="empty-state">Aun no hay eventos creados.</div>`
          }
        </div>
      </section>

      <section class="admin-table-section">
        <div class="admin-toolbar">
          <h2>Entradas y valores</h2>
          <button class="button secondary" type="button" data-add-ticket>Crear entrada</button>
        </div>
        <div class="admin-card-grid">
          ${
            ticketTypes
            .map(
              (ticket) => `
                <article class="admin-card admin-card--wide" data-ticket-card="${escapeHtml(ticket.id)}">
                  <div class="admin-card-heading">
                    <div>
                      <strong>${escapeHtml(ticket.name)}</strong>
                      <small>${escapeHtml(ticket.description || "")}</small>
                    </div>
                    <button class="button ghost-light" type="button" data-remove-ticket="${escapeHtml(ticket.id)}">Eliminar</button>
                  </div>
                  <div class="form-grid">
                    <label>Nombre <input data-ticket-field="name" value="${escapeHtml(ticket.name)}" /></label>
                    <label>Tipo de entrada <select data-ticket-field="entryType">${entryTypeOptions(ticket.entryType)}</select></label>
                    <label>Max. por compra <input data-ticket-field="maxQuantity" type="number" min="1" value="${ticket.maxQuantity}" /></label>
                    <label class="full">Descripcion <input data-ticket-field="description" value="${escapeHtml(ticket.description || "")}" /></label>
                    <fieldset class="full admin-check-list">
                      <legend>Eventos donde se vende</legend>
                      ${
                        events
                          .map((event) => {
                            const checked =
                              !Array.isArray(ticket.eventIds) || !ticket.eventIds.length || ticket.eventIds.includes(event.id);
                            return `<label><input data-ticket-event type="checkbox" value="${escapeHtml(event.id)}" ${checked ? "checked" : ""} /> ${escapeHtml(event.name)}</label>`;
                          })
                          .join("") || `<span class="muted-inline">Crea un evento para asignar esta entrada.</span>`
                      }
                    </fieldset>
                  </div>
                  <div class="phase-grid">
                    ${ticket.phases
                      .map(
                        (phase) => {
                          const pricing = phasePricing(phase);
                          return `
                          <fieldset class="phase-card" data-phase-card="${escapeHtml(phase.id)}">
                            <legend>${phaseBadge(phase)}</legend>
                            <label>Activa <input data-phase-field="enabled" type="checkbox" ${phase.enabled ? "checked" : ""} /></label>
                            <label>Nombre <input data-phase-field="name" value="${escapeHtml(phase.name)}" /></label>
                            <label class="full">Valor neto sin cargo ni IVA <input data-phase-field="netPrice" type="number" min="0" step="100" value="${pricing.netPrice}" /></label>
                            <div class="phase-price-preview">
                              <label>Sin cargo + IVA <input data-phase-preview="netWithVat" readonly value="${HFC.formatCurrency(pricing.netWithVat)}" /></label>
                              <label>Con cargo neto <input data-phase-preview="netWithServiceCharge" readonly value="${HFC.formatCurrency(pricing.netWithServiceCharge)}" /></label>
                              <label>Con cargo + IVA <input data-phase-preview="total" readonly value="${HFC.formatCurrency(pricing.total)}" /></label>
                            </div>
                            <label>Cupos fase <input data-phase-field="quota" type="number" min="0" placeholder="Sin limite" value="${phase.quota || ""}" /></label>
                            <label>Max. por compra <input data-phase-field="perOrderLimit" type="number" min="1" value="${phase.perOrderLimit}" /></label>
                            <small>${phaseRule(phase.kind || phase.id)}</small>
                          </fieldset>
                        `;
                        }
                      )
                      .join("")}
                  </div>
                </article>
              `
            )
            .join("") || `<div class="empty-state">Aun no hay entradas creadas.</div>`
          }
        </div>
      </section>
      <button class="button primary" type="submit">Guardar entradas</button>
      <div class="status-box" id="ticketingStatus" hidden></div>
    </form>
  `;
}

function collectTicketingForm(form) {
  const eventCards = Array.from(form.querySelectorAll("[data-event-card]"));
  const ticketCards = Array.from(form.querySelectorAll("[data-ticket-card]"));
  const eventIds = eventCards.map((card) => card.dataset.eventCard);
  const events = eventCards.map((card) => ({
    id: card.dataset.eventCard,
    name: card.querySelector('[data-event-field="name"]').value.trim() || "Evento",
    eyebrow: "Evento",
    dateLabel: card.querySelector('[data-event-field="dateLabel"]').value.trim(),
    eventDate: card.querySelector('[data-event-field="eventDate"]').value,
    venue: card.querySelector('[data-event-field="venue"]').value.trim(),
    city: "Chile",
    summary: card.querySelector('[data-event-field="summary"]').value.trim(),
    highlights: [],
    accent: "honda",
    active: true
  }));

  const ticketing = {
    events,
    ticketTypes: ticketCards.map((card) => {
      const maxQuantity = readNumber(card.querySelector('[data-ticket-field="maxQuantity"]').value, 1);
      const phases = Array.from(card.querySelectorAll("[data-phase-card]")).map((phaseCard, index) => {
        const phaseId = phaseCard.dataset.phaseCard;
        const netPrice = readNumber(phaseCard.querySelector('[data-phase-field="netPrice"]').value, 0);
        const pricing = HFC.priceBreakdownFromNet(netPrice);
        return {
          id: phaseId,
          kind: phaseId,
          enabled: phaseCard.querySelector('[data-phase-field="enabled"]').checked,
          name: phaseCard.querySelector('[data-phase-field="name"]').value.trim(),
          price: pricing.total,
          netPrice: pricing.netPrice,
          pricing,
          quota: phaseCard.querySelector('[data-phase-field="quota"]').value
            ? readNumber(phaseCard.querySelector('[data-phase-field="quota"]').value, null)
            : null,
          perOrderLimit: readNumber(phaseCard.querySelector('[data-phase-field="perOrderLimit"]').value, maxQuantity),
          startsAt: "",
          endsAt: "",
          sortOrder: (index + 1) * 10
        };
      });
      const selectedEvents = Array.from(card.querySelectorAll("[data-ticket-event]:checked")).map((input) => input.value);
      const general = phases.find((phase) => phase.kind === "general") || phases[0];
      return {
        id: card.dataset.ticketCard,
        name: card.querySelector('[data-ticket-field="name"]').value.trim(),
        description: card.querySelector('[data-ticket-field="description"]').value.trim(),
        entryType: normalizeEntryType(card.querySelector('[data-ticket-field="entryType"]')?.value),
        price: general?.price || 0,
        netPrice: general?.netPrice || 0,
        pricing: general?.pricing || HFC.priceBreakdownFromNet(general?.netPrice || 0),
        maxQuantity,
        eventIds: selectedEvents.length === eventIds.length ? [] : selectedEvents,
        active: true,
        phases
      };
    })
  };
  return ticketing;
}

function syncTicketingDraftFromForm() {
  const form = HFC.$("#ticketingForm");
  if (form && backofficeData?.ticketing) {
    backofficeData.ticketing = collectTicketingForm(form);
  }
}

function refreshPhasePreview(phaseCard) {
  const netInput = phaseCard.querySelector('[data-phase-field="netPrice"]');
  if (!netInput) return;
  const pricing = HFC.priceBreakdownFromNet(readNumber(netInput.value, 0));
  const previews = {
    netWithVat: HFC.formatCurrency(pricing.netWithVat),
    netWithServiceCharge: HFC.formatCurrency(pricing.netWithServiceCharge),
    total: HFC.formatCurrency(pricing.total)
  };
  for (const [key, value] of Object.entries(previews)) {
    const output = phaseCard.querySelector(`[data-phase-preview="${key}"]`);
    if (output) output.value = value;
  }
}

function refreshPhasePreviews(root = document) {
  HFC.$$("[data-phase-card]", root).forEach(refreshPhasePreview);
}

function renderGuests(data) {
  return `
    <form id="guestForm" class="ticket-panel admin-form-panel">
      <div class="form-grid">
        <label>Nombre <input name="name" required /></label>
        <label>Correo <input name="email" type="email" required /></label>
        <label>RUT opcional <input name="rut" placeholder="12.345.678-5" /></label>
        <label>Telefono <input name="phone" /></label>
        <label>Evento <select name="eventId">${optionList(data.ticketing.events)}</select></label>
        <label>Entrada <select name="ticketTypeId">${optionList(data.ticketing.ticketTypes)}</select></label>
        <label>Cantidad <input name="quantity" type="number" min="1" max="20" value="1" /></label>
        <label>Enviar correo <input name="sendEmail" type="checkbox" checked /></label>
        <label class="full">Nota <input name="note" placeholder="Organizador, prensa, sponsor..." /></label>
      </div>
      <button class="button primary" type="submit">Crear invitado gratis</button>
      <div class="status-box" id="guestStatus" hidden></div>
    </form>
  `;
}

function renderUsers(data) {
  return `
    <section class="admin-table-section">
      <div class="admin-toolbar">
        <h2>Enrolados</h2>
        <input id="userSearch" placeholder="Buscar nombre, correo o RUT" />
      </div>
      <div class="table-scroll">
        <table class="admin-table" id="usersTable">
          <thead><tr><th>Nombre</th><th>Correo</th><th>RUT</th><th>Estado</th><th>Correccion</th><th>Acciones</th></tr></thead>
          <tbody>
            ${data.users
              .map(
                (user) => `
                  <tr data-user-row data-search="${escapeHtml(`${user.name} ${user.email} ${user.rut}`.toLowerCase())}">
                    <td>${escapeHtml(user.name || "")}<br /><small>${user.source || "web"} - ${user.orders} ordenes - ${user.tickets} tickets</small></td>
                    <td>${escapeHtml(user.email || "")}<br /><small>${escapeHtml(user.emailSuggestion.reason || "")}</small></td>
                    <td>${escapeHtml(user.rut || "")}</td>
                    <td>${user.emailVerified ? "Confirmado" : "Pendiente"}</td>
                    <td><input data-user-email="${escapeHtml(user.id)}" value="${escapeHtml(user.emailSuggestion.suggestion || user.email || "")}" /></td>
                    <td>
                      <button class="button secondary" type="button" data-update-user-email="${escapeHtml(user.id)}">Corregir y reenviar</button>
                      <button class="button ghost-light" type="button" data-resend-user="${escapeHtml(user.id)}">Reenviar enrolamiento</button>
                    </td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderContacts(data) {
  return `
    <section class="admin-table-section">
      <h2>Contactos CSV</h2>
      <form id="contactImportForm" class="admin-form-panel">
        <div class="form-grid">
          <label>Origen <input name="source" value="csv" /></label>
          <label class="full">Pegar CSV <textarea name="csv" rows="7" placeholder="nombre,correo,telefono,rut"></textarea></label>
        </div>
        <button class="button primary" type="submit">Importar contactos</button>
        <div class="status-box" id="contactStatus" hidden></div>
      </form>
      <div class="table-scroll">
        <table class="admin-table">
          <thead><tr><th>Nombre</th><th>Correo original</th><th>Sugerencia</th><th>Correccion</th><th>Accion</th></tr></thead>
          <tbody>
            ${data.contacts
              .map(
                (contact) => `
                  <tr>
                    <td>${escapeHtml(contact.name || "")}<br /><small>${escapeHtml(contact.source || "")}</small></td>
                    <td>${escapeHtml(contact.email || "")}</td>
                    <td>${escapeHtml(contact.emailSuggestion?.suggestion || contact.correctedEmail || "")}<br /><small>${escapeHtml(contact.emailSuggestion?.reason || "")}</small></td>
                    <td><input data-contact-email="${escapeHtml(contact.id)}" value="${escapeHtml(contact.correctedEmail || contact.emailSuggestion?.suggestion || contact.email || "")}" /></td>
                    <td><button class="button secondary" type="button" data-update-contact-email="${escapeHtml(contact.id)}">Guardar</button></td>
                  </tr>
                `
              )
              .join("") || `<tr><td colspan="5">Aun no hay contactos importados.</td></tr>`}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderEmailTools(data) {
  return `
    <div class="admin-grid two">
      <form id="emailSendForm" class="admin-form-panel">
        <h2>Envio masivo o unitario</h2>
        <div class="form-grid">
          <label>Plantilla
            <select name="templateId">
              ${data.emailTemplates.map((template) => `<option value="${template.id}">${escapeHtml(template.name)}</option>`).join("")}
            </select>
          </label>
          <label>Destino
            <select name="target">
              <option value="selected">Correos pegados</option>
              <option value="users_unverified">Enrolados pendientes</option>
              <option value="users_all">Todos los enrolados</option>
              <option value="contacts_all">Todos los contactos CSV</option>
            </select>
          </label>
          <label class="full">Correos sueltos <textarea name="emails" rows="4" placeholder="uno@correo.cl, otro@correo.cl"></textarea></label>
          <label class="full">Asunto <input name="subject" /></label>
          <label class="full">Mensaje <textarea name="body" rows="5"></textarea></label>
          <label class="full">Link CTA <input name="ctaUrl" value="${location.origin}/ticketera" /></label>
        </div>
        <button class="button primary" type="submit">Enviar correos</button>
        <div class="status-box" id="emailStatus" hidden></div>
      </form>
      <section class="admin-table-section">
        <h2>Ultimos envios</h2>
        <div class="table-scroll">
          <table class="admin-table compact-table">
            <thead><tr><th>Tipo</th><th>Para</th><th>Estado</th><th>Fecha</th></tr></thead>
            <tbody>
              ${data.emailLogs
                .slice(0, 40)
                .map(
                  (log) => `
                    <tr>
                      <td>${escapeHtml(log.type || "")}</td>
                      <td>${escapeHtml(log.to || "")}</td>
                      <td>${escapeHtml(log.status || log.mode || "")}</td>
                      <td>${log.createdAt ? new Date(log.createdAt).toLocaleString("es-CL") : ""}</td>
                    </tr>
                  `
                )
                .join("") || `<tr><td colspan="4">Sin envios registrados.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;
}

function renderTemplates(data) {
  const first = data.emailTemplates[0];
  return `
    <form id="templateForm" class="admin-form-panel">
      <h2>Plantillas</h2>
      <div class="form-grid">
        <label>Plantilla
          <select name="templateId">
            ${data.emailTemplates.map((template) => `<option value="${template.id}">${escapeHtml(template.name)}</option>`).join("")}
          </select>
        </label>
        <label>Nombre <input name="name" value="${escapeHtml(first?.name || "")}" /></label>
        <label class="full">Asunto <input name="subject" value="${escapeHtml(first?.subject || "")}" /></label>
        <label class="full">Texto <textarea name="text" rows="6">${escapeHtml(first?.text || "")}</textarea></label>
        <label class="full">HTML <textarea name="html" rows="9">${escapeHtml(first?.html || "")}</textarea></label>
      </div>
      <button class="button primary" type="submit">Guardar plantilla</button>
      <div class="status-box" id="templateStatus" hidden></div>
    </form>
  `;
}

function renderOrders(data) {
  const dteLabel = (order) => {
    const label = order.invoice?.folio || order.invoice?.providerId || order.invoiceStatus || "";
    const error = order.invoiceError ? `<br /><small>${escapeHtml(order.invoiceError)}</small>` : "";
    return `${escapeHtml(label)}${error}`;
  };
  const canReissueDte = (order) => {
    const invoice = order.invoice || {};
    return (
      order.status === "paid" &&
      order.tickets.length > 0 &&
      (String(invoice.folio || "").startsWith("DEMO-") ||
        String(invoice.providerId || "").startsWith("OF-DEMO-") ||
        order.invoiceStatus === "failed")
    );
  };

  return `
    <section class="admin-table-section">
      <div class="admin-toolbar">
        <h2>Ventas</h2>
        <button class="button ghost-light" type="button" data-expire-stale-orders>Expirar abandonadas</button>
        <button class="button secondary" type="button" data-reissue-demo-dtes>Reemitir DTE demo</button>
      </div>
      <div class="table-scroll">
        <table class="admin-table">
          <thead>
            <tr><th>Orden</th><th>Cliente</th><th>Total</th><th>Estado</th><th>Tipo</th><th>Tickets</th><th>DTE</th><th>Acciones</th></tr>
          </thead>
          <tbody>
            ${data.orders
              .map(
                (order) => `
                  <tr>
                    <td><code>${escapeHtml(order.id)}</code><br /><small>${order.createdAt ? new Date(order.createdAt).toLocaleString("es-CL") : ""}</small></td>
                    <td>${escapeHtml(order.user?.name || "")}<br /><small>${escapeHtml(order.user?.email || "")}</small></td>
                    <td>${HFC.formatCurrency(order.total)}</td>
                    <td>${escapeHtml(order.status)}</td>
                    <td>${escapeHtml(order.salePhaseName || order.source || "")}</td>
                    <td>${order.tickets.length}</td>
                    <td>${dteLabel(order)}</td>
                    <td>
                      ${
                        order.status === "paid" && order.profileRequired
                          ? `<button class="button secondary" type="button" data-complete-profile="${escapeHtml(order.id)}">Finalizar perfil</button>
                             <button class="button ghost-light" type="button" data-resend-enrollment="${escapeHtml(order.id)}">Reenviar enrolamiento</button>`
                          : order.status === "paid"
                            ? `<button class="button ghost-light" type="button" data-reopen-enrollment="${escapeHtml(order.id)}">Reabrir enrolamiento</button>`
                            : ""
                      }
                      ${
                        order.tickets.length
                          ? `<button class="button secondary" type="button" data-resend="${escapeHtml(order.id)}">Reenviar</button>`
                          : ""
                      }
                      ${
                        canReissueDte(order)
                          ? `<button class="button ghost-light" type="button" data-reissue-dte="${escapeHtml(order.id)}">Reemitir DTE</button>`
                          : ""
                      }
                    </td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderTickets(data) {
  return `
    <section class="admin-table-section">
      <h2>Entradas emitidas</h2>
      <div class="table-scroll">
        <table class="admin-table">
          <thead><tr><th>Codigo</th><th>Evento</th><th>Tipo</th><th>Asistente</th><th>RUT</th><th>Piloto</th><th>Estado</th></tr></thead>
          <tbody>
            ${data.tickets
              .map(
                (ticket) => `
                  <tr>
                    <td><code>${escapeHtml(ticket.code)}</code></td>
                    <td>${escapeHtml(ticket.eventName || "")}</td>
                    <td>${escapeHtml(ticket.ticketTypeName || "")}<br /><small>${escapeHtml(ticket.entryTypeLabel || ticket.salePhaseName || "")}</small></td>
                    <td>${escapeHtml(ticket.holderName || "")}</td>
                    <td>${escapeHtml(ticket.holderRut || "")}</td>
                    <td>${ticket.entryType === "pilot" ? `${escapeHtml(ticket.holderLicensePlate || "")}<br /><small>${escapeHtml([ticket.holderVehicle, ticket.holderClub].filter(Boolean).join(" - "))}</small>` : ""}</td>
                    <td>${escapeHtml(ticket.status || "")}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderSpecialPasses(data) {
  const config = data.specialPassConfig || { levels: [], pickup: {}, commonBenefits: [] };
  const passes = data.specialPasses || [];
  const runtime = data.specialPassRuntime || {};
  const publicSaleKnown = typeof runtime.purchasable === "boolean";
  const publicSaleLabel = publicSaleKnown ? (runtime.purchasable ? "HABILITADA" : "BLOQUEADA") : "SIN VERIFICAR";
  const publicSaleTone = runtime.purchasable ? "success" : "warning";
  return `
    <div class="kpi-grid">
      <div class="kpi"><span>Pases emitidos</span><strong>${data.summary.specialPasses || 0}</strong></div>
      <div class="kpi"><span>Pistones</span><strong>${data.summary.pistonsIssued || 0}</strong></div>
      <div class="kpi"><span>Retirados</span><strong>${data.summary.pickedUpSpecialPasses || 0}</strong></div>
      <div class="kpi"><span>Con acceso</span><strong>${data.summary.checkedInSpecialPasses || 0}</strong></div>
    </div>
    <form id="specialPassConfigForm" class="ticket-panel admin-form-panel">
      <div class="admin-toolbar"><div><p class="section-kicker">Upgrade de experiencia</p><h2>Pases HFC 2026</h2></div><label>Configuración habilitada <input name="active" type="checkbox" ${config.active ? "checked" : ""} /></label></div>
      <div class="status-box ${publicSaleTone}">
        <strong>Venta pública: ${publicSaleLabel}</strong>
        <p>Esta casilla de configuración no activa la venta por sí sola. La disponibilidad pública exige, además, el kill-switch de producción, bases publicadas con la versión desplegada, almacenamiento operativo y venta online habilitada.</p>
        <p><strong>Estado observado:</strong> venta online ${runtime.onlineSalesEnabled === true ? "habilitada" : runtime.onlineSalesEnabled === false ? "bloqueada" : "sin verificar"}; almacenamiento de checkout ${runtime.checkoutStorageReady === true ? "operativo" : runtime.checkoutStorageReady === false ? "no operativo" : "sin verificar"}; activación conjunta ${runtime.activationReady === true ? "lista" : runtime.activationReady === false ? "bloqueada" : "sin verificar"}.</p>
        ${runtime.error ? `<p>No fue posible comprobar el estado público: ${escapeHtml(runtime.error)}</p>` : ""}
      </div>
      <div class="form-grid">
        <label>Bases marcadas como publicadas <input name="rulesPublished" type="checkbox" ${config.rulesPublished ? "checked" : ""} /></label>
        <label>Versión de bases <input name="rulesVersion" type="text" value="${escapeHtml(config.rulesVersion || "")}" placeholder="upgrade-hfc-2026-v1" autocomplete="off" /></label>
        <p class="form-note full">Marcar las bases como publicadas declara que el documento vigente está completo, aprobado y accesible. La versión debe coincidir exactamente con la versión exigida por el servidor; una discrepancia mantiene la venta bloqueada.</p>
        <label class="full">Aviso de compra <textarea name="purchaseNotice" rows="3">${escapeHtml(config.purchaseNotice || "")}</textarea></label>
        <label>Retiro día del evento <textarea name="pickupEventDay" rows="3">${escapeHtml(config.pickup?.eventDay || "")}</textarea></label>
        <label>Retiro previo <textarea name="pickupPreEvent" rows="3">${escapeHtml(config.pickup?.preEvent || "")}</textarea></label>
        <label class="full">Beneficios, uno por línea <textarea name="commonBenefits" rows="5">${escapeHtml((config.commonBenefits || []).join("\n"))}</textarea></label>
        <label class="terms-check full"><input name="activationConfirmed" type="checkbox" /><span>Confirmo que PyR Eventos revisó y aprobó las bases indicadas. Entiendo que, si los demás controles de producción están listos, guardar con “Configuración habilitada” y “Bases publicadas” puede abrir ventas reales.</span></label>
      </div>
      <div class="admin-pass-levels">
        ${(config.levels || []).map((level) => `
          <article data-admin-pass-level="${escapeHtml(level.id)}">
            <strong>${escapeHtml(level.name)}</strong>
            <label>Nombre <input data-pass-field="name" value="${escapeHtml(level.name)}" /></label>
            <label>Pistones <input data-pass-field="pistons" type="number" min="1" value="${level.pistons}" /></label>
            <label>Precio final <input data-pass-field="price" type="number" min="0" step="1" value="${level.price}" /></label>
          </article>`).join("")}
      </div>
      <div class="status-actions"><button class="button primary" type="submit">Guardar Pases</button><button class="button secondary" type="button" data-export-special-passes>Descargar Pistones CSV</button><a class="button ghost-light" href="/validar-pase" target="_blank" rel="noreferrer">Abrir control de pases</a></div>
      <div class="status-box" id="specialPassConfigStatus" hidden></div>
    </form>
    <section class="admin-table-section">
      <h2>Pases emitidos</h2>
      <div class="table-scroll"><table class="admin-table"><thead><tr><th>Código</th><th>Nivel</th><th>Titular</th><th>Retiro</th><th>Acceso</th><th>Operar</th></tr></thead><tbody>
        ${passes.map((pass) => `<tr><td><code>${escapeHtml(pass.code)}</code></td><td><strong>${pass.pistonCount} ${pass.pistonCount === 1 ? "Pistón" : "Pistones"}</strong><br><small>${escapeHtml(pass.levelName || "")}</small></td><td>${escapeHtml(pass.holderName || "Pendiente")}<br><small>${escapeHtml(pass.holderRut || "")}</small></td><td>${escapeHtml(pass.pickupStatus || "pending")}</td><td>${escapeHtml(pass.accessStatus || "not_checked_in")}</td><td><a class="button secondary" href="/validar-pase?code=${encodeURIComponent(pass.code)}" target="_blank" rel="noreferrer">Validar</a></td></tr>`).join("") || '<tr><td colspan="6">Aún no hay Pases emitidos.</td></tr>'}
      </tbody></table></div>
    </section>`;
}

function tabButton(id, label) {
  return `<button class="admin-tab${activeTab === id ? " active" : ""}" type="button" data-admin-tab="${id}">${label}</button>`;
}

async function loadSaturdayRefunds() {
  const panel = HFC.$("#saturdayRefunds");
  if (!panel) return;
  const path = "/api/backoffice/compensacion/sabado";
  const labels = { offered: "Invitada", requested: "Solicitada", review: "En revisión",
    refunded: "Reembolsada", unavailable: "Requiere revisión" };
  try {
    const data = await adminApi(path);
    if (!panel.isConnected) return;
    const rows = data.orders.filter((row) => row.request?.folio);
    panel.innerHTML = rows.length ? rows.map(({ orderId, request, mailStatus }) => {
      const id = escapeHtml(orderId);
      const pending = ["requested", "review"].includes(request.status);
      return `<form class="ticket-panel form-grid" data-refund-order="${id}">
        <p class="full"><strong>${escapeHtml(request.folio)}</strong> · ${id}<br>
          ${request.quantity} entradas · ${HFC.formatCurrency(request.amount)} · ${labels[request.status]}</p>
        ${mailStatus ? `<p class="full">Correo: ${escapeHtml({ accepted: "aceptado", attempting: "pendiente de conciliar", no_address: "sin correo", unconfirmed: "no confirmado" }[mailStatus])}</p>` : ""}
        ${pending ? `<button class="button secondary" type="button" data-refund-review>Marcar en revisión</button>
          <label>Referencia de reembolso <input name="refundId" required inputmode="numeric" pattern="[0-9]+"></label>
          <button class="button primary" type="submit">Verificar y notificar</button>` : ""}
        <div class="status-box full" data-refund-status hidden></div>
      </form>`;
    }).join("") : "<p>No hay solicitudes registradas.</p>";
    for (const form of panel.querySelectorAll("[data-refund-order]")) {
      const act = async (action, body) => {
        const buttons = [...form.querySelectorAll("button")];
        buttons.forEach((button) => { button.disabled = true; });
        try {
          await adminApi(`${path}/${encodeURIComponent(form.dataset.refundOrder)}/${action}`, {
            method: "POST", body: JSON.stringify(body)
          });
          await loadSaturdayRefunds();
        } catch (error) {
          HFC.setStatus(form.querySelector("[data-refund-status]"), escapeHtml(error.message), true);
          buttons.forEach((button) => { button.disabled = false; });
        }
      };
      form.querySelector("[data-refund-review]")?.addEventListener("click", () => act("revision", {}));
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        act("verificar", { refundId: form.elements.refundId.value });
      });
    }
  } catch (error) {
    panel.textContent = error.message;
  }
}

function renderBackoffice(data) {
  backofficeData = data;
  const content = HFC.$("#adminContent");
  content.hidden = false;
  const storageLabel = data.storage?.supabase ? "Supabase" : "JSON local";
  content.innerHTML = `
    <div class="admin-provider">Datos: ${escapeHtml(storageLabel)} - Correo: ${escapeHtml(data.integrations.email.provider)} - remitente ${escapeHtml(data.integrations.email.sender || "no configurado")}</div>
    <div class="admin-tabs" role="tablist">
      ${tabButton("bi", "BI")}
      ${tabButton("ticketing", "Entradas")}
      ${tabButton("passes", "Pases")}
      ${tabButton("guests", "Invitados")}
      ${tabButton("users", "Enrolados")}
      ${tabButton("contacts", "Contactos CSV")}
      ${tabButton("email", "Correos")}
      ${tabButton("templates", "Plantillas")}
      ${tabButton("orders", "Ventas")}
      ${tabButton("refunds", "Reembolsos")}
      ${tabButton("tickets", "QR")}
    </div>
    <div class="admin-tab-panel">
      ${
        {
          bi: renderBi(data),
          ticketing: renderTicketing(data),
          passes: renderSpecialPasses(data),
          guests: renderGuests(data),
          users: renderUsers(data),
          contacts: renderContacts(data),
          email: renderEmailTools(data),
          templates: renderTemplates(data),
          orders: renderOrders(data),
          refunds: '<h2>Reembolsos · Sábado Drag Day</h2><div id="saturdayRefunds" aria-live="polite">Cargando solicitudes…</div>',
          tickets: renderTickets(data)
        }[activeTab] || renderBi(data)
      }
    </div>
  `;

  attachBackofficeEvents();
  if (activeTab === "refunds") loadSaturdayRefunds();
}

async function loadBackoffice() {
  HFC.setStatus(HFC.$("#adminStatus"), "Cargando backoffice...");
  const [data, publicCatalog] = await Promise.all([
    adminApi("/api/backoffice/summary"),
    HFC.api("/api/special-passes/catalog").catch((error) => ({ error }))
  ]);
  data.specialPassRuntime = publicCatalog?.specialPass
    ? {
        purchasable: publicCatalog.specialPass.active === true,
        onlineSalesEnabled: publicCatalog.sales?.enabled === true,
        checkoutStorageReady: publicCatalog.integrations?.checkoutStorageReady === true,
        activationReady: publicCatalog.integrations?.activationReady === true,
        error: ""
      }
    : {
        error: publicCatalog?.error?.message || "Estado no disponible"
      };
  HFC.setStatus(HFC.$("#adminStatus"), "Backoffice cargado.");
  renderBackoffice(data);
}

function attachBackofficeEvents() {
  refreshPhasePreviews();
  HFC.$$('[data-phase-field="netPrice"]').forEach((input) => {
    input.addEventListener("input", () => refreshPhasePreview(input.closest("[data-phase-card]")));
  });

  HFC.$$("[data-admin-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      activeTab = button.dataset.adminTab;
      renderBackoffice(backofficeData);
    });
  });

  HFC.$("[data-add-event]")?.addEventListener("click", () => {
    syncTicketingDraftFromForm();
    backofficeData.ticketing.events.push(newEventDraft());
    renderBackoffice(backofficeData);
  });

  HFC.$$("[data-remove-event]").forEach((button) => {
    button.addEventListener("click", () => {
      syncTicketingDraftFromForm();
      const eventId = button.dataset.removeEvent;
      backofficeData.ticketing.events = backofficeData.ticketing.events.filter((event) => event.id !== eventId);
      backofficeData.ticketing.ticketTypes = backofficeData.ticketing.ticketTypes.map((ticket) => ({
        ...ticket,
        eventIds: Array.isArray(ticket.eventIds) ? ticket.eventIds.filter((id) => id !== eventId) : []
      }));
      renderBackoffice(backofficeData);
    });
  });

  HFC.$("[data-add-ticket]")?.addEventListener("click", () => {
    syncTicketingDraftFromForm();
    backofficeData.ticketing.ticketTypes.push(newTicketDraft());
    renderBackoffice(backofficeData);
  });

  HFC.$$("[data-remove-ticket]").forEach((button) => {
    button.addEventListener("click", () => {
      syncTicketingDraftFromForm();
      const ticketId = button.dataset.removeTicket;
      backofficeData.ticketing.ticketTypes = backofficeData.ticketing.ticketTypes.filter((ticket) => ticket.id !== ticketId);
      renderBackoffice(backofficeData);
    });
  });

  HFC.$("#ticketingForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const status = HFC.$("#ticketingStatus");
    HFC.setStatus(status, "Guardando configuracion...");
    try {
      await adminApi("/api/backoffice/ticketing", {
        method: "PUT",
        body: JSON.stringify({ ticketing: collectTicketingForm(event.currentTarget) })
      });
      await loadBackoffice();
      HFC.setStatus(HFC.$("#ticketingStatus"), "Entradas, valores y fechas guardadas.");
      HFC.toast("Entradas guardadas.");
    } catch (error) {
      HFC.setStatus(status, error.message, true);
    }
  });

  HFC.$("#specialPassConfigForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = HFC.$("#specialPassConfigStatus");
    const rulesVersion = form.rulesVersion.value.trim();
    const currentConfig = backofficeData.specialPassConfig || {};
    const couldOpenRealSales =
      (form.active.checked && currentConfig.active !== true) ||
      (form.rulesPublished.checked && currentConfig.rulesPublished !== true) ||
      (form.active.checked && form.rulesPublished.checked && rulesVersion !== String(currentConfig.rulesVersion || ""));
    if (form.rulesPublished.checked && !rulesVersion) {
      HFC.setStatus(status, "Indica la versión exacta de las bases antes de marcarlas como publicadas.", true);
      return;
    }
    if (couldOpenRealSales && !form.activationConfirmed.checked) {
      HFC.setStatus(status, "Debes confirmar expresamente la revisión de las bases y el riesgo de abrir ventas reales.", true);
      return;
    }
    HFC.setStatus(status, "Guardando configuración de Pases...");
    const currentById = new Map((backofficeData.specialPassConfig?.levels || []).map((level) => [level.id, level]));
    const levels = HFC.$$('[data-admin-pass-level]', form).map((card) => {
      const current = currentById.get(card.dataset.adminPassLevel) || {};
      return {
        ...current,
        id: card.dataset.adminPassLevel,
        name: card.querySelector('[data-pass-field="name"]').value.trim(),
        pistons: readNumber(card.querySelector('[data-pass-field="pistons"]').value, 1),
        price: readNumber(card.querySelector('[data-pass-field="price"]').value, 0),
        active: true
      };
    });
    try {
      await adminApi("/api/backoffice/special-passes/config", {
        method: "PUT",
        body: JSON.stringify({
          activationConfirmed: form.activationConfirmed.checked,
          specialPass: {
            ...backofficeData.specialPassConfig,
            active: form.active.checked,
            rulesPublished: form.rulesPublished.checked,
            rulesVersion,
            purchaseNotice: form.purchaseNotice.value.trim(),
            pickup: {
              eventDay: form.pickupEventDay.value.trim(),
              preEvent: form.pickupPreEvent.value.trim()
            },
            commonBenefits: form.commonBenefits.value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
            levels
          }
        })
      });
      await loadBackoffice();
      HFC.toast("Configuración de Pases guardada.");
    } catch (error) {
      HFC.setStatus(status, error.message, true);
    }
  });

  HFC.$("[data-export-special-passes]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const response = await fetch("/api/backoffice/special-passes/export.csv", {
        headers: { "x-admin-token": adminToken }
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.message || "No se pudo exportar el registro de Pistones");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "pases-especiales-pistones-hfc-2026.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      HFC.toast(error.message);
    } finally {
      button.disabled = false;
    }
  });

  HFC.$("#guestForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = HFC.$("#guestStatus");
    HFC.setStatus(status, "Creando invitado...");
    try {
      const payload = Object.fromEntries(new FormData(form).entries());
      payload.sendEmail = form.sendEmail.checked;
      await adminApi("/api/backoffice/guests", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      form.reset();
      HFC.setStatus(status, "Invitado creado con entrada QR.");
      await loadBackoffice();
    } catch (error) {
      HFC.setStatus(status, error.message, true);
    }
  });

  HFC.$("#contactImportForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const status = HFC.$("#contactStatus");
    HFC.setStatus(status, "Importando contactos...");
    try {
      const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
      const result = await adminApi("/api/backoffice/contacts/import", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      HFC.setStatus(status, `Contactos importados: ${result.imported}`);
      await loadBackoffice();
    } catch (error) {
      HFC.setStatus(status, error.message, true);
    }
  });

  HFC.$$("[data-update-contact-email]").forEach((button) => {
    button.addEventListener("click", async () => {
      const input = HFC.$(`[data-contact-email="${CSS.escape(button.dataset.updateContactEmail)}"]`);
      try {
        await adminApi(`/api/backoffice/contacts/${button.dataset.updateContactEmail}/email`, {
          method: "PATCH",
          body: JSON.stringify({ email: input.value })
        });
        HFC.toast("Correo de contacto actualizado.");
        await loadBackoffice();
      } catch (error) {
        HFC.toast(error.message);
      }
    });
  });

  HFC.$$("[data-update-user-email]").forEach((button) => {
    button.addEventListener("click", async () => {
      const input = HFC.$(`[data-user-email="${CSS.escape(button.dataset.updateUserEmail)}"]`);
      try {
        await adminApi(`/api/backoffice/users/${button.dataset.updateUserEmail}/email`, {
          method: "PATCH",
          body: JSON.stringify({ email: input.value, resend: true })
        });
        HFC.toast("Correo corregido y verificacion reenviada.");
        await loadBackoffice();
      } catch (error) {
        HFC.toast(error.message);
      }
    });
  });

  HFC.$$("[data-resend-user]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await adminApi(`/api/backoffice/users/${button.dataset.resendUser}/resend-verification`, {
          method: "POST",
          body: JSON.stringify({})
        });
        HFC.toast("Invitacion de enrolamiento reenviada.");
      } catch (error) {
        HFC.toast(error.message);
      }
    });
  });

  HFC.$("#userSearch")?.addEventListener("input", (event) => {
    const query = event.currentTarget.value.trim().toLowerCase();
    HFC.$$("[data-user-row]").forEach((row) => {
      row.hidden = query && !row.dataset.search.includes(query);
    });
  });

  HFC.$("#emailSendForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = HFC.$("#emailStatus");
    HFC.setStatus(status, "Enviando correos...");
    try {
      const payload = Object.fromEntries(new FormData(form).entries());
      const result = await adminApi("/api/backoffice/email/send", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      HFC.setStatus(status, `Enviados: ${result.sent}. Fallidos: ${result.failed}.`);
      await loadBackoffice();
    } catch (error) {
      HFC.setStatus(status, error.message, true);
    }
  });

  HFC.$("#templateForm")?.templateId?.addEventListener("change", (event) => {
    const template = backofficeData.emailTemplates.find((item) => item.id === event.currentTarget.value);
    const form = HFC.$("#templateForm");
    form.name.value = template?.name || "";
    form.subject.value = template?.subject || "";
    form.text.value = template?.text || "";
    form.html.value = template?.html || "";
  });

  HFC.$("#templateForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = HFC.$("#templateStatus");
    HFC.setStatus(status, "Guardando plantilla...");
    try {
      const payload = Object.fromEntries(new FormData(form).entries());
      await adminApi(`/api/backoffice/email-templates/${payload.templateId}`, {
        method: "PUT",
        body: JSON.stringify(payload)
      });
      HFC.setStatus(status, "Plantilla guardada.");
      await loadBackoffice();
    } catch (error) {
      HFC.setStatus(status, error.message, true);
    }
  });

  HFC.$$("[data-resend]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await adminApi(`/api/backoffice/orders/${button.dataset.resend}/resend`, {
          method: "POST",
          body: JSON.stringify({})
        });
        HFC.toast("Comprobante reenviado.");
      } catch (error) {
        HFC.toast(error.message);
      } finally {
        button.disabled = false;
      }
    });
  });

  HFC.$$("[data-resend-enrollment]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await adminApi(`/api/backoffice/orders/${button.dataset.resendEnrollment}/resend-enrollment`, {
          method: "POST",
          body: JSON.stringify({})
        });
        HFC.toast("Link de enrolamiento reenviado.");
        await loadBackoffice();
      } catch (error) {
        HFC.toast(error.message);
      } finally {
        button.disabled = false;
      }
    });
  });

  HFC.$$("[data-reopen-enrollment]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await adminApi(`/api/backoffice/orders/${button.dataset.reopenEnrollment}/resend-enrollment`, {
          method: "POST",
          body: JSON.stringify({ reopen: true })
        });
        HFC.toast("Nuevo enlace de enrolamiento enviado. Las entradas existentes se conservaran.");
        await loadBackoffice();
      } catch (error) {
        HFC.toast(error.message);
      } finally {
        button.disabled = false;
      }
    });
  });

  HFC.$$("[data-complete-profile]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const result = await adminApi(`/api/backoffice/orders/${button.dataset.completeProfile}/complete-profile`, {
          method: "POST",
          body: JSON.stringify({})
        });
        HFC.toast(`Perfil cerrado. Tickets emitidos: ${result.tickets?.length || 0}.`);
        await loadBackoffice();
      } catch (error) {
        HFC.toast(error.message);
      } finally {
        button.disabled = false;
      }
    });
  });

  HFC.$("[data-expire-stale-orders]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await adminApi("/api/backoffice/orders/expire-stale", {
        method: "POST",
        body: JSON.stringify({})
      });
      HFC.toast(`Ordenes expiradas: ${result.expiredOrders || 0}.`);
      await loadBackoffice();
    } catch (error) {
      HFC.toast(error.message);
    } finally {
      button.disabled = false;
    }
  });

  HFC.$("[data-reissue-demo-dtes]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await adminApi("/api/backoffice/orders/reissue-demo-dtes", {
        method: "POST",
        body: JSON.stringify({ resendEmail: true })
      });
      HFC.toast(`DTE emitidos: ${result.issued}. Fallidos: ${result.failed}.`);
      await loadBackoffice();
    } catch (error) {
      HFC.toast(error.message);
    } finally {
      button.disabled = false;
    }
  });

  HFC.$$("[data-reissue-dte]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await adminApi(`/api/backoffice/orders/${button.dataset.reissueDte}/reissue-dte`, {
          method: "POST",
          body: JSON.stringify({ resendEmail: true, force: true })
        });
        HFC.toast("DTE reemitido y comprobante reenviado.");
        await loadBackoffice();
      } catch (error) {
        HFC.toast(error.message);
      } finally {
        button.disabled = false;
      }
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  HFC.$("#adminForm").token.value = adminToken;
  HFC.$("#adminForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    adminToken = event.currentTarget.token.value;
    localStorage.setItem("hfc_admin_token", adminToken);
    try {
      await loadBackoffice();
    } catch (error) {
      HFC.setStatus(HFC.$("#adminStatus"), error.message, true);
    }
  });

  if (adminToken || location.hostname === "localhost") {
    loadBackoffice().catch(() => {});
  }
});
