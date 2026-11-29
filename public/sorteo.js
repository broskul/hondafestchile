const form = document.querySelector("#draw");
const status = document.querySelector("#draw-status");
const run = form.querySelector('[value="execute"]');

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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: form.elements.key.value, execute })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message);
    run.hidden = !result.ready;
    status.textContent = result.winner
      ? `${result.winner.name || "Nombre no disponible"} · ${result.winner.email}`
      : result.ready
        ? "Sorteo habilitado. Verifica que el padrón esté cerrado antes de ejecutar."
        : "El sorteo requiere Pistones válidos y que haya llegado la fecha del evento.";
  } catch (error) {
    status.textContent = error.message || "No se pudo consultar el sorteo.";
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
});
