# Solicitudes de reembolso del Sabado Drag Day

- Portal `/compensacion`: enlace individual con token en el fragmento. La API almacena solo SHA-256, con vigencia de 30 dias. Ver el enlace no confirma nada. Confirmar dos veces recupera el mismo folio.
- La elegibilidad se calcula por lineas pagadas del sabado 28/11/2026. Se excluyen Pases, otras fechas, ordenes con reembolso previo y entradas ya modificadas. No se hacen devoluciones por abrir o confirmar una solicitud.
- Backoffice, pestana Reembolsos: distingue solicitada, en revision y reembolsada. La referencia de Mercado Pago se valida contra pago, orden, moneda, modo real, estado aprobado y monto exacto. Tras verificar, la aplicacion intenta una confirmacion por correo y conserva el resultado sin repetir intentos inciertos.
- Ante problemas de recepcion, el folio y estado quedan disponibles en la pagina. La reparacion de MX es independiente. El aviso anterior con opcion de domingo se reemplaza por reembolso, dado que la jornada ya paso.
- Diseno de referencia: [Honda Fest Chile en Stitch](https://stitch.withgoogle.com/projects/5819539935216841040).
