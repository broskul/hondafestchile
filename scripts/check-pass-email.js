const assert = require("node:assert/strict");
const fs = require("node:fs");
const { renderPassParticipationEmail } = require("../server/lib/emailTemplates");
const { passParticipation } = require("../server/lib/passParticipation");

const order = { status: "paid" };
const codes = ["HFC-PASE-2026-EJEMPLO-P01", "HFC-PASE-2026-EJEMPLO-P02", "HFC-PASE-2026-EJEMPLO-P03"];
const pass = {
  status: "valid", automobileEligibilityStatus: "eligible",
  pistons: codes.map((code) => ({ code, status: "active", automobileEligible: true }))
};
const fixture = {
  name: "Piloto de ejemplo", orderId: "order_ejemplo", baseUrl: "https://www.hondafestchile.cl",
  passCode: "HFC-PASE-2026-EJEMPLO", drawDate: "25 de diciembre de 2026",
  participation: passParticipation(pass, order)
};
const mail = renderPassParticipationEmail(fixture);
assert.match(mail.subject, /Ya estás participando/);
for (const code of codes) {
  assert.equal(mail.text.split(code).length, 2);
  assert.equal(mail.html.split(code).length, 2);
  assert(mail.html.indexOf(code) < mail.html.indexOf("Abrir Mi Pit Lane"));
}
assert.match(mail.text, /Hola Piloto de ejemplo,\n\nYa estás/);
assert.match(mail.text, /No necesitas estar presente/);
assert(!/lanyard|credencial impresa|retiro|check-in|PyR Eventos/i.test(mail.text + mail.html));
const unsafe = renderPassParticipationEmail({ ...fixture, name: "<b>Prueba</b>" });
assert(!unsafe.html.includes("<b>Prueba</b>"));
assert(unsafe.html.includes("&lt;b&gt;Prueba&lt;/b&gt;"));
const inactive = renderPassParticipationEmail({ ...fixture, participation: passParticipation({ ...pass, status: "revoked" }, order) });
const unverified = renderPassParticipationEmail({ ...fixture, passCode: "", participation: { status: "pending", tickets: codes } });
for (const fallback of [inactive, unverified]) {
  assert(!/Ya estás participando/.test(fallback.subject + fallback.text + fallback.html));
  assert(codes.every((code) => !fallback.html.includes(code) && !fallback.text.includes(code)));
}
assert(!unverified.html.includes("validar-pase?code="));
if (process.argv[2]) fs.writeFileSync(process.argv[2], mail.html, "utf8");
console.log("Correo: HTML y texto, tres tickets vigentes, sin confirmar ni exponer tickets inactivos.");
