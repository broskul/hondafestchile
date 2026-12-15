# Pagos

## Originales fotográficos · 2026-12-15

Ver [Compra-Fotos](Compra-Fotos.md). La galería no requiere pagos. El checkout de fotos queda cerrado hasta verificación real. Usa precio servidor de $1.000 CLP por JPEG, token activo, retorno a `/fotos` y webhook firmado independiente. No crea entradas ni Pistones y no modifica la elección del token de la ticketera. El flujo de fotos no emite DTE todavía.

## Objetivo

Crear ordenes de ticketera y conectar el checkout con Mercado Pago.

## Flujo funcional

1. `POST /api/orders` y `POST /api/orders/from-cart` piden solo correo, terminos aceptados, evento, entrada y cantidad.
2. Si el correo tiene formato valido, la app crea o reutiliza un usuario de checkout rapido con perfil pendiente.
3. Si existen `MERCADOPAGO_ACCESS_TOKEN` y `MERCADOPAGO_PUBLIC_KEY`, el frontend monta Card Payment Brick dentro del sitio.
4. El Brick tokeniza los datos de tarjeta con Mercado Pago JS; la app envia el token a `POST /api/orders/:orderId/pay`.
5. El backend crea el pago en `POST https://api.mercadopago.com/v1/payments` con `X-Idempotency-Key` y monto recalculado desde la orden.
6. Si no hay public key o se desactiva `MERCADOPAGO_INTERNAL_CHECKOUT`, se mantiene fallback Checkout Pro.
7. Si no hay token, se usa modo demo con `POST /api/orders/:orderId/simulate-payment`.
8. Si el pago fue aprobado y faltan nombre, RUT o telefono, la app muestra el formulario de perfil post-pago.
9. `POST /api/orders/:orderId/profile` completa datos, emite tickets con QR, solicita boleta y envia correo. Si Haulmer no responde, las entradas siguen entregandose y la boleta queda pendiente de reintento.
10. `POST /api/webhooks/mercadopago` valida firma si `MERCADOPAGO_WEBHOOK_SECRET` esta configurado, consulta el pago y sincroniza la orden.

## Upgrade de experiencia

- Su compra es independiente de la entrada y usa `POST /api/special-passes/orders`.
- El servidor reconstruye precio y Pistones desde el nivel; el navegador no define montos.
- Antes de crear la preferencia exige nombre, RUT válido, correo, teléfono, privacidad, aviso de no entrada y bases `upgrade-hfc-2026-v1`.
- La orden guarda fecha, versión y hash SHA-256 del documento de bases aceptado.
- La venta exige `SPECIAL_PASS_SALES_ENABLED=true`, configuración persistida `active=true`, bases publicadas con versión/hash exactos, almacenamiento relacional íntegro, correo transaccional real y Mercado Pago productivo con firma de webhook y URL pública. El default es cerrado.
- Un pago aprobado real debe coincidir con ID de orden, monto total, moneda CLP y preferencia cuando esté disponible. Una discordancia devuelve conflicto y no emite el Pase.
- El Pase se emite idempotentemente por campaña+orden. Un reembolso o contracargo posterior revoca el Pase y todos sus Pistones.
- `HFC_ALLOW_DEMO_PAYMENT` solo existe para QA; debe permanecer `false`/ausente en Vercel producción.

## Archivos clave

- `server/index.js`
- `server/lib/mercadopago.js`
- `server/config/catalog.js`
- `public/shared.js`
- `public/ticketera.js`
- `public/carrito.js`

## Decisiones vigentes

- `server/config/catalog.js` entrega los valores por defecto; si existe `ticketing_config` persistido, ese registro manda sobre el catalogo publico. Toda actualizacion comercial debe migrar ambos de forma controlada.
- Las entradas visibles, sus fases, cupos y cargos se obtienen del catalogo persistido; los identificadores y montos heredados no deben reutilizarse para las dos jornadas de Honda Fest 2026.
- `PUBLIC_BASE_URL` debe apuntar al dominio HTTPS real para que Mercado Pago pueda usar `notification_url`.
- `MERCADOPAGO_NOTIFICATION_URL` permite sobrescribir el webhook publico si el dominio del backend no coincide con `PUBLIC_BASE_URL`.
- Las credenciales minimas para pago interno son `MERCADOPAGO_ACCESS_TOKEN` y `MERCADOPAGO_PUBLIC_KEY`; para produccion se recomienda `MERCADOPAGO_WEBHOOK_SECRET`.
- `MERCADOPAGO_INTERNAL_CHECKOUT=false` fuerza fallback por Checkout Pro.
- En Vercel, checkout real exige Supabase configurado; sin persistencia, la app bloquea la venta para evitar cobrar sin guardar orden.
- `hfc_payments` guarda el estado normalizado del pago; el payload crudo solo se guarda si `MERCADOPAGO_STORE_RAW_PAYLOADS=true`.
- El carrito vive en `localStorage` y la orden final se persiste antes del pago con correo y terminos aceptados.
- Los datos completos del asistente quedan despues del pago para reducir friccion y no enfriar la venta.
- Excepción deliberada: el Upgrade solicita nombre y RUT antes del pago porque cada Pistón debe quedar asociado desde su emisión al titular correcto.

## Pendientes

- Confirmar precios oficiales, stock por categoria y politica de devoluciones.
- Agregar validacion antifraude y control de aforo por evento.
