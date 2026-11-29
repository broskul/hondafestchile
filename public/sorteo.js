const form = document.querySelector("#draw");
const status = document.querySelector("#draw-status");
const run = form.querySelector('[value="execute"]');
try {
  form.elements.admin.value = localStorage.getItem("hfc_admin_token") || "";
} catch {
  // The operator can enter the token manually.
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const execute = event.submitter === run;
  if (execute && !window.confirm("¿Confirmas que cerró el padrón y quieres elegir al ganador definitivo?")) return;

  const buttons = form.querySelectorAll("button");
  buttons.forEach((button) => { button.disabled = true; });
  run.hidden = true;
  status.textContent = "Consultando…";
  try {
    const response = await fetch("/api/admin/sorteo-honda", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-token": form.elements.admin.value },
      body: JSON.stringify({ key: form.elements.key.value, execute })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message);
    run.hidden = !result.ready;
    status.textContent = result.folio
      ? `Folio ganador: ${result.folio}. Pistones participantes: ${result.total}.`
      : result.ready
        ? "Sorteo habilitado. Verifica que el padrón esté cerrado antes de ejecutar."
        : "Sorteo bloqueado. Verifica la fecha y la aprobación de las bases del premio.";
  } catch (error) {
    status.textContent = error.message || "No se pudo consultar el sorteo.";
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
});
