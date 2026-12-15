"use strict";

const $ = (id) => document.getElementById(id);
const nodes = {
  grid: $("photo-grid"), details: $("photo-album-details"), catalogStatus: $("photo-catalog-status"),
  cart: $("photo-cart"), form: $("photo-checkout"), email: $("photo-email"), pay: $("photo-pay"),
  count: $("photo-count"), total: $("photo-total"), status: $("photo-checkout-status"), receipt: $("photo-receipt")
};
const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
const selected = new Set();
const params = new URLSearchParams(location.search);
const returnedOrder = params.get("order");
let price = 0;
let buyingEnabled = false;
let submitting = false;

async function api(url, options) {
  const response = await fetch(url, { ...options, cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || "No pudimos conectar. Intenta nuevamente.");
  return payload;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function updateCart() {
  nodes.cart.hidden = !buyingEnabled || selected.size === 0;
  nodes.count.textContent = selected.size === 1 ? "1 foto" : `${selected.size} fotos`;
  nodes.total.textContent = money.format(price * selected.size);
  nodes.pay.disabled = submitting || selected.size === 0;
}

const viewer = $("photo-viewer");
const full = $("photo-full");
const add = $("photo-add");
const filters = document.querySelector(".photo-filters");
const community = new Set([2, 7, 8, 9, 10, 11, 12, 13, 14, 49]);
const boxes = new Set([1, 15, 16, 22, 28, 29, 30, 31, 32, 39, 40, 41, 42, 43, 62, 63, 70, 71, 72, 73]);
let current;
let visible = [];

function showPhoto(tile) {
  if (!tile) return;
  current = tile;
  const image = tile.querySelector("img");
  full.src = image.src;
  full.alt = image.alt;
  $("photo-position").textContent = "Huachalalume · " + tile.dataset.number + " / " + nodes.grid.childElementCount;
  $("photo-category").textContent = tile.dataset.category;
  $("photo-category").hidden = buyingEnabled;
  add.hidden = !buyingEnabled;
  if (buyingEnabled) {
    const checked = tile.querySelector("input").checked;
    add.textContent = checked ? "Quitar del carrito" :
      selected.size >= 20 ? "Máximo 20 fotos" : "Agregar · " + money.format(price);
    add.disabled = submitting || (!checked && selected.size >= 20);
  }
  if (!viewer.open) viewer.showModal();
}

function step(direction) {
  showPhoto(visible[(visible.indexOf(current) + direction + visible.length) % visible.length]);
}
$("photo-prev").onclick = () => step(-1);
$("photo-next").onclick = () => step(1);
$("photo-close").onclick = () => viewer.close();
add.onclick = () => {
  current.querySelector("input").click();
  showPhoto(current);
};
viewer.addEventListener("keydown", event => {
  if (event.key === "ArrowRight") step(1);
  if (event.key === "ArrowLeft") step(-1);
});
let touch;
full.addEventListener("touchstart", event => {
  touch = event.touches.length === 1 ? event.touches[0] : null;
}, { passive: true });
full.addEventListener("touchend", event => {
  if (!touch) return;
  const dx = event.changedTouches[0].clientX - touch.clientX;
  const dy = event.changedTouches[0].clientY - touch.clientY;
  if (Math.abs(dx) > Math.max(48, Math.abs(dy))) step(dx < 0 ? 1 : -1);
  touch = null;
});
viewer.addEventListener("close", () => {
  if (/^#foto-\d+$/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  full.removeAttribute("src");
  current.querySelector("button").focus({ preventScroll: true });
  current.scrollIntoView({ block: "nearest", behavior: "instant" });
});

function renderCatalog(catalog) {
  price = catalog.price;
  const updateDetails = count => {
    nodes.details.textContent = count + " fotos · " +
      (catalog.enabled ? money.format(price) + " por original sin marca de agua" : "Honda Fest Chile");
  };
  updateDetails(catalog.photos.length);
  nodes.catalogStatus.textContent = catalog.photos.length ? "" : "El álbum todavía no está disponible.";
  buyingEnabled = catalog.enabled;
  updateCart();
  catalog.photos.forEach((photo, index) => {
    const card = element("article");
    card.className = "photo-tile";
    const n = index + 1;
    card.dataset.number = String(n).padStart(2, "0");
    card.dataset.category = community.has(n) ? "Comunidad" : boxes.has(n) ? "Boxes" : "Pista";
    const open = element("button");
    open.type = "button";
    open.setAttribute("aria-label", "Ampliar foto " + n + " · " + card.dataset.category);
    open.onclick = () => showPhoto(card);
    const image = element("img");
    image.alt = `Foto ${index + 1} de Huachalalume 2026`;
    image.width = photo.width;
    image.height = photo.height;
    image.loading = index < 4 ? "eager" : "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.src = photo.preview;
    const label = element(catalog.enabled ? "label" : "div", `Foto ${index + 1}`);
    label.className = "photo-choice";
    if (catalog.enabled) {
      const check = element("input");
      check.type = "checkbox";
      check.setAttribute("aria-label", `Seleccionar foto ${index + 1}`);
      check.addEventListener("change", () => {
        if (check.checked && selected.size >= 20) {
          check.checked = false;
          nodes.status.textContent = "Puedes elegir hasta 20 fotos por compra.";
          return;
        }
        if (check.checked) selected.add(photo.id);
        else selected.delete(photo.id);
        nodes.status.textContent = "Descarga en este navegador tras confirmarse el pago.";
        updateCart();
      });
      label.append(check);
    }
    open.append(image);
    card.append(open, label);
    nodes.grid.append(card);
  });
  visible = [...nodes.grid.children];
  filters.hidden = !visible.length;
  const buttons = [...filters.querySelectorAll("button")];
  buttons.forEach(button => {
    button.onclick = () => {
      buttons.forEach(other => other.setAttribute("aria-pressed", String(button === other)));
      visible = [...nodes.grid.children].filter(tile => {
        tile.hidden = button !== buttons[0] && tile.dataset.category !== button.textContent;
        return !tile.hidden;
      });
      updateDetails(visible.length);
    };
  });
  const start = /^#foto-(\d+)$/.exec(location.hash);
  if (start && !returnedOrder) showPhoto(visible[Number(start[1]) - 1]);
}

nodes.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting || !selected.size) return;
  submitting = true;
  nodes.status.textContent = "Preparando el pago…";
  updateCart();
  try {
    const storage = window.localStorage;
    storage.setItem("hfc:photos:check", "1");
    storage.removeItem("hfc:photos:check");
    const result = await api("/api/photos/orders", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoIds: [...selected], email: nodes.email.value })
    });
    storage.setItem(`hfc:photos:${result.order.id}`, result.token);
    storage.setItem("hfc:photos:latest", result.order.id);
    location.assign(result.checkoutUrl);
  } catch (error) {
    nodes.status.textContent = error instanceof DOMException
      ? "Habilita el almacenamiento del navegador antes de continuar."
      : error.message === "Failed to fetch" ? "No pudimos conectar. Intenta nuevamente." : error.message;
    submitting = false;
    updateCart();
  }
});

