# Compra de fotos Honda Fest Chile

## Alcance

- Galeria en `/fotos`. Primer album: 73 fotos Huachalalume 2026.
- Cada JPEG cuesta $1.000 CLP final. Las muestras tienen marca de agua.
- Las compras de fotos usan Checkout Pro con el Access Token activo de Mercado Pago; no cambian la ticketera ni usan su Checkout Pro historico.
- El servidor verifica el comercio, referencia, moneda, monto y estado real. Una orden no genera entradas ni pistones. El retiro de acceso por devolucion es permanente.
- La descarga requiere la clave privada que se guarda en el navegador que inicio la compra. No se envia un enlace de descarga por correo ni hay recuperacion al cambiar de dispositivo. Validar ese alcance antes del lanzamiento.

## Configuracion

Dejar `PHOTO_SALE_ENABLED=false` y `PHOTO_SALE_VERIFIED` vacía hasta completar la verificación. Sólo después de verificar el pago, la descarga y el tratamiento de la boleta se puede configurar `PHOTO_SALE_VERIFIED=huachalalume-2026` y habilitar la venta. Las órdenes usan el almacenamiento PostgreSQL existente bajo el tipo `photo_checkout`. Verificar que el acceso a los registros sea privado.

- `PHOTO_SALE_PREVIEWS_BASE_URL`: HTTPS publico del directorio `hfc-web/photos/huachalalume-2026/previews` en el bucket publico `hondafestchile`.
- `PHOTO_SALE_R2_ENDPOINT`: endpoint HTTPS S3 de la cuenta Cloudflare.
- `PHOTO_SALE_R2_BUCKET`: `hondafestchile-photo-originals`, con acceso público deshabilitado. Los JPEG originales están en `originals-private/<id>.jpg`.
- `PHOTO_SALE_R2_ACCESS_KEY_ID` y `PHOTO_SALE_R2_SECRET_ACCESS_KEY`: credencial de lectura limitada al bucket privado.
- `PHOTO_SALE_MP_COLLECTOR_ID`: ID numerico confirmado del comercio activo. Se comprueba contra `/users/me` antes de iniciar un checkout.
- `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`, `PUBLIC_BASE_URL` y las variables Postgres vigentes. El webhook HTTPS de las fotos apunta a `/api/webhooks/mercadopago/photos` y requiere firma verificada.

## Validacion y lanzamiento

- 15 de diciembre de 2026: Carlos autorizó publicar el álbum en producción y abrir la venta sólo tras verificar pago y entrega. La portada enlaza a `/fotos` y a fotos numeradas del manifiesto. Conservar el orden: los índices identifican categorías y enlaces de portada.
- Se cotejaron 73/73 vistas previas públicas con el paquete marcado; `npm run photos:check` con Chrome verificó hashes de originales locales, carrito, rechazo, aprobación simulada, descarga y revocación. La consulta de sólo lectura a Mercado Pago no es un pago. No hay credencial local válida del bucket privado ni comprobación comercial completa. No se emitió DTE ni se hizo un cobro.

1. Cargar las 73 muestras y los originales segun el manifiesto. Verificar la lectura de las muestras sin credenciales y que los originales no sean accesibles sin autorizacion. Verificar los hashes y tamanos del catalogo contra los objetos privados.
2. Ejecutar `node scripts/check-photo-sales.js <ruta-al-album>`. Simula Mercado Pago y usa los JPEG locales, sin cargos. Para validar escritorio y movil, usar `HFC_PHOTO_BROWSER_QA=1` con Playwright.
3. Validar la entrega con las credenciales reales de R2, el comercio de Enfasis y el webhook configurado. No publicar, activar la venta ni efectuar un cobro real sin autorizacion. Este flujo no genera un DTE; resolver su emision antes de habilitarlo.
4. El álbum siempre muestra las muestras públicas. Con venta abierta se puede seleccionar en la grilla o el visor; cerrar la venta no bloquea descargas ya pagadas.

Vista local sin cobro: `node scripts/check-photo-sales.js <ruta-al-album> --preview`, en `http://127.0.0.1:3118/fotos`.
