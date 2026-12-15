# Guía de operación: oficina virtual, seguimiento, facturación y cobranza

Esta guía explica cómo usar los módulos nuevos del gestor (https://gestor-maya.vercel.app) y qué tiene que hacer cada quien.

## 1. Preparación (una sola vez, la hace un admin)

1. **Recargar el gestor** en todas las computadoras y teléfonos (Ctrl+Shift+R en PC; cerrar y abrir en el teléfono).
2. **Dar de alta a quien factura** (por ejemplo Geraldine): *Usuarios → + Nuevo usuario → Rol: "Facturación y cobranza"*.
   Ese rol ve: Resumen, Oficina, Pepito, Seguimiento, Facturación, Cobranza, Notas, Ventas, Clientes y Documentos.
   Si ya tiene cuenta, un admin puede cambiarle el rol en Usuarios.
   Para quien no usa el sistema elige el rol **"Solo checador"**: entra con su cuenta y solo ve el Checador (nada de ventas,
   precios ni clientes). Si ya tenía cuenta, después del cambio debe cerrar sesión y volver a entrar.
3. **Poner los días de crédito de cada cliente**: se piden la primera vez que subes una factura de ese cliente
   (campo "Días de crédito") o en *Cobranza → "Poner días de crédito"* junto al nombre del cliente. 0 = contado.
4. **Apagar el registro abierto en Firebase** (si no se ha hecho): consola de Firebase → Authentication → Settings →
   User actions → desmarcar "Enable create (sign-up)". Las cuentas nuevas se crean desde el gestor.

## 2. El flujo de una pieza

```
Registrada → En preparación → En tránsito → Entregada → Facturada → Pagada
   (venta o nota)      (Seguimiento de piezas)          (Facturación)  (Cobranza)
```

- **Registrada**: al capturar la nota de entrega o la venta, como siempre.
- **En preparación / En tránsito / Entregada**: en *Seguimiento de piezas*, toca la pieza y elige la etapa.
  Puedes poner una nota (guía, quién recibió). Queda la fecha y quién la movió.
- **Facturada**: se pone sola cuando se sube el XML de su factura en *Facturación*.
- **Pagada**: se pone sola cuando la factura queda en saldo cero en *Cobranza*.

## 3. Facturación con CONTPAQi

El gestor **no timbra**: se sigue timbrando en CONTPAQi como siempre. El gestor se entera de cada factura con su XML.

1. Entra a **Facturación → Pendientes de facturar**. Ahí están las notas con importe que no tienen factura,
   agrupadas por cliente (las de $0 sin precio a propósito no aparecen).
2. Selecciona las que vas a facturar y toca **"Copiar datos para CONTPAQi"**: se copian cliente, piezas, siniestros
   e importes para capturarlos en CONTPAQi.
3. **Timbra en CONTPAQi.**
4. **Consigue el XML** de esa factura. CONTPAQi lo genera al timbrar; según cómo esté configurado, queda en la
   carpeta de documentos digitales de la empresa o se manda por correo junto con el PDF. Si no sabes dónde queda,
   pregúntale a quien instaló CONTPAQi la ruta de la carpeta de XML de la empresa.
5. En el gestor toca **"Subir XML de CONTPAQi"** y elige el archivo (puedes subir varios a la vez). El gestor:
   - lee el UUID, serie y folio, fecha, cliente (RFC), conceptos, subtotal, IVA y total;
   - rechaza archivos que no son factura timbrada y facturas que ya se habían subido;
   - **sugiere las notas que cubre**: las que seleccionaste, las que tienen un siniestro que aparece en los conceptos
     o la que cuadra con el total. Revisa la suma ("cuadra" o "diferencia");
   - si la factura es PUE marca "Ya está pagada" (desmárcalo si en realidad es a crédito).
6. Guarda. Las notas quedan **Facturadas** y la factura pasa a **Cobranza** con su vencimiento.

Si cancelas una factura en CONTPAQi, un admin la marca como cancelada en *Facturación → Facturas → ✕*: sus notas
regresan a pendientes y sale de Cobranza.

> **Más adelante (opcional):** que el gestor mande la factura a CONTPAQi y la timbre solo. Eso necesita un programa
> pequeño instalado en la computadora donde corre CONTPAQi (usa el SDK de CONTPAQi Comercial) y confirmar con su
> distribuidor que su licencia lo permite. Se hace cuando esto ya funcione bien.

## 4. Cobranza

- Arriba: **por cobrar**, **vencido** y **vence esta semana**.
- Por cliente: cada factura con saldo, fecha de vencimiento y días de atraso (en rojo si ya venció).
- **Registrar pago**: monto (completo o parcial), fecha, forma y referencia. Con saldo cero la factura queda pagada.
- Si la factura es PPD, recuerda emitir el complemento de pago en CONTPAQi.

## 5. Oficina virtual

*Oficina virtual* es la misma Oficina 3D de tu proyecto en claude.ai (Dirección, Entregas, Taller, Facturación,
Cobranza y Reportes, con Pepito Junior y sus agentes), ahora dentro del gestor y movida con los datos reales:
cuando un área tiene trabajo nuevo, sus agentes se juntan y lo atienden, y el agente de esa área dice "Te necesita".
Toca a un agente para abrir su módulo; en PC arrastra para girar la oficina. Debajo de la escena está el número de
pendientes de cada área:

| Oficina | Qué cuenta | Abre |
|---|---|---|
| Pepito Junior | Pedidos esperando en el buzón | Pepito |
| Entregas | Piezas en preparación o en tránsito | Seguimiento de piezas |
| Facturación | Piezas entregadas que faltan por facturar | Facturación |
| Cobranza | Facturas vencidas (en rojo) o saldo por cobrar | Cobranza |
| Reportes | Notas de hoy y su importe | Reportes (solo admin) |

Cada quien ve solo las áreas de su rol. No necesita cuenta de Claude (el artifact de claude.ai sí la pide).

## 6. Compras y utilidad

El módulo **Compras** es un registro separado, disponible para administración y almacén. No aumenta ni descuenta
existencias del módulo Inventario y tampoco agrega datos a Ventas, notas o facturas.

1. Entra a **Compras → Registrar compra** y captura fecha y proveedor. Agrega todos los artículos que vengan en esa
   compra; para cada uno captura cantidad, precio de compra por pieza y, cuando corresponda, cantidad vendida y precio
   de venta por pieza. Los totales y la utilidad se actualizan mientras escribes.
2. Para corregir una compra después, toca **Editar compra**. Puedes cambiar sus artículos, precios, cantidades y datos
   generales, agregar más artículos o quitar los que ya no correspondan.
3. La utilidad bruta se calcula por artículo como **piezas vendidas × (precio de venta por pieza − precio de compra por
   pieza)**. No incluye gastos
   adicionales, impuestos ni comisiones.

Los indicadores resumen todas las compras guardadas. Las piezas pendientes son solo las de este registro, no una copia
del inventario general. Los registros anteriores de un solo artículo siguen apareciendo y se pueden editar.

Pepito también puede consultar los datos con **“¿Cuánto invertimos en compras y cuál es la utilidad?”** o buscar por
artículo, proveedor y fechas. La herramienta **Consultar compras y utilidad** es de solo lectura y solo está disponible
para los roles de administración y almacén. El agente usa los costos e ingresos capturados en Compras; no toma precios
de Ventas, notas ni Inventario. Los cambios recientes pueden tardar hasta 5 minutos en aparecer en la consulta del agente.
También puede proponer una compra nueva con sus artículos y precios, o eliminar una compra existente. Antes de guardar
o borrar, Pepito presenta los datos y espera tu confirmación; al borrar, el registro queda respaldado en la papelera.

## 7. Pepito

Mientras no haya presupuesto para la API, Pepito contesta por el buzón (*módulo Pepito*): alguien con acceso admin
a Claude lo pone a revisar (por ejemplo `/loop 1m revisa el buzón de Pepito y contesta los pendientes`).
Con el MCP ya puede responder, además de ventas y notas:

- "¿Qué tengo pendiente de facturar de LATAM?" (`pendientes_facturar`)
- "¿Quién nos debe y qué está vencido?" (`cobranza`)

Para guardar algo, Pepito primero dice qué va a guardar y espera confirmación.

## 8. Maya Check (asistencia desde WhatsApp)

Sustituye al checador anterior (se quitó por completo; sus datos se borran desde *Maya Check → Ajustes → Checador
anterior*). Sigue el documento "MAYA CHECK" de Sistemas + Recursos Humanos.

**Cómo funciona para el colaborador**
1. Manda **ENTRADA** (o **SALIDA**) al WhatsApp de Pepito desde su teléfono autorizado.
2. Pepito reconoce el teléfono en el catálogo y le manda un enlace temporal (un solo uso, vence en 2 minutos).
3. Abre el enlace (página segura, sin instalar nada), acepta la ubicación y toca **Validar**.
4. El servidor revisa el GPS contra la geocerca de su sede (o la IP fija del WiFi de la oficina), guarda la hora del
   mensaje y la de validación, y clasifica.
5. Le llega su recibo: `Entrada registrada 07:57 | Puntual | Folio MC-…`. **MI ASISTENCIA** le manda sus últimos 7 días.
Si falla (fuera de sede, GPS impreciso, sin permiso), se le explica la causa y puede reintentar o **mandar a revisión**
con un motivo: nunca se rechaza en automático; Dirección lo aprueba o rechaza en Incidencias.

**App en el teléfono (sin Meta, mientras el número de Pepito esté en prueba)**: no necesitan usuario del gestor.
1. *Empleados* → **Código de alta** junto a la persona (8 letras y números, un solo uso, vence en 72 horas).
2. En su teléfono abre `gestor-maya.vercel.app/checar.html`. iPhone: Safari → Compartir → **Agregar a inicio** y
   ábrela desde el ícono (en iPhone hay que activarla desde el ícono). Android: Chrome → menú ⋮ → **Instalar app**.
3. Escribe el código: el teléfono crea una llave que nunca sale de él y queda ligado a esa persona.
4. Desde entonces: tocar el ícono → **Validar entrada** / **Validar salida**. Misma revisión de GPS o WiFi, recibo en
   pantalla con folio. La hora que cuenta es la del servidor. Si cambia de teléfono, genera otro código (el anterior
   deja de servir) o usa **Quitar**.

**Reglas de entrada** (Ajustes): hasta la hora de entrada, puntual; +1 a +15 min tolerancia; +16 a +40 retardo;
después retardo grave. Horario y días por persona (Empleados). Día no laboral o feriado: se registra como tal.
Sin registro **no es falta**: queda pendiente hasta conciliar (permiso, comisión, vacaciones, falla o falta confirmada).

**Quién hace qué**: el colaborador ve sus registros (Maya Check en el gestor, si tiene cuenta, o MI ASISTENCIA por
WhatsApp); los **encargados** (Ajustes) ven el tablero y crean incidencias; **Dirección** autoriza incidencias,
administra el catálogo, las reglas, la regla de bono y cierra el mes. Todo cambio queda en la Bitácora y ningún
registro original se borra (se anula con motivo).

**Reportes**: Hoy (programados, puntuales, tolerancias, retardos, graves, sin registro; filtros por fecha, área y
persona); Semanal (lunes a sábado, con acumulaciones sin sanción automática) y Mensual (días elegibles, % de
puntualidad, incidencias, salario diario y bono sugerido), con CSV. *Enviar resumen a Dirección* y *Cerrar mes*.
El bono (1 día de sueldo si cumple) solo se sugiere cuando Dirección aprobó la regla; no multa ni descuenta nada.

**Alertas** por WhatsApp a Dirección y encargados: minuto 1 (08:01), fin de tolerancia (08:16), retardo grave
(08:41) según el horario de cada quien, y el resumen del sábado. Salen con el tick de cada 5 minutos (cron-job.org).

**Puesta en marcha (una sola vez)**
1. *Maya Check → Ajustes*: estando en la sede, **Usar mi ubicación actual**, radio 30–50 m. Si la oficina tiene IP
   pública fija y exclusiva, **Usar la IP de esta conexión** (si no, déjalo vacío: con GPS basta). Revisa tolerancia,
   retardo, feriados, alertas y encargados. Aprueba la regla de bono solo cuando Dirección la autorice.
2. *Empleados*: da de alta a cada colaborador con su WhatsApp (10 dígitos), área, puesto, sede, horario, días y sueldo.
3. El número de Pepito debe poder recibir mensajes de todos (en modo de prueba de Meta solo 5 números autorizados).
4. Piloto: 4 colaboradores durante 5 jornadas; compara contra una lista manual y corrige antes de abrirlo a todos.
5. *Ajustes → Checador anterior*: escribe BORRAR para quitar los datos del checador viejo.

## 9. Dónde se guarda cada cosa (Firebase)

| Dato | Dónde |
|---|---|
| Lotes de compra, costo unitario e ingresos de venta | colección `compras` (independiente de `ventas`, `notasEntrega` y `productos`) |
| Etapa e historial de una pieza | `etapa` y `seguimiento` en la nota (`notasEntrega`) o venta (`ventas`) |
| Facturas (datos del XML, notas ligadas, pagos, saldo) | colección `facturas` |
| Factura ligada a una nota | `facturaId`, `facturaFolio`, `facturaUUID` en la nota o venta |
| Días de crédito del cliente | `diasCredito` en `clientes` |
| Pedidos a Pepito | colección `buzon_pepito` |
