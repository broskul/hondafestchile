(() => {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  const el = (id) => document.getElementById("refund-" + id);
  const button = el("confirm");
  const labels = {
    offered: "Revisa el monto y confirma tu solicitud. Solo incluye tus entradas del sábado cancelado.",
    requested: "Solicitud recibida. Aún no se ha realizado el reembolso.",
    review: "Tu solicitud está en revisión. Conserva el folio.",
    refunded: "Mercado Pago aprobó el reembolso. Consulta la referencia a continuación.",
    unavailable: "Esta orden requiere revisión de Ticketera."
  };
  function render(request) {
    el("status").textContent = labels[request.status];
    el("details").hidden = request.status === "unavailable";
    el("quantity").textContent = request.quantity;
    el("amount").textContent = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" }).format(request.amount);
    el("folio-row").hidden = !request.folio;
    el("folio").textContent = request.folio || "";
    el("reference-row").hidden = !request.refundId;
    el("reference").textContent = request.refundId || "";
    button.hidden = request.status !== "offered";
  }
  async function load(confirm = false) {
    if (!token) {
      el("status").textContent = "Abre el enlace privado que te enviamos por correo.";
      return;
    }
    button.disabled = true;
    try {
      const response = await fetch("/api/compensacion/sabado", {
        method: confirm ? "POST" : "GET",
        headers: { "x-refund-token": token, "Content-Type": "application/json" },
        ...(confirm ? { body: JSON.stringify({ confirm: true }) } : {})
      });
      const data = await response.json();
      if (!response.ok) {
        el("status").textContent = response.status < 500 ? data.message : "No pudimos consultar tu solicitud. Vuelve a intentarlo.";
        if (response.status === 404 || response.status === 409) button.hidden = true;
        return;
      }
      render(data.request);
    } catch {
      el("status").textContent = "No pudimos conectar. Vuelve a abrir el enlace o inténtalo de nuevo.";
    } finally {
      button.disabled = false;
    }
  }
  button.addEventListener("click", () => load(true));
  load();
})();
