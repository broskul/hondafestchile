# Integraciones

## Confirmación de Pistones · 2026-12-20

- Envío transaccional solicitado desde Ticketera por Graph, sin CC ni BCC. `scripts/send-draw-confirmations.js` contrasta las claves de `scripts/draw-confirmation-roster.sql` con las compras del backoffice; el padrón de trabajo no contiene direcciones. Un mensaje por titular para el conjunto de pases vigentes.
- Sin argumentos de envío solo valida. `--first` permite verificar un caso real y `--send` requiere que ese primero esté conciliado. Registro exclusivo local por campaña/destino antes del POST en `~/.codex/hfc-mail/`; no eliminar ni repetir envíos inciertos. Releer Enviados para comprobar remitente, destinatario, asunto, folio y lista de números y revisar avisos de no entrega. No equivale a acreditar recepción en bandeja de entrada.

## Objetivo

Centralizar los sistemas externos necesarios para ticketera, pagos, correo y boleta.

## Sistemas externos

- Mercado Pago Checkout API + Card Payment Brick para pago interno online; Checkout Pro queda como fallback.
- OpenFactura/Haulmer para DTE y boleta electronica.
- Microsoft Graph (`MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`) para confirmacion de correo, tickets y campanas. Requiere `Mail.Send` Application permission con admin consent y un remitente en `MS_SENDER_EMAIL` o `SMTP_FROM`.
- SMTP queda como fallback si Microsoft Graph no esta configurado.
- Supabase para persistencia de usuarios, ordenes, tickets, pagos, DTE y auditoria.

## Variables de entorno

- `PUBLIC_BASE_URL`
- `SUPABASE_DB_URL`
- `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` o `SUPABASE_REST_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` o `SUPABASE_ANON_KEY`
- `BACKOFFICE_TOKEN`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
- `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_PUBLIC_KEY`, `MERCADOPAGO_WEBHOOK_SECRET`, `MERCADOPAGO_NOTIFICATION_URL`, `MERCADOPAGO_INTERNAL_CHECKOUT`
- `OPENFACTURA_AUTO_ISSUE`, `OPENFACTURA_API_KEY`, `OPENFACTURA_ENDPOINT`, `OPENFACTURA_DTE_TYPE`, `OPENFACTURA_COMPANY_RUT`, `OPENFACTURA_COMPANY_NAME`. Mantener `OPENFACTURA_AUTO_ISSUE=false` mientras Haulmer no este operativo para encolar DTE sin afectar las entradas.

## Archivos clave

- `.env.example`
- `server/lib/mercadopago.js`
- `server/lib/openfactura.js`
- `server/lib/mailer.js`
- `server/lib/storage.js`
- `supabase/schema.sql`

## Pendientes

- Configurar credenciales reales y probar en ambientes sandbox antes de produccion.
- Ejecutar `supabase/schema.sql` antes de usar Supabase como almacenamiento principal.
- Definir dominios, correos transaccionales y politicas de rebote.
