(() => {
  const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
  const statuses = {
    pending: "Pago pendiente", expired: "Reserva vencida", review: "En revisión", paid: "Pagado",
    packing: "En preparación", shipped: "Despachado", delivered: "Entregado", refunded: "Reembolsado"
  };
  const get = (id) => document.getElementById(id);
  function element(tag, content, attrs = {}) {
    const node = document.createElement(tag);
    if (content !== undefined && content !== null) node.textContent = content;
    for (const [attribute, value] of Object.entries(attrs)) node.setAttribute(attribute, value);
    return node;
  }
  async function request(path, { method = "GET", body, token } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers["X-Admin-Token"] = token;
    const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.message || "No se pudo completar la operación."), { status: response.status });
    return data;
  }
  function photoUrl(product) {
    return `/api/merch/photos/${encodeURIComponent(product.sku)}?v=${encodeURIComponent(product.updated_at)}`;
  }
  document.querySelectorAll("[data-close]").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog").close());
  });
  const theme = element("dialog", null, { "aria-label": "Vista previa del tema" });
  theme.innerHTML = `<div class="dialog-head"><h2>Vista previa</h2><button class="outline" type="button">Cerrar</button></div>
    <form id="themeForm">
      <label>Color principal<input type="color" name="accent" value="#e60012"></label>
      <label>Fondo<input type="color" name="background" value="#131313"></label>
      <label>Tipografía<select name="family"><option value="original">Archivo Narrow / Inter</option><option value="racing">Barlow Condensed / Chivo</option><option value="system">Sistema</option></select></label>
      <button class="outline" type="reset">Restaurar valores predeterminados</button>
    </form>`;
  document.body.append(theme);
  theme.querySelector(".dialog-head button").onclick = () => theme.close();
  document.querySelectorAll("[data-theme-open]").forEach((button) => {
    button.onclick = () => theme.showModal();
  });
  const themeForm = get("themeForm");
  const families = {
    original: ['"Archivo Narrow", sans-serif', '"Inter", system-ui, sans-serif'],
    racing: ['"Barlow Condensed", sans-serif', '"Chivo", system-ui, sans-serif'],
    system: ["system-ui, sans-serif", "system-ui, sans-serif"]
  };
  const properties = document.documentElement.style;
  const variables = ["--accent", "--accent-on", "--bg", "--surface", "--raised", "--heading", "--body"];
  function foreground(hex) {
    const rgb = hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255);
    const linear = rgb.map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    const luminance = linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
    return luminance > .179 ? "var(--bg)" : "var(--text)";
  }
  themeForm.oninput = () => {
    const { accent, background, family } = themeForm.elements;
    const [heading, body] = families[family.value];
    const values = [accent.value, foreground(accent.value), background.value,
      `color-mix(in srgb, ${background.value} 85%, #333)`, `color-mix(in srgb, ${background.value} 72%, #333)`, heading, body];
    variables.forEach((variable, index) => properties.setProperty(variable, values[index]));
  };
  themeForm.onreset = () => variables.forEach((variable) => properties.removeProperty(variable));
  window.merch = { get, element, request, photoUrl, money: (value) => money.format(value), statuses };
})();