async function download(url, headers, filename) {
  const response = await fetch(url, { headers, cache: "no-store" });
  if (!response.ok) throw new Error("La foto no está disponible para descargar. Intenta nuevamente.");
  const objectUrl = URL.createObjectURL(await response.blob());
  const link = element("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
}

async function displayOrder(orderId, sync = false) {
  const panel = nodes.receipt;
  panel.hidden = false;
  panel.replaceChildren(element("h2", "Tu compra de fotos"));
  const status = element("p", "Comprobando el pago…");
  panel.append(status);
  try {
    const token = localStorage.getItem(`hfc:photos:${orderId}`);
    if (!token) throw new Error("Abre la galería en el navegador donde iniciaste la compra.");
    const headers = { "x-photo-access": token };
    const url = `/api/photos/orders/${orderId}`;
    const paymentId = params.get("payment_id") || params.get("collection_id") || "";
    if (sync && /^\d{1,24}$/.test(paymentId)) {
      await api(`${url}/sync`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ paymentId })
      }).catch(() => {});
    }
    const { order } = await api(url, { headers });
    if (order.status === "revoked") {
      status.textContent = "Esta compra ya no permite descargas.";
      return;
    }
    if (order.status !== "paid") {
      status.textContent = "Todavía no tenemos un pago confirmado.";
      const refresh = element("button", "Actualizar pago");
      refresh.onclick = () => displayOrder(orderId, true);
      panel.append(refresh);
      return;
    }
    status.textContent = `Pago confirmado · ${money.format(order.total)}`;
    const list = element("ul");
    order.photos.forEach((id, index) => {
      const item = element("li");
      const label = `Descargar JPEG ${index + 1}`;
      const button = element("button", label);
      button.onclick = async () => {
        button.disabled = true;
        button.textContent = "Descargando…";
        try { await download(`${url}/download/${id}`, headers, `${id}.jpg`); }
        catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; button.textContent = label; }
      };
      item.append(button);
      list.append(item);
    });
    panel.append(list);
  } catch (error) {
    status.textContent = error.message;
  }
}

api("/api/photos/catalog").then(renderCatalog).catch(() => {
  nodes.catalogStatus.textContent = "No pudimos cargar el álbum. Vuelve a intentarlo.";
});
let latestOrder;
try { latestOrder = localStorage.getItem("hfc:photos:latest"); } catch {}
const orderToDisplay = returnedOrder || latestOrder;
if (/^photo_[a-f0-9]{32}$/.test(orderToDisplay || "")) {
  displayOrder(orderToDisplay, Boolean(returnedOrder));
  if (returnedOrder) nodes.receipt.focus();
}
