# Diseno visual

## Direccion aprobada

El landing de Honda Fest Chile usara una estetica de motorsport editorial de alto rendimiento. La referencia aprobada combina una portada cinematografica de competicion con una interfaz tecnica inspirada en telemetria.

Esta direccion fue formalizada el 26 de agosto de 2026 como el estilo predefinido `Racing` (`Technical Motorsport Editorial`) en `Cerebro/ContextIA/Estilos-CSS-Predefinidos.md`. Honda Fest Chile es su primera adopcion.

## Lenguaje visual

- Hero oscuro y full width con un auto rojo y blanco como protagonista absoluto.
- Negro tecnico, rojo de competicion y blanco; dorado del logo oficial y cian solo para datos de telemetria.
- Titulares grandes, condensados y ligeramente inclinados; cuerpo sans serif limpio.
- Navegacion compacta, precisa y operativa.
- Overlays discretos de pista, vueltas, temperaturas, coordenadas y tiempos.
- En la edición postevento de diciembre de 2026, la portada destaca la foto 6 del álbum y cinco accesos a imágenes (tres en móvil). Las 73 muestras completas están en /fotos. Se mantiene el archivo de ediciones anteriores. La secuencia cinematográfica pasa a activación manual.
- Botones rectangulares de radio bajo, con CTA rojo primario.
- Logo oficial `public/logo-hfc.avif` en el header y aplicaciones de marca sobre vehiculos cuando corresponda.

## Concepto IA aprobado

El usuario aprobo expresamente el mockup generado el 26 de agosto de 2026, con logo oficial en el header y decal sobre el auto. La composicion debe orientar el futuro rediseño del landing sin copiar literalmente plantillas externas.

## Criterios de implementacion

- Mantener la ticketera y la navegacion como producto usable, no convertir la pagina en un poster.
- Preservar legibilidad sobre la fotografia y evitar saturar la interfaz con datos decorativos.
- Mantener visible el inicio del calendario de eventos en el primer viewport.
- Aplicar la identidad visual tambien a ticketera, Mi Pit Lane y entradas, con menor densidad cinematografica.
- No repetir la misma imagen, escena o sujeto protagonista en secciones consecutivas. El hero presenta la accion del evento y el siguiente bloque debe revelar producto, personas, detalle o una perspectiva distinta.

## Hero Racing

- Poster local prioritario: `public/assets/racing/hfc-hero-poster-2560.avif`, con fallback WebP 1920 para que la primera pintura no dependa de red externa.
- Movimiento principal: video de 3,3 segundos generado desde los 28 keyframes originales a ritmo narrativo de 10 keyframes por segundo. El flujo optico completa movimiento a 30 cuadros por segundo dentro de cada toma; despues de los frames 16, 20 y 23 se interrumpe la interpolacion y se usa un shutter fade de 160 ms para cambiar de perspectiva sin dobles exposiciones ni geometria deformada.
- Fallback: el `canvas` de 28 frames permanece disponible si el video falla. En los tres cambios de plano tambien usa shutter fade sobre negro, nunca crossfade entre perspectivas incompatibles.
- En escritorio, hover o foco reproduce la secuencia desde el inicio; salir devuelve el poster. El control permite detenerla o fijar una repeticion completa.
- En movil, la secuencia se activa una vez al entrar al viewport y usa la variante AVIF 1280 con crop `cover` centrado horizontalmente. El auto debe permanecer grande y protagonista.
- La reproduccion solo comienza cuando el navegador informa que la variante de video puede reproducirse de forma continua. Escritorio usa 1920×1080 y movil 1280×720 para limitar transferencia y memoria; el fallback conserva seleccion responsiva de frames.
- `prefers-reduced-motion` conserva solo el poster, oculta los controles y no descarga ningun frame. `Save-Data` evita el autoplay movil y espera una accion explicita.
- El manifiesto web es `public/hero-animation-manifest.json`; los frames versionados se publican en Cloudflare R2 conforme a `ContextIA/R2.md`.

## Editorial Upgrade de experiencia

- Concepto comercial general: `Upgrade de experiencia`.
- Producto: `Pase`. No usar `Pase de Jornada`, `Pase Especial` ni `Pase + Pistones` en la comunicacion publica.
- Variantes: `Pase de 1 Piston`, `Pase de 3 Pistones`, `Pase de 5 Pistones`, `Pase de 7 Pistones` y `Pase de 9 Pistones`.
- Unidad de nivel: `Pistones`. Cada Piston representa una posibilidad registrada en el sorteo, sujeta a las bases oficiales.
- Desde el 23 de noviembre de 2026, la campana destaca `Gana un Automóvil Honda` en la portada y en Pases, con fecha del sorteo y enlace a las bases informativas.
- Beneficio comun confirmado: cada Pase incluye un refresco extra durante la jornada.
- Relacion de producto: la entrada habilita el ingreso; el Pase agrega credencial, experiencias, refresco y Pistones registrados.
- Limite obligatorio: el Pase no reemplaza la entrada. Conservar `NO ES VALIDO COMO ENTRADA` en compra, enrolamiento, correo, Mi Pit Lane y validacion.
- La reformulacion editorial no cambia la naturaleza pagada del producto, la logica de cobro, la elegibilidad ni los controles legales existentes.

## Segunda pasada Racing

- El hero general conserva el Honda blanco en pista y su secuencia de frames al hover.
- El calendario recupera un motor tecnico a la izquierda mediante `public/assets/racing/hfc-calendar-engine-v2.webp`.
- La campaña de Upgrade usa `public/assets/racing/hfc-upgrade-car-cinematic-v4.webp`: recreacion promocional del Honda real, con humo lateral, reflectores fuera de cuadro y tratamiento nocturno racing.
- La imagen del premio es protagonista en portada y en `/pases-especiales`; la credencial aparece despues en `Lo que recibes` y no compite con el automovil.
- Dentro de una pagina no se repite una imagen en secciones consecutivas. Evento, calendario, premio y credencial deben usar escenas o sujetos distintos.
- Las imagenes son referenciales. La pagina de bases informativas separa los hechos confirmados de la ficha del vehiculo y las condiciones del sorteo pendientes de publicacion por la organizacion.
- Proyecto de referencia en [Google Stitch](https://stitch.withgoogle.com/projects/5819539935216841040). Para este lote se reutilizan los componentes Racing y se adopta la separacion entre condiciones confirmadas y pendientes.
