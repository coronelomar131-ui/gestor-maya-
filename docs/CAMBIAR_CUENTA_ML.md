# Cambiar la cuenta de Mercado Libre

Solo lo puede hacer **Dirección**. No hay que borrar nada en Firebase ni cambiar nada a mano.

## Antes (con calma, otro día si hace falta)

1. **Revisa de quién es la aplicación de Mercado Libre.** Entra a developers.mercadolibre.com.mx con la cuenta actual y mira
   si ahí aparece la aplicación número **6541042886481524** (es la que usa el gestor, salvo que en Vercel exista `ML_APP_ID`
   con otro número). Si es de la cuenta que vas a dejar y esa cuenta se va a cerrar o bloquear, **detente y pide ayuda**:
   habría que crear otra aplicación y cambiar `ML_APP_ID` y `ML_SECRET_KEY` en Vercel, con la dirección de regreso exacta
   `https://gestor-maya.vercel.app/callback`.
2. La cuenta nueva debe ser la **principal** (no un colaborador u operador) y no tener datos pendientes de validar en
   Mercado Libre.
3. Confirma con Mercado Libre lo que pasa con tus publicaciones y reputación: **no se pasan solas** de una cuenta a otra.

## El día del cambio

Hazlo en la computadora, en el mismo navegador de principio a fin (en el teléfono, la aplicación de Mercado Libre puede
abrirse sola y confundir de cuenta).

1. En el gestor: **Configuración → respaldo**, descarga uno.
2. Módulo **Mercado Libre** → **Importar ventas al gestor**. Revisa en Ventas que ya estén las de la cuenta actual.
3. En el navegador, entra a mercadolibre.com.mx y **cierra la sesión** de la cuenta actual.
4. En el gestor: **Mercado Libre → Conectar ML → Continuar a Mercado Libre**.
5. Entra con la **cuenta nueva** y autoriza. Hazlo sin pausas: el permiso vence en pocos minutos. Si al regresar te pide
   iniciar sesión en el gestor, hazlo en esa misma pantalla.
6. El gestor pregunta **"¿Cambiar de cuenta?"** y muestra la cuenta de antes y la nueva. Si es correcta, toca
   **Sí, cambiar de cuenta**. Si no, toca **No cambiar** y todo sigue igual. Si en lugar de la pregunta sale
   **"Mercado Libre conectado"** con la cuenta de antes, es que Mercado Libre usó la sesión anterior: repite desde el
   paso 3.
7. Ve a **Inventario** y toca el botón **Mercado Libre**. Compara el número de publicaciones con el de Mercado Libre.

## Qué pasa al cambiar

- Las ventas que ya estaban en el gestor **se conservan**.
- Las ventas de la cuenta nueva se importan **desde el momento del cambio** (no las anteriores).
- Las ventas de la cuenta vieja que no se importaron antes del cambio, o que se paguen después, **ya no entran solas**:
  captúralas a mano.
- Las publicaciones que se ven en el gestor se limpian y se llenan con las de la cuenta nueva. No se mezclan.
- Las demás computadoras y teléfonos toman la cuenta nueva solos. Si alguno se ve raro, actualiza la página.

## Después

- Los siguientes días revisa que entren las ventas nuevas.
- Cuando todo esté bien, en la cuenta vieja quita el permiso a la aplicación (en la configuración de la cuenta, apartado
  de aplicaciones autorizadas).
- Si tienes que regresar a la cuenta anterior, repite los pasos entrando con esa cuenta. Sus ventas se importarán desde
  ese momento.

## Si aparece "Mercado Libre está desconectado"

Dirección toca **Reconectar Mercado Libre** y entra con la **misma** cuenta. No pide confirmar cambio y no se borra nada.
