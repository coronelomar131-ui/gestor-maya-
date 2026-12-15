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

## 8. Checador con varias oficinas

Cada oficina tiene nombre, ubicación, radio, precisión del GPS y su wifi. La que ya estaba configurada es la
**Oficina principal** (se le puede cambiar el nombre) y todos checan ahí mientras no se diga otra cosa. No hay que
volver a configurar nada ni religar teléfonos.

**Cómo reconoce el wifi:** el sistema no ve el nombre de la red. Reconoce el internet por el que sales cuando estás
conectado a ese wifi. Por eso se registra estando ahí, y si el proveedor de internet lo cambia hay que registrarlo de
nuevo (la gente verá "conéctate al wifi de..." aunque ya esté conectada). En la pantalla cada wifi sale con nombre y
si coincide con donde estás; los números quedan plegados en **Detalle técnico**.

**iPhone y VPN.** El iPhone puede esconder por dónde sale a internet y entonces el wifi no se reconoce. En cada
teléfono que vaya a checar:

1. **Configuración** (Ajustes) > **Wi-Fi** > **(i)** de la red del trabajo > apagar **Limitar rastreo de dirección
   IP**. En cada red del trabajo (la de 5G y la de 2G).
2. Si sigue: Configuración > tu nombre > **iCloud** > **Relay privado** > apagar.
3. Apagar cualquier VPN (también la app WARP de Cloudflare).

El checador no deja registrar como wifi de oficina una salida de Relay privado (ni las otras de esos mismos bloques de
Akamai, Cloudflare y Fastly). Si ya había una guardada, la marca en rojo, no la toma en cuenta y se puede quitar. Otras
VPN no se reconocen: antes de registrar, apágalas.

**Probar mi conexión** (botón en Checador, para cualquiera): dice en verde o rojo ubicación, wifi, teléfono y cámara,
con qué hacer. No toma foto ni registra nada. Máximo 5 pruebas cada 10 minutos y 20 al día.

**Computadora fija (opcional).** Si el internet de una oficina cambia seguido: alguien de Dirección, sentado en una
computadora que siempre se queda ahí y conectada a su internet, toca en esa oficina **Esta es la computadora fija de
esta oficina**. Mientras tenga el gestor abierto con la sesión de quien la marcó, revisa cada 20 minutos y reemplaza
solo el wifi que ella puso.

- No cambia nada (y avisa en **Hoy**) si su ubicación no está en la oficina (se le da hasta 100 m extra y precisión
  de ±200 m), si es Relay o VPN conocida, si es el internet de otra oficina o si ya hubo 4 cambios ese día.
- **Dejar de usarla** la desmarca; el wifi que tenía se queda guardado como puesto a mano. Quitar ese wifi también la
  desmarca. Si se borran los datos del navegador hay que marcarla otra vez.
- Riesgo que queda: la ubicación de una computadora se puede falsear con conocimientos; quien use esa computadora con
  la sesión abierta o la tenga muy cerca de la oficina podría cambiar el wifi; si en la oficina se conecta a los datos
  de un celular, tomaría ese internet. No usar una laptop que se va a casa.

En **Hoy**, **Quién intentó y no pudo** dice el motivo y qué hacer. Ahí también sale, por 3 días, cuando alguien marca
o quita una computadora fija, cuando ella cambia el wifi y cuando no pudo (incluido otro aparato que quiso hacerse
pasar por ella).

**Agregar otra oficina** (Checador > Ajustes):

1. **Agregar oficina** y ponerle nombre.
2. Estando físicamente allá, con el teléfono y conectado a **ese wifi** (no con datos): **Usar mi ubicación actual** y
   **Registrar el wifi de esta oficina**. Solo lo puede hacer alguien de Dirección que administre el checador, y
   tiene que estar allá.
3. Ya registrada, en **Oficina de cada quien** marcar a quién le toca (una, varias o **Todas**) y **Guardar ajustes**.
   Si se asigna antes de registrarla, esa persona no puede checar hasta que la oficina tenga lo que se exige.

- Para checar, la ubicación y el wifi (lo que se exija) tienen que ser de **la misma** oficina de esa persona.
- Una oficina a la que le falte la ubicación, o el wifi cuando se exige, no deja checar ahí; Ajustes lo avisa en rojo.
- Si el wifi todavía no se exige, se activa solo cuando todas las oficinas con gente tienen el suyo.
- Una misma dirección de internet no se puede registrar en dos oficinas.
- Al quitar una oficina, quien solo era de ella pasa a la principal. La principal no se quita.
- En **Hoy**, **Reporte** y el Excel se ve en qué oficina checó cada quien.

**Sin candado de wifi (por persona).** Para alguien de confianza a quien no se le pueda pedir el wifi: *Checador >
Ajustes > Sin candado de wifi*, marcar a la persona y **Guardar ajustes**. Se decide por persona, no por tipo de
teléfono ni navegador.

