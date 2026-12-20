// One-time transactional reissue. Pass the reconciled digest:number.number list
// from draw-confirmation-roster.sql. Never pass names, addresses or tokens on the CLI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const { renderPassParticipationEmail } = require("../server/lib/emailTemplates");
const { getGraphAccessToken, mailProviderStatus, sendMail } = require("../server/lib/mailer");
const { createDrawAccess } = require("../server/lib/drawAccess");

const baseUrl = "https://www.hondafestchile.cl";
const sender = "ticketera@hondafestchile.cl";
const folio = "HFC-HONDA-2026";
const personal = process.env.HFC_DRAW_PERSONAL === "1";
const campaign = personal ? "hfc-honda-2026-acceso-directo-20261220" : "hfc-honda-2026-numeros-20261220";
const prefix = personal ? "Tu enlace personal y tus boletos" : "Ya estás participando:";
const ledger = path.join(os.homedir(), ".codex", "hfc-mail", campaign);
const hash = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => s.trim().toLowerCase();
const check = (ok, reason) => { if (!ok) throw new Error(reason); };
const safeFetch = (url, headers) => fetch(url, { headers, signal: AbortSignal.timeout(30000), redirect: "error" });

async function prepare(roster) {
  check(process.env.BACKOFFICE_PASSWORD, "Falta backoffice");
  const response = await safeFetch(baseUrl + "/api/backoffice/summary", { "x-admin-token": process.env.BACKOFFICE_PASSWORD });
  check(response.ok, "Backoffice no disponible");
  const data = await response.json();
  check(data.storage.mode === "postgres" && data.specialPassConfig.drawDate === "2026-12-25", "Revisar fecha o almacenamiento");
  const owners = new Map();
  const unique = new Set();
  for (const order of data.orders) {
    if (order.status !== "paid") continue;
    for (const pass of order.specialPasses || []) {
      if (pass.status !== "valid") continue;
      const user = order.user;
      check(user && pass.userId === user.id && pass.orderId === order.id, "Titular desconocido");
      const email = normalize(user.email);
      check(/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email), "Direccion no verificada");
      check(pass.drawEntryCodes.length === pass.pistonCount, "Pase incompleto");
      if (!owners.has(user.id)) owners.set(user.id, { name: user.name, email, codes: [] });
      const owner = owners.get(user.id);
      check(owner.email === email, "Contacto inconsistente");
      for (const code of pass.drawEntryCodes) {
        check(!unique.has(code), "Piston repetido");
        unique.add(code);
        owner.codes.push(code);
      }
    }
  }
  const index = new Map([...owners].map(([id, owner]) => [hash([id, owner.email, owner.codes.sort().join(",")].join("|")), owner]));
  const tickets = new Set();
  const recipients = new Set();
  const messages = roster.split(",").map((row) => {
    check(/^[a-f0-9]{64}:\d+(\.\d+)*$/.test(row), "Formato del padron");
    const [key, list] = row.split(":");
    const numbers = list.split(".").map(Number);
    const owner = index.get(key);
    check(owner && owner.codes.length === numbers.length, "El padron no coincide con las compras");
    check(!recipients.has(owner.email), "Buzon repetido");
    recipients.add(owner.email);
    for (const n of numbers) {
      check(Number.isSafeInteger(n) && n >= 0 && !tickets.has(n), "Numero repetido o invalido");
      tickets.add(n);
    }
    const first = String(owner.name || "").trim().split(/\s+/)[0];
    const fields = {
      name: /^[\p{L}'-]{2,25}$/u.test(first) ? first : "piloto",
      baseUrl, drawDate: data.specialPassConfig.drawDateLabel,
      participation: { status: "registered", tickets: owner.codes },
      numbering: { folio, numbers }
    };
    const rendered = renderPassParticipationEmail(fields);
    if (personal) rendered.subject = prefix + " para el sorteo del Honda";
    check(rendered.html.split(folio).length === 2 && !rendered.html.includes("HFC-PASE-") &&
      Buffer.byteLength(rendered.html) < 97000, "Contenido no valido");
    assert.deepEqual([...rendered.html.matchAll(/N.º<\/span> (\d+)<\/p>/g)].map((m) => Number(m[1])), numbers);
    return { ...rendered, fields, key, to: owner.email, numbers, id: hash(campaign + ":" + owner.email) };
  });
  check(owners.size === 120 && recipients.size === owners.size && unique.size === 489 && tickets.size === unique.size, "Cambio el corte");
  return messages;
}

