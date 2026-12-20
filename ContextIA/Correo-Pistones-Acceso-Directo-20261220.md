# Recibo de reenvío · Acceso directo al sorteo

- Autorización de Carlos: publicar en producción y reenviar a los 120 titulares, con un piloto previo y sin duplicar. Ventas ejecutó desde el worktree aislado hfc-rf, sin cambios del checkout de desarrollo.
- GitHub `broskul/hondafestchile`: push único a `main`, SHA 71858cbabd0544e37c5db89b7ab9e20b5201f2dd. Vercel Production READY, deployment `dpl_Ax51uSppTQ8q5uemtGgds8ftERSi`, SHA y dominio `www.hondafestchile.cl` comprobados. [CI](https://github.com/broskul/hondafestchile/actions/runs/50660225926) en cola durante el cierre operativo.
- Supabase: coincidieron los 120 titulares y sus 489 boletos; se crearon 120 sesiones acotadas de 30 días con huellas, sin alterar números, compras ni el sorteo.
- Ticketera: primer mensaje conciliado y probado abriendo su enlace desde una sesión de navegador nueva a 390 px. Se vio el número sin formulario. Después se enviaron otros 119, con verificación del alcance y números de cada enlace antes de enviar.
- Enviados: 120 titulares únicos, 489 boletos conciliados, 120 enlaces verificados y 0 avisos de rebote detectados al cierre. No certifica lectura ni ubicación en bandeja. La bitácora conserva solo huellas, sin tokens. No repetir la campaña.
- Corrección operativa local: validar en el JS publicado el endpoint de acceso directo antes de enviar. No se volvió a desplegar por ese ajuste del script manual.
