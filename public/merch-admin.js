(() => {
  const { get, element, request, photoUrl, money, statuses } = window.merch;
  const root = "/api/backoffice/merch";
  const adminStatus = get("adminStatus");
  const productForm = get("productForm");
  const productDialog = get("productDialog");
  const manageDialog = get("manageDialog");
  const manageForm = get("manageForm");
  const settings = get("settings");
  const login = get("login");
  const orderFilter = get("orderFilter");
  const nextStep = { paid: ["packing", "Pasar a preparación"], packing: ["shipped", "Registrar despacho"], shipped: ["delivered", "Marcar entregado"] };
  const date = new Intl.DateTimeFormat("es-CL", { dateStyle: "short", timeStyle: "short", timeZone: "America/Santiago" });
  let token = "";
  let data;
  let product;
  let order;

  function tableCell(row, value) {
    const cell = element("td");
    cell.append(value);
    row.append(cell);
    return cell;
  }
  function emptyRow(message, columns) {
    const row = element("tr");
    const cell = tableCell(row, message);
    cell.colSpan = columns;
    return row;
  }
  function action(label, handler) {
    const button = element("button", label, { type: "button", class: "outline" });
    button.onclick = handler;
    return button;
  }
  function renderProducts() {
    const term = get("search").value.trim().toLocaleLowerCase("es-CL");
    const matches = data.products.filter((item) =>
      [item.name, item.sku, item.category, item.variant].some((part) => part.toLocaleLowerCase("es-CL").includes(term)));
    const rows = matches.map((item) => {
      const row = element("tr");
      const name = tableCell(row, element("strong", item.name));
      if (item.published && item.has_photo) name.prepend(element("img", null, { src: photoUrl(item), alt: "", loading: "lazy" }));
      name.append(element("small", item.category));
      tableCell(row, item.sku);
      tableCell(row, item.variant || "—");
      tableCell(row, money(item.price));
      tableCell(row, String(item.stock));
      tableCell(row, item.published ? "Publicado" : "Borrador");
      tableCell(row, action("Editar", () => editProduct(item)));
      return row;
    });
    get("productRows").replaceChildren(...(rows.length ? rows : [emptyRow("No hay productos para mostrar.", 7)]));
  }

  function renderOrders() {
    const rows = data.orders.map((item) => {
      const row = element("tr");
      tableCell(row, item.id.slice(0, 8).toUpperCase()).append(element("small", date.format(new Date(item.created_at))));
      tableCell(row, item.customer.name);
      const status = tableCell(row, statuses[item.status]);
      if (item.payment_note) status.append(element("small", "Revisar pago"));
      tableCell(row, money(item.total));
      tableCell(row, item.tracking || "—");
      tableCell(row, action("Ver pedido", () => editOrder(item)));
      return row;
    });
    get("orderRows").replaceChildren(...(rows.length ? rows : [emptyRow("No hay pedidos para mostrar.", 6)]));
    get("prevOrders").disabled = data.page === 1;
    get("nextOrders").disabled = !data.hasMore;
    get("orderPage").textContent = `Página ${data.page}`;
  }

  async function refresh(page = data?.page || 1) {
    const currentToken = token;
    const params = new URLSearchParams({ page, status: orderFilter.value });
    const response = await request(`${root}?${params}`, { token: currentToken });
    if (token !== currentToken) return;
    data = response;
    renderProducts();
    renderOrders();
    settings.elements.shipping.value = data.settings.shipping_price ?? "";
    settings.elements.salesOpen.checked = data.settings.sales_open;
    get("paymentReady").textContent = data.paymentReady
      ? "Hay una configuración de Mercado Pago disponible para verificar."
      : "El checkout aún no está configurado para esta tienda.";
    login.hidden = true;
    get("workspace").hidden = false;
  }

  function logout() {
    token = "";
    data = null;
    orderFilter.value = "";
    product = null;
    order = null;
    if (productDialog.open) productDialog.close();
    if (manageDialog.open) manageDialog.close();
    get("productRows").replaceChildren();
    get("orderRows").replaceChildren();
    get("orderDetails").replaceChildren();
    productForm.reset();
    manageForm.reset();
    login.reset();
    get("workspace").hidden = true;
    login.hidden = false;
    adminStatus.textContent = "";
    login.elements.token.focus();
  }

  function errorMessage(error, status) {
    if (error.status === 401) {
      logout();
      adminStatus.textContent = "El acceso no se pudo validar.";
    } else {
      status.textContent = error.message;
    }
  }

  async function submit(form, status, operation) {
    const button = form.querySelector('button[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = "Guardando…";
    try { await operation(); } catch (error) { errorMessage(error, status); }
    finally { button.disabled = false; }
  }

  login.onsubmit = async (event) => {
    event.preventDefault();
    token = login.elements.token.value;
    await submit(login, adminStatus, async () => {
      await refresh();
      login.reset();
      adminStatus.textContent = "";
      get("newProduct").focus();
    });
  };
  get("logout").onclick = logout;
  get("refresh").onclick = async () => {
    try {
      await refresh();
      adminStatus.textContent = "Panel actualizado.";
    } catch (error) { errorMessage(error, adminStatus); }
  };
  document.querySelectorAll("[data-tab]").forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll("[data-tab]").forEach((other) => {
        get(other.dataset.tab).hidden = tab !== other;
        other.setAttribute("aria-pressed", tab === other);
      });
    };
  });
  get("search").oninput = renderProducts;
  for (const [key, title] of Object.entries(statuses)) orderFilter.append(element("option", title, { value: key }));
  const browseOrders = (page) => refresh(page).catch((error) => errorMessage(error, adminStatus));
  orderFilter.onchange = () => browseOrders(1);
  get("prevOrders").onclick = () => browseOrders(data.page - 1);
  get("nextOrders").onclick = () => browseOrders(data.page + 1);
  get("newProduct").onclick = () => editProduct(null);

  function editProduct(item) {
    product = item;
    productForm.reset();
    for (const key of ["name", "sku", "category", "variant", "price", "stock", "description"]) {
      productForm.elements[key].value = item?.[key] ?? "";
    }
    productForm.elements.published.checked = item?.published || false;
    productForm.elements.sku.readOnly = Boolean(item);
    get("photoStatus").textContent = item?.has_photo ? "Foto cargada. Puedes reemplazarla o quitarla." : "JPG, PNG o WebP. Hasta 650 KB.";
    get("removePhoto").hidden = !item?.has_photo;
    get("productTitle").textContent = item ? "Editar producto" : "Nuevo producto";
    get("productStatus").textContent = "";
    productDialog.showModal();
  }

  function fileSource(file) {
    if (file.size > 650000) throw new Error("La foto supera el máximo de 650 KB.");
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("No se pudo leer la foto."));
      reader.readAsDataURL(file);
    });
  }

  productForm.onsubmit = async (event) => {
    event.preventDefault();
    const selected = product;
    await submit(productForm, get("productStatus"), async () => {
      const values = productForm.elements;
      const body = {
        sku: values.sku.value, name: values.name.value, category: values.category.value, variant: values.variant.value,
        stock: values.stock.valueAsNumber, price: values.price.valueAsNumber, description: values.description.value,
        published: values.published.checked, removePhoto: values.removePhoto.checked,
        previousStock: selected?.stock, updatedAt: selected?.updated_at
      };
      if (values.photo.files.length) {
        body.photo = await fileSource(values.photo.files[0]);
        body.removePhoto = false;
      }
      const path = selected ? `/products/${encodeURIComponent(selected.sku)}` : "/products";
      await request(root + path, { method: selected ? "PUT" : "POST", token, body });
      productDialog.close();
      adminStatus.textContent = "Producto guardado.";
      await refresh().catch((error) => errorMessage(error, adminStatus));
    });
  };

  function editOrder(item) {
    order = item;
    const { customer } = item;
    const next = item.payment_note ? null : nextStep[item.status];
    const link = element("a", "Abrir seguimiento del pedido", { href: `/tienda?order=${item.id}`, target: "_blank", rel: "noopener" });
    const list = element("ul");
    for (const line of item.items) list.append(element("li", `${line.quantity} × ${line.name} ${line.variant} · ${money(line.quantity * line.price)}`));
    const details = [
      element("p", `Pedido ${item.id}`), element("p", statuses[item.status]),
      element("p", `${customer.name} · ${customer.email} · ${customer.phone}`),
      element("p", `${customer.address}, ${customer.district}, ${customer.region}`),
      list, element("p", `Despacho ${money(item.shipping)} · Total ${money(item.total)}`)
    ];
    if (item.payment_id) details.push(element("p", `Pago Mercado Pago: ${item.payment_id}`));
    if (item.payment_note) details.push(element("p", item.payment_note));
    if (item.tracking) details.push(element("p", `Código Blue Express: ${item.tracking}`));
    details.push(link);
    get("orderDetails").replaceChildren(...details);
    manageForm.reset();
    manageForm.hidden = !next;
    get("trackingField").hidden = next?.[0] !== "shipped";
    manageForm.elements.tracking.required = next?.[0] === "shipped";
    manageForm.querySelector('button[type="submit"]').textContent = next?.[1] || "";
    get("manageStatus").textContent = "";
    manageDialog.showModal();
  }

  manageForm.onsubmit = async (event) => {
    event.preventDefault();
    const next = nextStep[order?.status];
    if (!next) return;
    await submit(manageForm, get("manageStatus"), async () => {
      await request(`${root}/orders/${order.id}`, {
        method: "PATCH", token,
        body: { from: order.status, status: next[0], tracking: manageForm.elements.tracking.value }
      });
      manageDialog.close();
      adminStatus.textContent = "Pedido actualizado.";
      await refresh().catch((error) => errorMessage(error, adminStatus));
    });
  };

  settings.onsubmit = async (event) => {
    event.preventDefault();
    await submit(settings, adminStatus, async () => {
      const { shipping, salesOpen } = settings.elements;
      await request(`${root}/settings`, {
        method: "PUT", token,
        body: { shipping: shipping.value === "" ? null : shipping.valueAsNumber, salesOpen: salesOpen.checked }
      });
      await refresh();
      adminStatus.textContent = "Configuración guardada.";
    });
  };
})();
