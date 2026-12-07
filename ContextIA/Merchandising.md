# Tienda de merchandising

## Alcance

- Tienda propia en `/tienda`, enlazada desde el inicio de Honda Fest. El flujo de Fullness sirvió como referencia para catálogo, carrito, pago y gestión de pedidos. El catálogo nace vacío. Cada SKU puede tener una variante, precio CLP, stock disponible, categoría, foto y estado de publicación. Los SKU con igual nombre y categoría se agrupan en la tienda.
- Backoffice en `/backoffice-hfc/merch`, enlazado desde el panel existente. Usa la autorización server-side del backoffice. Permite subir fotos JPG, PNG o WebP de hasta 650 KB, editar productos, publicar u ocultar, consultar pedidos y administrarlos desde pagado hasta entregado.
- Diseño en [Google Stitch](https://stitch.withgoogle.com/projects/5819539935216841040), pantallas Tienda Merch (`156511c6ab37494389a6207258ee8126`) y Backoffice Merch (`3ad22c7b2751468a80fc54d70e2213ba`). La UI usa la foto del sitio, colores carbón/rojo y tipografía condensada. Cada página tiene vista previa de tema y restauración.

## Pago, stock y despacho

- Se reutilizan el token activo de Mercado Pago de Ventas, la creación de preferencias y la firma de webhooks de Honda Fest. Merchandising tiene su entrada de notificaciones en /api/webhooks/mercadopago/merch, que usa el token activo. El prefijo `merch_` dirige la notificación a tablas propias. La cuenta de cobro se verifica antes de abrir ventas y de crear una preferencia. La conciliación consulta a Mercado Pago y valida receptor, monto, moneda e identificador. Las ventas empiezan cerradas.
- Las órdenes fijan el precio y el despacho en el servidor y reservan stock en una transacción. La preferencia vence a los 25 minutos, con 20 minutos adicionales de reserva para notificaciones tardías. El sistema libera reservas vencidas al consultar catálogo/pedidos o iniciar una compra. Si el pago llega después de liberar el stock, pasa a revisión manual. El panel muestra incidencias; los reembolsos se realizan en Mercado Pago y se concilian mediante el webhook.
- Entrega estimada de 3 a 6 días hábiles desde la confirmación del pago, vía Blue Express. El panel configura una tarifa fija en CLP (0 permite despacho gratis). Se genera la etiqueta en Blue Express y el operador registra el número al marcar el despacho. El enlace del pedido permite ver estado y seguimiento sin exponer los datos del comprador.

## Activación y verificación

- Aplicar `supabase/migrations/20261207152225_hfc_merch_store.sql` en el entorno autorizado y utilizar conexión PostgreSQL server-side. Las tres tablas nuevas tienen RLS sin acceso desde el cliente.
- Confirmar con Ventas la cuenta receptora y configurar `HFC_MERCH_MP_COLLECTOR_ID`, `PUBLIC_BASE_URL`, el token de Mercado Pago activo y el secreto de firma del webhook. Usar la autorización de backoffice existente. Definir tarifa, cargar los productos e imágenes reales y confirmar el proceso fiscal de boleta antes de abrir ventas. La emisión automática de boleta, correos y etiquetas Blue Express quedan fuera de este lote.
- Prueba focal reproducible con `node scripts/check-merch.js`: servidor, migración en PGlite y Mercado Pago simulado. Para revisar visualmente con catálogo ficticio, `node scripts/check-merch.js --serve` ofrece `http://127.0.0.1:4378/tienda` y el backoffice local del fixture. El modo fixture no usa una base ni un checkout real.
- Verificación local del 2026-12-07: compra y cobro simulado, rollback de stock, conciliación firmada, despacho, reembolso y expiración. En Playwright se verificaron a 390 px el carrito, las tarifas, la vista previa del tema, el acceso al panel, la carga de imagen, la publicación y el filtro de catálogo. Migración productiva aplicada el 2026-12-07, versión registrada 20261207152225. Supabase confirmó RLS en las tres tablas, sin lectura anon/authenticated. La configuración inicial conserva ventas cerradas y catálogo vacío. Se confirmó la misma cuenta receptora en tres cobros live recientes de Ventas por consulta de solo lectura. Pendientes la verificación posdespliegue y un cobro real autorizado de merchandising.
- Referencias descargadas a `R:/Entregables-Codex/Honda-Fest/Merchandising-Skills`: escaparate, backoffice y backend de Medusa, revisión `91734f2d0f9e6add65161885e15aefacb2252f0a`. Se usaron como referencia, sin incorporar el framework al proyecto.
- Registro local a la espera de importación a Cerebro central.