async function audit(messages) {
  const token = await getGraphAccessToken();
  const mailbox = "https://graph.microsoft.com/v1.0/users/" + sender + "/mailFolders/";
  const expected = new Map(messages.map((m) => [m.to, m]));
  const sent = new Set();
  let returned = 0;
  for (const folder of ["sentitems", "inbox"]) {
    const date = folder === "sentitems" ? "sentDateTime" : "receivedDateTime";
    const query = new URLSearchParams({
      $select: "subject,toRecipients,body,from", $top: "25",
      $filter: date + " ge 2026-12-20T03:00:00Z"
    });
    let url = mailbox + folder + "/messages?" + query;
    while (url) {
      check(url.startsWith("https://graph.microsoft.com/"), "URL no valida");
      const r = await safeFetch(url, { Authorization: "Bearer " + token });
      check(r.ok, "Error de lectura Graph " + r.status);
      const page = await r.json();
      for (const row of page.value) {
        if (folder === "inbox") {
          if (/undeliverable|no se pudo entregar|no entregado|delivery status|no se ha completado|delivery failure/i.test(row.subject) &&
              (row.subject + row.body.content).includes(prefix)) returned++;
          continue;
        }
        if (!row.subject?.startsWith(prefix) || !row.body.content.includes(folio)) continue;
        const address = normalize(row.toRecipients[0].emailAddress.address);
        const match = expected.get(address);
        check(row.toRecipients.length === 1 && match && match.subject === row.subject &&
          normalize(row.from.emailAddress.address) === sender, "Revisar destinatario de Enviados");
        const plain = row.body.content.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ");
        const numbers = [...plain.matchAll(/N\.\s*(?:º|&ordm;|&#186;)\s*(\d+)/g)].map((m) => Number(m[1]));
        check(numbers.join() === match.numbers.join() && !sent.has(match.id), "Revisar numeros o duplicado en Enviados");
        if (personal) {
          const link = row.body.content.match(/href="(https:\/\/www\.hondafestchile\.cl\/mi-pit-lane#boletos=[\w-]{43})"/)?.[1];
          check(link && hash(new URLSearchParams(new URL(link).hash.slice(1)).get("boletos")) === match.linkDigest,
            "Revisar enlace personal en Enviados");
          match.sentLink = link;
        }
        sent.add(match.id);
      }
      url = page["@odata.nextLink"];
    }
  }
  console.log(JSON.stringify({ verifiedSent: sent.size, verifiedNumbers: messages.filter((m) => sent.has(m.id)).reduce((n, m) => n + m.numbers.length, 0), returned }));
  return sent;
}

function loadPersonalLinks(messages, planning) {
  const planFile = path.join(ledger, "access");
  if (planning && !fs.existsSync(planFile)) {
    fs.mkdirSync(ledger, { recursive: true, mode: 0o700 });
    const plan = messages.map((m) => {
      const { token } = createDrawAccess({});
      return { key: m.key, numbers: m.numbers, token };
    });
    fs.writeFileSync(planFile, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
  }
  const plan = new Map(JSON.parse(fs.readFileSync(planFile, "utf8")).map((row) => [row.key, row]));
  check(plan.size === messages.length, "Cambio de padron con enlaces ya preparados");
  for (const mail of messages) {
    const record = plan.get(mail.key);
    check(record && record.numbers.join() === mail.numbers.join(), "Cambio de numeros con enlaces ya preparados");
    mail.linkToken = record.token;
    mail.linkDigest = record.digest || hash(record.token);
  }
  if (planning) console.log(JSON.stringify(messages.map((mail) => ({
    owner: mail.key, numbers: mail.numbers, digest: mail.linkDigest
  }))));
}

async function checkDirectApi(mail) {
  const r = await safeFetch(baseUrl + "/api/account/draw-tickets", { Authorization: "Bearer " + mail.linkToken });
  check(r.ok, "El enlace no abre los boletos");
  const data = await r.json();
  check(Array.isArray(data.draws) && data.draws.every((draw) => draw.folio === folio && draw.status === "registered"),
    "Folio inesperado en el enlace");
  check(data.draws.flatMap((draw) => draw.numbers).sort((a, b) => a - b).join() === mail.numbers.join(),
    "Los boletos del enlace no coinciden");
}

async function verifyPilot(mail) {
  const browser = await require("playwright").chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(mail.sentLink);
      await page.locator(".pit-draw-tickets b").first().waitFor({ timeout: 15000 });
      check((await page.locator(".pit-draw-tickets b").allTextContents()).join() === mail.numbers.join(),
        "El piloto no muestra sus boletos en el navegador");
      check(!(await page.locator("#pitLaneLoginPanel").isVisible()) && new URL(page.url()).hash === "#mis-boletos",
        "El piloto pide inicio de sesion o deja expuesto el enlace");
      console.log("Piloto verificado en Mi Pit Lane: navegador nuevo, sin sesión.");
    } catch {
      throw new Error("Fallo la verificacion del piloto en el navegador");
    }
  } finally {
    await browser.close();
  }
}

async function run() {
  const [, , roster, mode = "--check"] = process.argv;
  process.env.MS_SENDER_EMAIL = sender;
  check(process.env.MS_SAVE_TO_SENT_ITEMS !== "false" && mailProviderStatus().msGraph, "Graph no configurado");
  const messages = await prepare(roster);
  if (personal) {
    loadPersonalLinks(messages, mode === "--plan");
    if (mode === "--plan") return;
  }
  console.log("Validados:", messages.length, "mensajes privados");
  const sent = await audit(messages);
  if (!["--first", "--send"].includes(mode)) return;
  check(new Date().toISOString().slice(0, 10) === "2026-12-20", "Fuera de la ventana autorizada");
  const web = await safeFetch(baseUrl + "/mi-pit-lane.js", {});
  const page = await safeFetch(baseUrl + "/mi-pit-lane", {});
  check(web.ok && page.ok && (await web.text()).includes(personal ? "/api/account/draw-tickets" : "function renderDraw(") &&
    (await page.text()).includes('id="pitLaneDraw"'), "Falta publicar Mi Pit Lane");
  if (mode === "--send") {
    check(sent.has(messages[0].id), "Verificar el primero en Enviados");
    if (personal) await verifyPilot(messages[0]);
  }
  fs.mkdirSync(ledger, { recursive: true, mode: 0o700 });
  let accepted = 0;
  for (const mail of mode === "--first" ? messages.slice(0, 1) : messages) {
    if (sent.has(mail.id)) continue;
    const file = path.join(ledger, mail.id);
    check(!fs.existsSync(file), "Intento sin conciliar: no repetir");
    const rendered = personal ? renderPassParticipationEmail({ ...mail.fields, drawToken: mail.linkToken }) : mail;
    if (personal) await checkDirectApi(mail);
    fs.writeFileSync(file, new Date().toISOString(), { flag: "wx", mode: 0o600 });
    const result = await sendMail({
      to: mail.to, subject: mail.subject, text: rendered.text, html: rendered.html,
      headers: { "X-Entity-Ref-ID": campaign + "-" + mail.id }
    });
    check(result.delivered && result.mode === "ms-graph", "Envio no confirmado");
    fs.appendFileSync(file, "\naccepted");
    if (++accepted % 10 === 0) console.log("Aceptados en esta tanda:", accepted);
    await wait(2000);
  }
  console.log("Aceptados por Graph:", accepted);
  const verified = await audit(messages);
  if (personal && verified.size === messages.length) {
    fs.writeFileSync(path.join(ledger, "access"), JSON.stringify(messages.map((mail) => ({
      key: mail.key, numbers: mail.numbers, digest: mail.linkDigest
    }))), { mode: 0o600 });
  }
}

run().catch((error) => {
  console.error(error.name === "Error" && !error.message.includes("@") ? error.message.slice(0, 100) : error.name);
  process.exitCode = 1;
});
