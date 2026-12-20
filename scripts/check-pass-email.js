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
  name: "Piloto de ejemplo", baseUrl: "https://www.hondafestchile.cl", drawDate: "25 de diciembre de 2026",
  participation: passParticipation(pass, order),
  numbering: { folio: "HFC-EJEMPLO-2026", numbers: [38, 39, 40] }
};
const mail = renderPassParticipationEmail(fixture);
assert.match(mail.subject, /Ya estás participando/);
for (const number of fixture.numbering.numbers) {
  assert(mail.text.includes(`Boleto N.º ${number}`));
  const pos = mail.html.indexOf(`</span> ${number}</p>`);
  assert(pos >= 0 && pos < mail.html.indexOf("Ver mis boletos en Mi Pit Lane"));
}
assert.equal((mail.html.match(/data-raffle-ticket=/g) || []).length, 3);
assert.equal(mail.html.split(fixture.numbering.folio).length, 2);
assert(codes.every((code) => !mail.html.includes(code) && !mail.text.includes(code)));
const first = renderPassParticipationEmail({
  ...fixture, participation: { status: "registered", tickets: [codes[0]] },
  numbering: { ...fixture.numbering, numbers: [0] }
});
assert(first.text.includes("Boleto N.º 0"));
const withoutNumbering = renderPassParticipationEmail({ ...fixture, numbering: null });
assert.match(withoutNumbering.text, /numeración de tus boletos está pendiente/);
assert(!withoutNumbering.subject.includes("participación está confirmada"));
assert(!withoutNumbering.html.includes("data-raffle-ticket"));
assert.match(mail.text, /Hola Piloto de ejemplo,\n\nYa estás/);
assert.match(mail.text, /No necesitas estar presente/);
assert(!/lanyard|credencial impresa|retiro|check-in|PyR Eventos/i.test(mail.text + mail.html));
const unsafe = renderPassParticipationEmail({ ...fixture, name: "<b>Prueba</b>" });
assert(!unsafe.html.includes("<b>Prueba</b>"));
assert(unsafe.html.includes("&lt;b&gt;Prueba&lt;/b&gt;"));
const inactive = renderPassParticipationEmail({ ...fixture, participation: passParticipation({ ...pass, status: "revoked" }, order) });
const unverified = renderPassParticipationEmail({ ...fixture, participation: { status: "pending", tickets: codes } });
for (const fallback of [inactive, unverified]) {
  assert(!/Ya estás participando/.test(fallback.subject + fallback.text + fallback.html));
  assert(!fallback.html.includes("data-raffle-ticket"));
  assert(!fallback.text.includes(fixture.numbering.folio));
}
assert(!unverified.html.includes("validar-pase?code="));
if (process.argv[2]) fs.writeFileSync(process.argv[2], mail.html, "utf8");
console.log("Correo: talones numerados, folio general, cero valido y sin codigos privados.");
