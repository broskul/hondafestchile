# Enlace de enrolamiento completado

## Correccion 2026-11-22

- Tras completar una compra se conserva SHA-256 del token en `enrollmentReceiptTokenHash`, nunca el token original. El token de escritura continua consumido y eliminado.
- GET de un token consumido reconoce esa huella solo para orden pagada, cumplida, sin perfil pendiente ni cancelacion y ajena a Japon Fest. Devuelve exclusivamente productos vigentes de esa orden, sin usuario, boleta, sesion de cuenta ni enlaces de edicion. Respuesta privada `no-store`; ningun cobro, correo, emision o escritura durante la consulta.
- POST de perfil mantiene la autorizacion original: una huella de recibo no habilita editar ni reemitir. Reabrir administrativamente el perfil bloquea la vista de recibo hasta completar otra vez; al consumir el token nuevo se sustituye su huella.
- Frontend reutiliza la pantalla existente de productos emitidos; no hay rediseno de interfaz, colores, fuentes, controles o navegacion. El mensaje ya no asegura entrega de correo sin evidencia.
- Compatibilidad para la orden reportada `order_6b10a5ddf7fe0e210c21`: registrar solo la huella del enlace antiguo aportado por Carlos, bajo lock transaccional y guardas de orden pagada/completada/dos entradas validas. No reactivar el token ni crear productos o sesiones. Los demas tokens historicos eliminados no son recuperables sin el enlace aportado y comprobacion administrativa.
- Prueba focal `node scripts/check-enrollment-receipt.cjs`: hash, GET real aislado, token incorrecto/revocado, exclusiones JFC/cancelacion, filtrado de productos anulados y ausencia de datos personales/escrituras/emision. No usa servicios externos ni datos reales.
- Publicacion autorizada por Carlos a `main`, proyecto Vercel hondafestchile, dominio www.hondafestchile.cl. Lote preparado desde main en indice aislado para preservar WIP ajeno. Estado de publicacion y aceptacion final se registra al terminar.