- Se le sigue pidiendo la ubicación, su teléfono y la foto (lo que esté activado). Solo se le quita el wifi.
- Lo que cheque fuera del wifi de su oficina dice **sin wifi** en **Hoy**, **Reporte** y el Excel (solo Dirección).
- En el historial queda quién lo puso o lo quitó. **Probar mi conexión** le dice que no se le pide el wifi.
- No se puede usar si la ubicación no se exige: nadie se queda sin ninguna prueba de dónde checa.

**Nadie se beneficia a sí mismo.** Quien administra el checador no puede corregir, justificar ni agregar sus propios
registros, ni ponerse o quitarse «sin candado de wifi», cambiarse en «quién checa», liberar su teléfono o cambiarse de
oficina. Lo tiene que hacer **otra** persona que administre.

- Si de verdad solo hay una persona que administra, sí puede, y queda marcado como **se lo hizo a sí mismo** en el
  historial, en **Hoy** (7 días), en **Reporte** y en el Excel.
- Cambiarle el rol o dar de baja a la otra persona no cuenta como quedarse solo: sigue en la lista. Si se quita a
  alguien de «Quién administra», durante 62 días nadie puede cambiar lo suyo aunque se quede solo (salvo que haya otra
  persona que administre y lo haga).
- Los ajustes generales sí se pueden cambiar, pero si facilitan checar a quien los cambia (apagar la foto o un candado,
  hora de entrada más tarde, más tolerancia, quitar días laborales, más radio, mover la ubicación, agregar un wifi,
  borrar antes las fotos o quitar a otro administrador) salen marcados en **Hoy**, **Reporte** y **Ajustes**.
- También sale marcado agregar a alguien a «Quién administra», y reactivar con contraseña nueva la cuenta de alguien
  que está en esa lista.
- Esas marcas se guardan 62 días aparte del historial normal y no hay botón para borrarlas. Caben 300: si se llenan,
  ya no se guarda ningún cambio que haya que marcar (no se borran las viejas para hacer lugar).
- Límite: no se puede evitar que alguien con rol Dirección cree otra cuenta de Dirección, la agregue a «Quién
  administra» o entre con la cuenta de otra persona. Revisen de vez en cuando quién está en esa lista.

## 9. Dónde se guarda cada cosa (Firebase)

| Dato | Dónde |
|---|---|
| Lotes de compra, costo unitario e ingresos de venta | colección `compras` (independiente de `ventas`, `notasEntrega` y `productos`) |
| Etapa e historial de una pieza | `etapa` y `seguimiento` en la nota (`notasEntrega`) o venta (`ventas`) |
| Facturas (datos del XML, notas ligadas, pagos, saldo) | colección `facturas` |
| Factura ligada a una nota | `facturaId`, `facturaFolio`, `facturaUUID` en la nota o venta |
| Días de crédito del cliente | `diasCredito` en `clientes` |
| Pedidos a Pepito | colección `buzon_pepito` |

## Maya Check: checador por WhatsApp, niveles de entrada y reportes

**Por WhatsApp (al número de Pepito).** Comandos fijos, sin IA:
- **ENTRADA** o **SALIDA**: Pepito contesta con el enlace al checador (`/?checar=wa`). Se abre con la cuenta de la
  persona y ahí se valida ubicación, wifi, teléfono, NFC y foto, igual que siempre.
- **MI ASISTENCIA**: sus entradas y salidas de los últimos 7 días.
- Al checar le llega su **recibo**: `Entrada registrada 07:57 | Puntual | Folio MC-20261215-AB12`. Si no ha escrito
  a Pepito en 24 horas, el recibo no llega por WhatsApp (sí lo ve en pantalla). El registro vale igual.

**Cómo llegó** (Ajustes → Horario). Con entrada 08:00, tolerancia 15 y retardo grave 40:
hasta 08:00 *puntual*, 08:01–08:15 *en tolerancia*, 08:16–08:40 *retardo*, después *retardo grave*.
«Decirle a cada quien cómo llegó» se puede apagar: entonces solo ve su hora y su folio.

**Reporte.** Atajos *Esta semana / Semana pasada / Este mes / Mes pasado*. Por persona: programados, asistencias,
puntual, tolerancia, retardos, graves, minutos tarde, faltas, justificados, sin salida, % de puntualidad y
**cumple bono (sugerencia)**: puntual o en tolerancia todas sus jornadas, sin retardos ni faltas sin justificar.
No descuenta ni paga nada: Dirección lo autoriza. También va en el Excel.

**Alertas a Dirección por WhatsApp** (con el tick de cada 5 minutos; a quien administra el checador):
- Al acabarse la tolerancia (08:16) y al empezar el retardo grave (08:41): quién no ha registrado entrada y quién
  llegó con retardo. *Sin registro no es falta*: puede tener permiso o comisión.
- Sábado después de las 14:00: resumen de la semana y quién acumula 3 o más retardos (solo aviso, sin sanción).
