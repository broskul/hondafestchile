# CSS

## Sorteo privado · 2026-12-20

Mi Pit Lane usa boletos de carrera en `public/mi-pit-lane.css`: numeración entera, fondo asfalto, banda roja, talón amarillo y bandera a cuadros. El correo conserva la misma composición con tablas y estilos en línea, sin depender de imágenes remotas. La cuenta agrupa por folio y deja QR y código del Pase en el detalle. Se ocultan los flotantes sobre el listado de boletos. Diseño directo, sin Stitch.

## Objetivo

Definir la interfaz publica de Honda Fest Chile y Japon Fest Chile con un estilo automotriz, sobrio y participativo.

## Archivos clave

- `public/index.html`
- `public/ticketera.html`
- `public/carrito.html`
- `public/mis-compras.html`
- `public/validar.html`
- `public/backoffice.html`
- `public/styles.css`
- `public/shared.js`
- `public/app.js`
- `public/assets/hero-motorsport.png`

## Decisiones vigentes

- Sitio estatico servido por Express.
- Portada de Huachalalume 2026 en `public/fotos.css`: foto real del álbum y tira de destacadas. La animación previa se solicita por botón; no reemplaza la foto automáticamente. El visor de fotos usa dialog nativo, imágenes completas, flechas y gesto horizontal. Video vertical en `public/promo-video.css`.
- El video conserva ritmo de 10 keyframes/s, entrega 30 cuadros/s mediante flujo optico dentro de cada toma y usa shutter fades en los cortes 16→17, 20→21 y 23→24. No mezclar perspectivas mediante crossfade porque crea siluetas dobles y movimiento erratico.
- En movil video y canvas conservan `cover` centrado horizontalmente, sin desborde; `prefers-reduced-motion` mantiene el poster sin descargar movimiento.
- La tira de miniaturas de galeria centra la foto activa con su propio scroll horizontal; nunca usa `scrollIntoView` para evitar que la carga lleve el documento fuera del hero.
- Paleta principal: rojo Honda, negro, blanco, cian y dorado como acentos.
- Tarjetas con radio maximo de 8px y layouts responsivos por grillas CSS.
- La ticketera es pagina propia; el carrito existe como lightbox lateral compartido y como pagina completa.
- La ticketera abre con un hero editorial basado en el poster local `hfc-hero-poster-1920.webp`, presenta las dos jornadas con una sola jerarquia clara y evita duplicar llamados de upgrade o soporte dentro del catalogo.
- El calendario vigente de Honda Fest Chile 2026 es sábado 28 de noviembre (Drag Day) y domingo 29 de noviembre (Track Day), en Autodromo Huachalalume, La Serena. La portada, ticketera, pases y tarjetas de eventos deben conservar esa misma fecha.
- Las tarjetas de entrada muestran el desglose comercial completo: neto predominante, IVA secundario, cargo de servicio y total online. Los controles de cantidad usan botones `- / +`, tanto antes de agregar como dentro del carrito.
- Las tarjetas pueden llevar la ilustracion local `assets/pistons/pistons-watermark.webp` sobre un fondo solido al 50% de opacidad. No usar cintas rojas decorativas en entradas: se interpretan como error o alerta.
- `mis-compras`, `validar` y `backoffice-hfc` comparten lenguaje visual operativo mas denso.
- No se ingresa contexto tecnico en la interfaz; la UI solo muestra copy orientado al asistente.

## Pendientes

- Agregar imagenes reales del evento con autorizacion de uso.
