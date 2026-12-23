# Pagos

## Diagnóstico de rechazos de Pistones · 22/12/2026

- 13–22/12, según fecha de creación en Santiago: 22 órdenes pagadas ($225.000 brutos), todas con pase vigente; 14 vencidas y 7 fallidas de un solo comprador. El 22/12 se cruzaron con la API de Énfasis dos pagos aprobados, $15.000 y 4 Pistones emitidos. No se detectó una caída general en ese corte.
- Las órdenes informadas del 13 y 19/12 y los otros intentos del mismo comprador (7 en total) tienen `cc_rejected_high_risk` confirmado por Mercado Pago, sin aprobación ni pase. Los dos pagos del segundo comprador identificables el 29/11 tienen `cc_rejected_bad_filled_security_code`; no apareció un intento más reciente asociado a ese perfil.
- Se confirmaron dos correos en Enviados por cada una de las cuatro órdenes examinadas, con «compra pendiente» pese a rechazo y CTA a `/carrito`. `retryCheckoutUrl` usa el carrito general si no hay URL de checkout; `sendPaymentRetryEmail` comprueba que no se haya enviado y registra el éxito después del envío, sin reserva previa frente a las distintas rutas que lo llaman. La carrera es una hipótesis respaldada por el flujo, no trazada para cada envío.
- Recomendación: dirigir reintentos de Pases a `/pases-especiales#comprar`, diferenciar rechazo de pendiente y reservar el aviso atómicamente antes de enviarlo. Solo diagnóstico en lectura: no se modificaron pagos ni se enviaron correos.

## Aviso de pago confirmado por el proveedor

- Alternativa temporal hasta el 25/12/2026 a las 23:59 de Santiago: un rechazo o cancelación confirmados por Mercado Pago en entradas o Pases ofrece transferencia a la cuenta vista de Énfasis y pide enviar el comprobante con folio de orden a `hondafestchile@prof3sional.com`. No aparece en pago pendiente ni en un retorno sin ID real. Un comprobante recibido no aprueba la compra; hay que conciliar el abono. El plazo queda impreso en los correos ya enviados.
- Exchange Online RBAC de aplicación (solo `Application Mail.Read` en ese buzón compartido, sin permiso general en Entra). Prueba real de Graph: HTTP 200 en buzón autorizado y 403 en otro buzón. Certificado con clave privada no exportable desde Windows, vence el 26/12 a las 00:05 Santiago; no se usó secreto de cliente.
- Revisión local con `scripts/check-transfer-receipts.ps1` (operativo no desplegado), cada tres horas entre 08:00 y 23:00 de Santiago, y última revisión el viernes 25 a las 23:59. Bitácora local por ID inmutable, sin lectura de archivos adjuntos ni modificaciones en buzón u órdenes. Automatizaciones separadas del informe de ventas; el corte final las retira. Primera consulta: cero candidatos.
- Carga web: la ruta solo admite un archivo por orden con pago rechazado/cancelado verificable y sesión titular o token del checkout de ese Pase. La orden se fija en el servidor; el navegador no puede elegir otra. Acepta PNG, JPG o PDF hasta 2 MB con tipo y firma válidos; no publica el archivo. Se reenvía al buzón interno de comprobantes desde el remitente Graph de la app. No marca pagado ni emite Pistones. Si se pierde el acuse, no habrá reenvío automático.
- Revisión operativa de Pistones: solo un operador autorizado usa la confirmación de backoffice, después de comprobar el movimiento **acreditado en Actividad de Mercado Pago de Énfasis**, no desde la imagen del cliente. Exige referencia bancaria única, CLP exacto, fecha que corresponda, coincidencia inequívoca con titular/orden y ausencia de otro pago. El backoffice valida el cobro original, impide reutilizar el movimiento y usa la emisión habitual de Pistones. El correo de transferencia se reserva una vez; una respuesta incierta se concilia en Enviados. La API de reportes de la cuenta no tiene configuración ni muestra un primer abono verificable, por lo que no hay aprobación automática por coincidencia de monto o por OCR.
- Autorizado por Carlos; cambio desde el worktree aislado hfc-rf, sin WIP de desarrollo. Validación local con pagos y correo simulados: aviso web/correo ante rechazo, sin transferencia para pendiente o retorno no confirmado, e intervalo con cierre. Push único a `main`, commit `dcc19e8`. Vercel `hondafestchile` Production READY `dpl_F75bFWXciXhJnGr4iC5maQ5fo8JF`, SHA `dcc19e877af1f920a014d6a6eeee8dc24849b815`, dominio y JS comprobados; checkout respondió operativo. [CI](https://github.com/broskul/hondafestchile/actions/runs/51341316092) en cola.

- Brick, sincronización y webhook comparten el mismo aviso después de persistir el pago validado. El retorno del navegador no manda correo ni reemplaza un estado confirmado. Rechazado/cancelado ofrece reintento; pendiente pide esperar y no volver a pagar. En Pases el botón dirige a `/pases-especiales#comprar`, sin reutilizar el carrito ni un checkout previo. No se emiten avisos de reintento por devoluciones ni contracargos.
- El primer aviso se reserva en la misma transacción de PostgreSQL que actualiza el estado de pago. El correo se despacha después del commit y se marca como enviado o incierto. Incluso si concurren llamadas o se pierde el acuse no se reenvía solo; conciliar en Enviados. Una confirmación de compra posterior sigue su propio flujo.
- El correo automático usa `renderPaymentStatusEmail` con el estado conciliado; no toma el texto anterior del editor de campañas.

### Publicación del ajuste · 22/12/2026

- Carlos autorizó implementar, probar y publicar. Ventas trabajó en `hfc-rf`, sin incorporar WIP del checkout de desarrollo. Commit `82c9eb6` y push único a `main` de `broskul/hondafestchile`.
- Verificado antes del push: flujo HTTP de webhook/sincronización concurrentes, pendiente/rechazado/cancelado, retorno no confirmado, acuse incierto, regresión de reembolsos, sintaxis y navegación móvil desde el HTML al ancla de compra. Mercado Pago y correo simulados en QA.
- Vercel `hondafestchile`, Production READY: `dpl_CRqayXgu76m2DcDM7tKwKNeoHZ4a`, SHA `82c9eb6c5c17cd0c4b973a97141ac2a011b3c4a1` servido por `www.hondafestchile.cl`. Respuestas 200 en página, JS y salud del checkout. [CI](https://github.com/broskul/hondafestchile/actions/runs/51153058060) en cola al verificar. Sin cobros ni correos reales nuevos.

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
