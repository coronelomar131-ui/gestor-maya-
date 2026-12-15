// Herramientas MCP. Cada rol ve solo las de los módulos que puede abrir en la app; admin ve todas.
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const datos = require('./datos');
const escritura = require('./escritura');
const negocio = require('./negocio');
const recepcion = require('./recepcion');
const almacen = require('./almacen');
const catalogo = require('./catalogo');
const piezas = require('../public/diseno/piezas.js');
const ROLES = require('../public/diseno/roles.js');
const buzon = require('./buzon');

// Permisos por área, derivados de los roles del equipo (public/diseno/roles.js, la misma definición que usa la pantalla)
const PERMISOS = require('../public/diseno/roles.js').PERMISOS_MCP;
// El buzón de Pepito lo atiende una cuenta admin; no es un módulo del equipo
const ATIENDE_BUZON = ['admin'];

const LECTURA = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ESCRITURA = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const BORRADO = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const FECHA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD');
const FILTROS = {
  tipo: z.enum(['todas', 'entrega', 'venta']).default('todas').describe('todas = notas de entrega (NE) y de venta (NV); entrega = solo NE; venta = solo NV'),
  cliente: z.string().optional().describe('Parte del nombre del cliente; no importan acentos ni mayúsculas'),
  vendedor: z.string().optional().describe('Parte del nombre del vendedor'),
  desde: FECHA.optional().describe('Primer día incluido (AAAA-MM-DD)'),
  hasta: FECHA.optional().describe('Último día incluido (AAAA-MM-DD)')
};
const ESTATUS_VENTA = ['Pendiente', 'Conseguir', 'En Proceso', 'Entregado', 'Cancelado'];
const PARTIDA = z.object({
  descripcion: z.string().min(1).describe('Pieza o servicio'),
  precio: z.number().min(0).describe('Precio de la partida completa, sin IVA'),
  iva_porcentaje: z.number().min(0).max(100).default(16).describe('IVA en % sobre el precio: 16 por omisión como en la app; 0 si no lleva'),
  ajuste: z.number().min(0).default(0).describe('Descuento en pesos que se resta'),
  siniestro: z.string().optional()
});
// Partida de una venta: el precio es lo que pagó el cliente (IVA incluido, salvo precio_con_iva: false), con proveedor y costo
const PARTIDA_VENTA = PARTIDA.extend({
  precio: z.number().min(0).describe('Precio de la partida completa tal como lo dicen (el IVA se maneja con el campo iva)'),
  proveedor: z.string().optional().describe('A quién se le compró la pieza'),
  costo: z.number().min(0).optional().describe('Costo total de la partida: pieza + guía + paquetería + logística'),
  costo_desglose: z.string().optional().describe('Cómo se forma el costo, p. ej. "pieza 2000 + guía 500 + paquetería 100 + logística 100"')
});
const PRECIO_CON_IVA = z.boolean().optional().describe('Compatibilidad: true = el precio ya trae IVA; false = más IVA. Mejor usa iva');
const opcional = z.string().optional();

const responder = obj => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
const filtrosUsados = a => ({ tipo: a.tipo, cliente: a.cliente || null, vendedor: a.vendedor || null, desde: a.desde || null, hasta: a.hasta || null });

// Si Firebase no contesta, se avisa con un mensaje claro antes de que Vercel corte la función
// (maxDuration de api/mcp.js en vercel.json); si no, Claude solo ve "error de conexión".
const LIMITE_MS = 40000;
function conLimite(promesa) {
  let reloj;
  const limite = new Promise((_, rechazar) => {
    reloj = setTimeout(() => rechazar(new Error('La base de datos de la app (Firebase) tardó más de ' + LIMITE_MS / 1000 +
      ' segundos en responder. Intenta de nuevo en un momento. Si era un alta o un cambio, primero revisa si sí se guardó para no duplicarlo.')), LIMITE_MS);
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(reloj));
}

// Errores del usuario (no existe, faltan datos) regresan como mensaje para Claude, no como falla del servidor
const ejecutar = fn => async a => {
  try {
    return responder(await conLimite(fn(a)));
  } catch (e) {
    if (e instanceof escritura.ErrorUsuario) return { isError: true, content: [{ type: 'text', text: e.message }] };
    throw e;
  }
};

function instrucciones(usuario) {
  const hoy = datos.fechaISO(new Date());
  return [
    'Datos de Maya Autopartes (refaccionaria en la Ciudad de México). Conectado como ' + usuario.nombre + ' (rol: ' + (usuario.rolReal || usuario.rol) + '). Hoy es ' + hoy + '.',
    'Montos en pesos mexicanos (MXN). Fechas AAAA-MM-DD en hora de la Ciudad de México.',
    'Hay dos tipos de nota: nota de entrega (folio NE-123) y nota de venta (folio NV #123). Salvo que se pida un tipo, el historial y el resumen incluyen ambas; no incluyen notas de venta canceladas ni las que se crean solas al guardar una nota de entrega (esa venta ya aparece como su NE).',
    'En cada nota: total = subtotal + iva - ajuste. Los totales del resumen son la suma exacta de las notas. Usa solo montos que vengan de las herramientas; no estimes ni inventes cifras.',
    'En las notas de venta no se guarda cantidad: cantidad y precio_unitario vienen en null y el importe es el precio capturado de la partida.',
    'Compras es un registro independiente de ventas, notas e inventario. Usa resumen_compras para consultar el costo de compra, ingresos registrados y utilidad bruta por artículo; la utilidad es precio de venta por unidad menos costo unitario, multiplicado por unidades vendidas. No afirmes que estos datos actualizan ventas ni existencias.',
    'Si resumen.posibles_duplicados no está vacío, avísale al usuario: podría ser la misma venta capturada como nota de venta y como nota de entrega, y el total la estaría sumando dos veces.',
    'Algunas notas van sin precio a propósito (así las piden algunos clientes): resumen.notas_sin_importe dice cuántas están en $0 (folios en folios_sin_importe). Cuentan como nota pero no suman al total; menciónalo en una línea al dar totales, sin tratarlo como error.',
    'Una venta puede tener tres folios: NV #243 (su número en Ventas), NV-219 (el de Facturas) y F-219 (el de su factura). Si una nota trae otros_folios, son los de la venta ligada; úsalos al responder para que el usuario la reconozca.',
    'Para no agotar el límite diario de lecturas de Firebase, las consultas reutilizan los datos hasta 5 minutos: si alguien acaba de capturar algo en la app y no aparece, espera unos minutos. Lo que se guarda desde aquí aparece al momento.',
    'Las herramientas que crean, cambian o borran guardan directo en la app que usa el negocio. Antes de usarlas, muéstrale al usuario exactamente qué vas a guardar (cliente, artículos, cantidades, precios, IVA y total) y espera su confirmación. Nunca inventes precios ni cantidades: si faltan, pregúntalos. Las altas y bajas de compras también requieren confirmación explícita: presenta proveedor, fecha, artículos, cantidades y costos antes de crear; antes de eliminar, identifica la compra y pide confirmación.',
    usuario.rol === 'admin' && !usuario.rolReal
      ? 'En notas, ventas y cotizaciones no pongas vendedor a menos que la persona diga quién vendió; no uses al usuario conectado como vendedor.'
      : 'Cada integrante registra SUS propias ventas: en notas y ventas el vendedor es siempre quien te habla (se pone solo). Nadie puede registrar una venta que no hizo; si te piden ponerla a nombre de otro, explica que esa persona la registre con su usuario.',
    'Proceso para registrar cliente y vender (no se omite ningún paso): 1) Registrar al cliente con guardar_cliente. Si el cliente es "sin efectos fiscales" (no quiere factura a su nombre), usa sin_efectos_fiscales: true y solo pide su nombre (y teléfono o correo si los dan); no le pidas RFC. Si no, estos datos son obligatorios: nombre completo o razón social, RFC, correo, tipo de persona (física o moral), régimen fiscal, dirección fiscal completa (calle y número, colonia si la hay, alcaldía o municipio, estado y C.P.) y uso de CFDI. Si falta alguno, pídelos todos juntos en un solo mensaje; no inventes ni completes datos fiscales. Los clientes de venta pública (redes) no los necesitan. ' +
      '2) Si en el pedido también viene la venta, después del cliente sigue con la venta con los datos que ya dieron (no preguntes si quiere nota: ya la pidió). Si solo pidieron el cliente, no ofrezcas la nota. 3) Al guardar, da el folio; por WhatsApp el PDF se manda solo.',
    'Notas y ventas, dinámica sencilla: si piden "una nota", usa crear_nota_entrega (también registra la venta); si piden "nota de venta", crear_venta. Con lo que venga en el mensaje arma la propuesta de una vez. ' +
      'IVA, la regla de siempre: "más IVA" → se suma el 16 % (con_iva true en la nota, iva "mas_iva" en la venta); "sin IVA" o si no dicen nada → el precio queda tal cual, sin sumar nada; solo si dicen que el precio ya trae IVA → iva "incluido". ' +
      'En el mismo mensaje del resumen, en UNA línea, pregunta lo que no dijeron de esto: ¿contado o crédito (7 o 14 días)?, ¿proveedor y costo? (opcional, es para la utilidad y las comisiones). No es obligatorio: si contestan, vuelve a proponer con eso; si dicen SÍ, se guarda de contado y sin costo. ' +
      'Crédito: solo de 7 o 14 días; si el cliente no tenía, se le asigna al guardar, sin trabas. Si la apartaron o dejaron anticipo, va en anticipo (la nota dice cuánto resta); en el resumen pon anticipo y resta. Costo total = pieza + guía + paquetería + logística: si dan las partes, súmalas y pon el desglose. ' +
      'Resumen compacto: cliente, una línea por pieza (pieza · siniestro · precio) y una línea con el total y el IVA. Si te corrigen, vuelve a proponer con el dato bueno. Para comisiones o "cuánto dejó" usa utilidad_comisiones; si una venta quedó sin costo, se completa con corregir_venta.',
    'Pagos de clientes: si te mandan la foto o el PDF de una transferencia, lee monto, fecha, referencia y quién pagó; busca su factura con cobranza y propón registrar_pago. Si el monto cubre varias facturas, propón una por una y dilo. Nunca inventes ni redondees el monto.',
    'Cuando un cliente acepta una cotización ("ya se vendió la COT-45"), no captures de nuevo: usa convertir_cotizacion pidiendo solo el proveedor y el costo de cada pieza que falten (contado por omisión).',
    'Asistencia del equipo (Maya Check, el checador): para "quién llegó tarde", "quién falta", "a qué hora llegó X" o los retardos de la semana o del mes usa asistencia (solo Dirección y encargados). Di la hora en 12 horas. Sin registro NO es falta: puede tener permiso o comisión; falta solo si está confirmada. No inventes horas.',
    'Para cotizar o saber "en cuánto nos salió" una pieza usa historial_costos. Para comisiones usa comisiones (la utilidad es la base); el porcentaje lo define Dirección.',
    'Reportes en PDF: por WhatsApp sí se puede; usa mandar_pdf tipo reporte con agrupar_por (cliente, vendedor, dia, mes o articulo) y los filtros que pidan. En el chat del gestor da la tabla y di en una línea que por WhatsApp te lo mando en PDF.',
    'Si piden el estado de cuenta de un cliente usa estado_cuenta; trae un texto listo para mandarle. Por WhatsApp puedes mandarlo en PDF con mandar_pdf tipo estado_cuenta.',
    'Si alguien se equivocó en una venta ya guardada ("me equivoqué", "era 4,000", "el costo era otro", "quita la facia"), no hagas otra venta: busca la venta con buscar_ventas, di cómo está, y usa corregir_venta solo con lo que cambia; muestra antes → después (total y utilidad) y espera el SÍ. ' +
      'Si la corrección también quedó mal, corregir_venta con deshacer_ultima: true la regresa a como estaba. Si la venta ya está facturada y quien habla no es Facturación ni Dirección, explica que se lo pida a Facturación.',
    'Para cambiar o borrar algo, primero búscalo para tener su id. Borrar es definitivo en la app (queda una copia en la colección "papelera" de Firebase); pide confirmación explícita.'
  ].concat(recepcion.puede(usuario) ? [
    'Almacén (aquí eres "Nenuquito"): cuando llega una pieza se usa recibir_pieza (no guardar_producto). Obligatorio: tipo de pieza, marca, modelo, año, color, estado A/B/C (A la mejor, C la más dañada) y el lado si el tipo lo lleva. ' +
      'Marca y años: pon solo lo que dijo la persona; si faltan, llama igual con tipo y modelo: el sistema los completa únicamente con el catálogo validado o dice qué preguntar. Nunca inventes años. Pregunta todo lo que falte en UN solo mensaje. ' +
      'El estado nunca se inventa ni se deduce de una foto. Lo que se ve en la foto (tipo, lado, color y, solo si se ve clarísimo, marca y modelo) se manda en de_foto y se confirma; los años salen solo del catálogo validado o de lo que escriba la persona (o, si la herramienta ofrece "según tus piezas anteriores", solo si la persona dice que sí). ' +
      'El SKU (MAY-00000487) lo pone el sistema al guardar y nunca cambia; cada unidad física lleva el suyo. Camino: Recibida, Etiquetada, Fotos listas, Validada, Publicada, Reservada, Salida confirmada (marcar_pieza, reservar_pieza, confirmar_salida). ' +
      'Publicar en Mercado Libre se hace a mano; ligar_publicacion solo guarda a cuál corresponde. Entradas del día y pendientes: entradas_almacen.'
  ] : []).join('\n');
}

function crearServidor(usuario) {
  // "Solo checador": un servidor vacío, sin herramientas ni datos del negocio
  if (ROLES.soloChecador(usuario.rolReal || usuario.rol)) {
    return new McpServer({ name: 'maya-autopartes', title: 'Maya Autopartes', version: '2.4.0' }, { instructions: 'Esta cuenta es solo para el Checador: no tiene herramientas ni datos de Maya Autopartes.' });
  }
  const puede = area => (PERMISOS[area] || []).includes(usuario.rol);
  const servidor = new McpServer({ name: 'maya-autopartes', title: 'Maya Autopartes', version: '2.4.0' }, { instructions: instrucciones(usuario) });

  // ── Consultas ──
  // Envíos por paquetería: también para el rol de entregas (no ve precios)
  // Maya Check (checador): consulta para Dirección y encargados (el permiso lo revisa mcp/checador.js)
  servidor.registerTool('asistencia', {
    title: 'Asistencia (Maya Check)',
    description: 'Asistencia del equipo registrada en Maya Check. Sin fechas de periodo: el tablero de un día (por omisión hoy): quién llegó puntual, en tolerancia, con retardo o retardo grave, ' +
      'quién no tiene registro, en revisión, justificado, y sus salidas. Con desde/hasta: resumen por persona del periodo (asistencias, retardos, minutos de retraso, faltas confirmadas, sin registro, % de puntualidad). Solo Dirección y encargados.',
    inputSchema: {
      fecha: FECHA.optional().describe('Día del tablero (por omisión hoy)'),
      desde: FECHA.optional().describe('Inicio de un periodo para el resumen por persona'),
      hasta: FECHA.optional().describe('Fin del periodo (por omisión hoy)'),
      persona: z.string().optional().describe('Filtrar por nombre (parte del nombre)')
    },
    annotations: LECTURA
  }, ejecutar(async a => {
    const mc = require('./checador');
    const SIT = { puntual: 'puntual', tolerancia: 'en tolerancia', retardo: 'retardo', grave: 'retardo grave', no_laboral: 'día no laboral', revision: 'en revisión (falta que Dirección la apruebe)', justificado: 'justificado (permiso, vacaciones…)', falta: 'falta confirmada', por_llegar: 'todavía no es su hora', sin_registro: 'sin registro (no es falta hasta conciliar)', descanso: 'descanso' };
    const coincide = n => !a.persona || datos.norm(n).includes(datos.norm(a.persona));
    try {
      if (a.desde) {
        const r = await mc.reporte(usuario, { desde: a.desde, hasta: a.hasta });
        return { periodo: { desde: r.desde, hasta: r.hasta }, personas: r.personas.filter(p => coincide(p.nombre)).map(p => ({ nombre: p.nombre, area: p.area, dias_programados: p.programados, asistencias: p.asistencias,
          puntual: p.puntual, tolerancia: p.tolerancia, retardos: p.retardo, retardos_graves: p.grave, minutos_de_retraso: p.minutosRetraso, justificados: p.justificados, faltas_confirmadas: p.faltas, sin_registro: p.sinRegistro,
          en_revision: p.revision, puntualidad_porcentaje: p.puntualidad, acumula_3_o_mas_retardos: p.acumula })) };
      }
      const t = await mc.tablero(usuario, { fecha: a.fecha });
      return { fecha: t.fecha, conteo: t.conteo, incidencias_pendientes: t.pendientes, personas: t.filas.filter(x => coincide(x.nombre)).map(x => ({ nombre: x.nombre, area: x.area, horario: mc.h12(x.horario),
        situacion: SIT[x.situacion] || x.situacion, entrada: x.entrada ? mc.h12(x.entrada.hora) : null, minutos_tarde: x.entrada ? x.entrada.tarde : null, salida: x.salida ? mc.h12(x.salida.hora) : null,
        como_valido: x.entrada ? x.entrada.metodo : null, folio: x.entrada ? x.entrada.folio : null, incidencias: x.incidencias.map(i => i.tipo + ' (' + i.estado + ')') })) };
    } catch (e) {
      if (e.status) throw new escritura.ErrorUsuario(e.message);
      throw e;
    }
  }));

  if (puede('envios')) {
    servidor.registerTool('envios_seguimiento', {
      title: 'Envíos por paquetería',
      description: 'Semáforo de paquetería: las notas que van por paquetería (Paquete Express, Skydrops, Mercado Envíos…) con su guía, su paso (almacen → recoleccion → transito → entregado, o incidencia / cancelado) y su color (verde a tiempo, amarillo tardado, rojo atorado o incidencia), ' +
        'y sus alertas: falta la guía, o lleva 3 días sin cambio. Conteos por paquetería. Úsala para "¿qué envíos faltan?", "¿qué guía tiene la NE-245?".',
      inputSchema: { estatus: z.enum(['almacen', 'recoleccion', 'transito', 'entregado', 'incidencia', 'cancelado']).optional(), paqueteria: z.string().optional() },
      annotations: LECTURA
    }, ejecutar(a => require('./envios').tablero(Date.now(), a)));

    servidor.registerTool('guardar_guia', {
      title: 'Guía de envío de una nota',
      description: 'Registra o actualiza el envío de una nota: tipo (local/nacional), paquetería, número de guía y estatus. ' +
        'Pasos: almacen (empacando o esperando paquetería; la pieza pasa a En preparación), recoleccion (la paquetería ya lo recogió) y transito (en camino) la pasan a En tránsito, entregado la marca Entregada y avisa al vendedor; incidencia necesita observaciones (retenido, dirección incorrecta, dañado, devuelto). Identifica la nota por folio (NE-245, NV #71).',
      inputSchema: {
        folio: z.string(), tipo: z.enum(['local', 'nacional']).optional(),
        paqueteria: z.string().optional().describe('Paquete Express, Skydrops, Mercado Envíos, Estafeta, DHL, FedEx u otra'),
        guia: z.string().optional(), estatus: z.enum(['almacen', 'recoleccion', 'transito', 'entregado', 'incidencia', 'cancelado']).optional(),
        observaciones: z.string().optional()
      },
      annotations: ESCRITURA
    }, ejecutar(async a => { try { return await require('./envios').guardarGuia(usuario, a); } catch (e) { throw new escritura.ErrorUsuario(e.message); } }));
  }

  if (puede('notas')) {
    servidor.registerTool('seguimiento_facturacion', {
      title: 'Seguimiento de facturación (Geraldine Bot)',
      description: 'Cada nota pendiente de facturar con su estado según los días para facturar de su cliente (6 por defecto): ' +
        'vencida (se pasó del plazo), lista (hoy se cumple), por_vencer (mañana), espera, en_entrega y sin_movimiento (10 días sin cambios: posible cancelación). ' +
        'Trae conteos y totales por cliente y por vendedor. Úsala para "¿qué falta facturar?", "¿qué venció?", "¿qué siniestros no se han movido?".',
      inputSchema: {
        estado: z.enum(['vencida', 'lista', 'por_vencer', 'espera', 'en_entrega', 'sin_movimiento']).optional(),
        cliente: z.string().optional().describe('Parte del nombre del cliente'),
        vendedor: z.string().optional().describe('Parte del nombre del vendedor')
      },
      annotations: LECTURA
    }, ejecutar(a => require('./facturacion').tablero(Date.now(), a)));

    servidor.registerTool('cancelar_nota', {
      title: 'Cancelar nota (con motivo)',
      description: 'Marca una nota de entrega o de venta como cancelada: ya no se facturará. El motivo es obligatorio: taller_no_acepto, reparada, ' +
        'siniestro_cancelado (pago de daños), cambio_pieza u otra (con detalle). Identifícala por folio (NE-245, NV #71) o por la clave que da seguimiento_facturacion. ' +
        'Pide confirmación antes: es la persona quien decide cancelar.',
      inputSchema: {
        folio: z.string().optional(), clave: z.string().optional(),
        motivo: z.enum(['taller_no_acepto', 'reparada', 'siniestro_cancelado', 'cambio_pieza', 'otra']),
        detalle: z.string().optional().describe('Qué pasó, con tus palabras')
      },
      annotations: ESCRITURA
    }, ejecutar(async a => { try { return await require('./facturacion').cancelarNota(usuario, a); } catch (e) { throw new escritura.ErrorUsuario(e.message); } }));

    servidor.registerTool('historial_notas', {
      title: 'Historial de notas',
      description: 'Notas de entrega y de venta con sus artículos, precios y totales, igual que el historial de la app. ' +
        'Úsala para saber qué se vendió, a quién y cuándo. Las notas vienen de la más reciente a la más antigua; el resumen siempre cubre todas las que cumplen los filtros aunque solo se muestren "limite".',
      inputSchema: Object.assign({}, FILTROS, {
        incluir_articulos: z.boolean().default(true).describe('Incluir el detalle de artículos de cada nota'),
        limite: z.number().int().min(1).max(200).default(50).describe('Máximo de notas a mostrar')
      }),
      annotations: LECTURA
    }, ejecutar(async a => {
      const lista = datos.filtrar(await datos.cargarRegistros(), a);
      return {
        filtros: filtrosUsados(a),
        resumen: datos.resumen(lista),
        mostrando: Math.min(a.limite, lista.length),
        notas: lista.slice(0, a.limite).map(x => datos.notaJSON(x, a.incluir_articulos))
      };
    }));

    servidor.registerTool('ver_nota', {
      title: 'Ver una nota',
      description: 'Detalle completo de una nota por su folio: "NE-203", "NV #350", el folio de Facturas "NV-219", el de factura "F-219" o solo "203". ' +
        'Una venta creada desde una nota de entrega se muestra como esa NE, con los folios de la venta en otros_folios.',
      inputSchema: { folio: z.string().min(1).describe('Folio o número de la nota') },
      annotations: LECTURA
    }, ejecutar(async ({ folio }) => {
      const encontradas = datos.buscarFolio(await datos.cargarRegistros(), folio);
      if (!encontradas.length) {
        return { encontrada: false, mensaje: 'No hay ninguna nota con el folio ' + folio + ' en el historial. Si es una venta cancelada, búscala con buscar_ventas.' };
      }
      return { encontradas: encontradas.length, notas: encontradas.slice(0, 5).map(x => datos.notaJSON(x, true)) };
    }));

    servidor.registerTool('resumen_ventas', {
      title: 'Resumen de ventas',
      description: 'Totales agrupados por cliente, vendedor, día, mes o artículo, sumando las notas que cumplen los filtros. ' +
        'Úsala para rankings, comparativos y "cuánto se vendió".',
      inputSchema: Object.assign({}, FILTROS, {
        agrupar_por: z.enum(['cliente', 'vendedor', 'dia', 'mes', 'articulo']).default('cliente'),
        limite: z.number().int().min(1).max(400).default(50).describe('Máximo de grupos a mostrar')
      }),
      annotations: LECTURA
    }, ejecutar(async a => {
      const lista = datos.filtrar(await datos.cargarRegistros(), a);
      const grupos = datos.agrupar(lista, a.agrupar_por);
      return { filtros: filtrosUsados(a), resumen: datos.resumen(lista), agrupado_por: a.agrupar_por, total_grupos: grupos.length, grupos: grupos.slice(0, a.limite) };
    }));
  }

  if (puede('ventas')) {
    servidor.registerTool('utilidad_comisiones', {
      title: 'Utilidad por vendedor (comisiones)',
      description: 'Utilidad de las ventas por vendedor en un periodo: venta sin IVA, costo total (pieza + guía + paquetería + logística), utilidad y %. ' +
        'Es la base para calcular comisiones. Avisa de las ventas que no tienen costo capturado. Quien no es Dirección ni Facturación solo ve las suyas.',
      inputSchema: {
        desde: FECHA.optional().describe('Primer día incluido (AAAA-MM-DD)'),
        hasta: FECHA.optional().describe('Último día incluido (AAAA-MM-DD)'),
        vendedor: z.string().optional().describe('Parte del nombre del vendedor')
      },
      annotations: LECTURA
    }, ejecutar(a => {
      const rol = usuario.rolReal || usuario.rol;
      const veTodo = ['admin', 'facturacion'].includes(rol);
      const propio = String(usuario.nombre || usuario.email || '').split(/[\s@]/)[0];
      return datos.utilidad(veTodo ? a : Object.assign({}, a, { vendedor: propio }));
    }));

    servidor.registerTool('buscar_ventas', {
      title: 'Buscar ventas',
      description: 'Ventas (notas de venta) como están en el módulo Ventas, incluidas las canceladas y las creadas desde una nota de entrega, ' +
        'con su estatus y datos de factura. Úsala para dar seguimiento, facturación o para cambiar el estatus de una venta.',
      inputSchema: {
        texto: z.string().optional().describe('Folio (NV o la NE de la que salió), cliente, vendedor, siniestro o pieza'),
        estatus: z.enum(ESTATUS_VENTA).optional(),
        con_factura: z.boolean().optional().describe('true = solo facturadas; false = solo sin factura'),
        desde: FECHA.optional(),
        hasta: FECHA.optional(),
        incluir_articulos: z.boolean().default(false),
        limite: z.number().int().min(1).max(200).default(30)
      },
      annotations: LECTURA
    }, ejecutar(a => datos.ventas(a, a.limite)));
  }

  if (puede('clientes')) {
    servidor.registerTool('buscar_clientes', {
      title: 'Buscar clientes',
      description: 'Clientes registrados en la app: nombre, RFC, teléfono, correo y dirección. Busca por nombre, RFC, código, correo o teléfono.',
      inputSchema: {
        texto: z.string().optional().describe('Texto a buscar; vacío lista todos'),
        limite: z.number().int().min(1).max(100).default(20)
      },
      annotations: LECTURA
    }, ejecutar(({ texto, limite }) => datos.clientes(texto, limite)));
  }

  if (puede('inventario_consulta')) {
    servidor.registerTool('buscar_productos', {
      title: 'Buscar en inventario',
      description: 'Productos del inventario con precio y existencias. Busca por código, descripción, marca o compatibilidad; ' +
        'con solo_bajo_stock muestra lo que está en su mínimo o debajo, empezando por lo más urgente.',
      inputSchema: {
        texto: z.string().optional().describe('Texto a buscar; vacío lista todos'),
        solo_bajo_stock: z.boolean().default(false),
        limite: z.number().int().min(1).max(200).default(50)
      },
      annotations: LECTURA
    }, ejecutar(({ texto, solo_bajo_stock, limite }) => datos.productos(texto, solo_bajo_stock, limite)));
  }

  if (puede('inventario_consulta')) {
    servidor.registerTool('ver_pieza', {
      title: 'Ver pieza por SKU',
      description: 'Una pieza recibida, por su SKU ("MAY-00000487", "may 487", un SKU anterior como "PUE-00123", solo el número o el enlace de su QR): descripción, estado, etapa, disponibilidad, reserva, ubicación, precio, existencias, fotos e historial.',
      inputSchema: { sku: z.string().min(1) },
      annotations: LECTURA
    }, ejecutar(a => recepcion.verPieza(a)));

    servidor.registerTool('entradas_almacen', {
      title: 'Entradas y pendientes del almacén',
      description: 'Entradas del día (o de una fecha) y pendientes: vista = hoy, pendientes (resumen de lo que falta), etiquetar, fotografiar, validar, publicar, publicadas, reservadas, salidas (del día) o alertas (incidencias y devoluciones).',
      inputSchema: { vista: z.enum(['hoy', 'pendientes'].concat(Object.keys(almacen.VISTAS))).optional(), fecha: FECHA.optional().describe('Solo para hoy y salidas: AAAA-MM-DD') },
      annotations: LECTURA
    }, ejecutar(a => almacen.entradas(usuario, a)));

    servidor.registerTool('consultar_catalogo', {
      title: 'Catálogo de vehículos',
      description: 'Catálogo maestro de carros: marca, modelo, generación, alias y años. Solo las entradas validadas son datos ciertos; las demás están propuestas y no se usan como dato.',
      inputSchema: { texto: z.string().optional().describe('Modelo, generación o alias; vacío lista todo') },
      annotations: LECTURA
    }, ejecutar(a => catalogo.consultar(a.texto)));
  }

  // Recibir piezas es solo de quien tiene Inventario en su propio rol (no se presta "fuera de rol")
  if (recepcion.puede(usuario)) {
    const FOTOS = z.array(z.string()).max(30).optional().describe('Ids de las fotos pendientes (como f1a2b3c4d, las da el sistema) que son DE ESTA pieza. Nunca fotos de notas, listas, facturas ni de otra pieza');
    const MAS = z.boolean().optional().describe('true si la persona pidió además otra cosa que se hará después de esta');
    servidor.registerTool('recibir_pieza', {
      title: 'Recibir pieza',
      description: 'Da de entrada una pieza usada: le asigna su SKU, la guarda en el inventario con sus fotos y deja su etiqueta en "Etiquetas pendientes". Obligatorio: tipo, marca, modelo, año, color, estado A/B/C y lado (si el tipo lo lleva). Marca y año pueden ir vacíos: se completan solo con el catálogo validado, y si no se puede, la herramienta dice qué preguntar. ' +
        'Tipos (usa el código): ' + piezas.TIPOS.map(t => t.prefijo + ' ' + t.nombre + (t.lados === 'cuatro' ? ' [delantero/trasero e izquierdo/derecho]' : t.lados === 'izqder' ? ' [izquierdo/derecho/par]' : t.lados === 'delatras' ? ' [delantero/trasero]' : '')).join(', ') + '. ' +
        'Colores: ' + piezas.COLORES.join(', ') + '.',
      inputSchema: {
        tipo: z.string().optional().describe('Código del tipo, p. ej. PUE. OTR si no está en la lista'),
        nombre_otra: z.string().optional().describe('Solo con OTR: cómo se llama la pieza'),
        lado: z.string().optional().describe('Si el tipo lo lleva, p. ej. "Delantero izquierdo". En moldura, tolva, interior o suspensión puede ser "Sin lado"'),
        marca: z.string().optional(), modelo: z.string().optional(), generacion: z.string().optional().describe('Versión o generación solo si la dicen, p. ej. NG'),
        anio: z.string().optional().describe('SOLO si la persona lo dijo: un año (2018 o 18) o un rango (2011 al 2016, 11 al 16)'),
        color: z.string().optional(),
        color_de_foto: z.boolean().optional().describe('true si el color lo viste en la foto y la persona no lo dijo'),
        de_foto: z.array(z.enum(['tipo', 'lado', 'color', 'marca', 'modelo'])).optional().describe('Campos que NO dijo la persona y tú sugieres por lo que ves en la foto (quedan marcados como sugeridos por IA y la persona los confirma). Nunca años ni estado'),
        cantidad: z.number().int().min(1).max(recepcion.MAX_UNIDADES).optional().describe('Unidades físicas iguales: cada una recibe su SKU'),
        confirmar_repetida: z.boolean().optional().describe('true solo si la persona confirmó que es otra unidad aunque se parezca a una recién capturada'),
        anio_de_catalogo: z.boolean().optional().describe('Lo pone el sistema; no lo llenes'),
        anio_de_memoria: z.boolean().optional().describe('true SOLO si la herramienta ofreció "Según tus piezas anteriores de este modelo: …", se lo preguntaste a la persona y dijo que sí; en anio va ese mismo año'),
        marca_sugerida: z.boolean().optional().describe('Lo pone el sistema; no lo llenes'),
        estado: z.string().optional().describe('A, B o C, SOLO como lo dijo la persona; nunca lo supongas'),
        ubicacion: z.string().optional().describe('Solo si la dicen'),
        detalle: z.string().optional().describe('Daños o notas que diga la persona'),
        fotos: FOTOS, hay_mas_pendiente: MAS,
        id_recepcion: z.string().optional().describe('Lo pone el sistema; no lo llenes')
      },
      annotations: ESCRITURA
    }, ejecutar(a => recepcion.recibirPieza(usuario, a)));

    servidor.registerTool('agregar_fotos_pieza', {
      title: 'Agregar fotos a una pieza',
      description: 'Agrega a una pieza que ya existe (por su SKU) fotos que la persona mandó por WhatsApp. Máximo ' + recepcion.MAX_FOTOS + ' por pieza.',
      inputSchema: { sku: z.string().min(1), fotos: FOTOS, hay_mas_pendiente: MAS },
      annotations: ESCRITURA
    }, ejecutar(a => recepcion.agregarFotos(usuario, a)));

    const MOTIVO = z.string().optional().describe('Obligatorio en incidencia, devolución y correcciones');
    const DESDE = z.string().optional().describe('Lo pone el sistema; no lo llenes');
    servidor.registerTool('marcar_pieza', {
      title: 'Cambiar etapa de una pieza',
      description: 'Cambia la etapa de una pieza por su SKU: ' + piezas.ETAPAS.concat(piezas.APARTE).map(e => e.clave).join(', ') + '. Avanzar es directo (publicada exige validada; reservada y salida exigen etiquetada o más). ' +
        'Fotos listas exige estar etiquetada, tener fotos y evidencia del SKU; validada la hace Dirección o Facturación. Incidencia y devuelta llevan motivo. Regresar, saltarse la validación o salir de incidencia/devuelta solo lo hace Dirección con motivo. Solo es el registro del gestor; no publica nada en Mercado Libre.',
      inputSchema: { sku: z.string().min(1), etapa: z.enum(piezas.ETAPAS.concat(piezas.APARTE).map(e => e.clave)), motivo: MOTIVO,
        evidencia_sku: z.boolean().optional().describe('Con fotos_listas: true SOLO si la persona dice que las fotos finales muestran el SKU'), orden: z.string().optional().describe('Con reservada: número de orden o pedido'), desde: DESDE, hay_mas_pendiente: MAS },
      annotations: ESCRITURA
    }, ejecutar(a => recepcion.marcarPieza(usuario, a)));

    servidor.registerTool('reservar_pieza', {
      title: 'Reservar pieza',
      description: 'Aparta una pieza (por su SKU) para una venta u orden, para que no se venda otra vez. La existencia sigue en 1 hasta confirmar la salida.',
      inputSchema: { sku: z.string().min(1), orden: z.string().optional().describe('Número de orden, nota o cliente'), motivo: MOTIVO, desde: DESDE, hay_mas_pendiente: MAS },
      annotations: ESCRITURA
    }, ejecutar(a => almacen.reservar(usuario, a)));

    servidor.registerTool('confirmar_salida', {
      title: 'Confirmar salida física',
      description: 'La pieza ya salió del almacén (p. ej. al escanear su etiqueta): queda en "Salida confirmada" y su existencia en 0.',
      inputSchema: { sku: z.string().min(1).describe('SKU o enlace del QR de la etiqueta'), motivo: MOTIVO, desde: DESDE, hay_mas_pendiente: MAS },
      annotations: ESCRITURA
    }, ejecutar(a => almacen.confirmarSalida(usuario, a)));

    servidor.registerTool('ligar_publicacion', {
      title: 'Ligar publicación de Mercado Libre',
      description: 'Guarda en el gestor a qué publicación de Mercado Libre (y variación) corresponde un SKU, para que las órdenes aparten la pieza. No publica ni cambia nada en Mercado Libre.',
      inputSchema: { sku: z.string().min(1), publicacion: z.string().min(1).describe('MLM123456789 o el enlace de la publicación'), variacion: z.string().optional(), hay_mas_pendiente: MAS },
      annotations: ESCRITURA
    }, ejecutar(a => almacen.ligarPublicacion(usuario, a)));

    servidor.registerTool('proponer_vehiculo', {
      title: 'Proponer carro al catálogo',
      description: 'Propone una entrada al catálogo de vehículos (queda SIN validar hasta que Dirección la revise). Solo con datos que dijo la persona.',
      inputSchema: { marca: z.string().optional(), modelo: z.string().optional(), generacion: z.string().optional(), alias: z.array(z.string()).max(10).optional(),
        anios: z.string().optional().describe('Rango, p. ej. 2020 al 2025'), notas: z.string().optional(), hay_mas_pendiente: MAS },
      annotations: ESCRITURA
    }, ejecutar(a => recepcion.proponerVehiculo(usuario, a)));
  }

  if (puede('inventario')) {
    servidor.registerTool('buscar_productos_ml', {
      title: 'Publicaciones de Mercado Libre',
      description: 'Publicaciones de Mercado Libre con precio, piezas disponibles, estatus y link, según la última sincronización de la app ' +
        '(Inventario → Sincronizar ML); no consulta Mercado Libre en vivo, así que di la fecha de ultima_sincronizacion al responder. Busca por título o id (MLM...).',
      inputSchema: {
        texto: z.string().optional().describe('Parte del título o id de la publicación; vacío lista todas'),
        estatus: z.enum(['active', 'paused', 'closed', 'under_review', 'inactive']).optional().describe('active = activa, paused = pausada, closed = finalizada'),
        solo_sin_existencias: z.boolean().default(false).describe('Solo publicaciones con 0 piezas disponibles'),
        limite: z.number().int().min(1).max(200).default(50)
      },
      annotations: LECTURA
    }, ejecutar(a => datos.productosML(a, a.limite)));
  }

  if (puede('facturas')) {
    servidor.registerTool('pendientes_facturar', {
      title: 'Pendientes de facturar',
      description: 'Notas de entrega y de venta con importe que todavía no tienen factura, agrupadas por cliente (bandeja de Facturación de la app). ' +
        'Las facturas se timbran en CONTPAQi; aquí no se timbra nada.',
      inputSchema: { cliente: z.string().optional().describe('Parte del nombre del cliente') },
      annotations: LECTURA
    }, ejecutar(a => datos.pendientesFacturar(a)));

    servidor.registerTool('cobranza', {
      title: 'Cobranza: saldos por cobrar',
      description: 'Facturas con saldo pendiente, su vencimiento y días de atraso (módulo Cobranza de la app), de la más atrasada a la más reciente.',
      inputSchema: {
        cliente: z.string().optional().describe('Parte del nombre del cliente'),
        solo_vencidas: z.boolean().default(false),
        limite: z.number().int().min(1).max(200).default(50)
      },
      annotations: LECTURA
    }, ejecutar(a => datos.cobranza(a)));
  }

  if (puede('compras')) {
    servidor.registerTool('resumen_compras', {
      title: 'Consultar compras y utilidad',
      description: 'Consulta compras independientes de Ventas, notas e Inventario. Calcula costo total, ingresos por unidades vendidas y utilidad bruta por artículo, con filtros opcionales por artículo, proveedor y fechas. No modifica datos. Los cambios recientes pueden tardar hasta 5 minutos en aparecer.',
      inputSchema: {
        texto: z.string().optional().describe('Parte del nombre de un artículo; también encuentra el proveedor o las notas de la compra'),
        proveedor: z.string().optional().describe('Parte del nombre del proveedor'),
        desde: FECHA.optional().describe('Primer día incluido (AAAA-MM-DD)'),
        hasta: FECHA.optional().describe('Último día incluido (AAAA-MM-DD)'),
        limite: z.number().int().min(1).max(100).default(30).describe('Máximo de compras a mostrar; el resumen considera todas las coincidencias')
      },
      annotations: LECTURA
    }, ejecutar(a => datos.compras(a)));

    servidor.registerTool('crear_compra', {
      title: 'Registrar compra',
      description: 'Registra una compra independiente de Ventas, notas e Inventario. Puede incluir varios artículos, cada uno con cantidad y costo unitario, y opcionalmente piezas vendidas y su precio de venta por pieza. Antes de proponerla, confirma con la persona todos los artículos, cantidades, costos, fecha y proveedor. Nunca inventes datos.',
      inputSchema: {
        fecha: FECHA.optional().describe('Fecha de compra; por omisión hoy'),
        proveedor: z.string().max(120).optional(),
        notas: z.string().max(500).optional(),
        articulos: z.array(z.object({
          pieza: z.string().min(1).max(160),
          cantidad_comprada: z.number().int().min(1),
          costo_unitario: z.number().min(0),
          cantidad_vendida: z.number().int().min(0).default(0),
          precio_venta: z.number().min(0).default(0)
        })).min(1).max(100)
      },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.crearCompra(usuario, a)));

    servidor.registerTool('vender_de_compra', {
      title: 'Registrar piezas vendidas de una compra',
      description: 'Anota que se vendieron piezas de un lote ya registrado en Compras ("vendí 2 de los faros que compré a Depo a $1,800"). Suma las piezas a las ya vendidas y guarda el precio de venta promedio. Primero busca la compra con resumen_compras para tener su id; confirma con la persona pieza, cantidad y precio antes de guardar. No modifica ventas, notas ni inventario.',
      inputSchema: {
        id: z.string().min(1).describe('Id de la compra, de resumen_compras'),
        pieza: z.string().min(1).describe('Nombre (o parte) del artículo dentro de esa compra'),
        cantidad_vendida: z.number().int().min(1).describe('Piezas que se vendieron ahora'),
        precio_venta: z.number().positive().describe('Precio de venta por pieza de esta venta, en pesos')
      },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.venderDeCompra(usuario, a)));

    if (puede('compras_borrar')) servidor.registerTool('eliminar_compra', {
      title: 'Eliminar compra',
      description: 'Elimina una compra después de que la persona confirme explícitamente. Primero busca la compra con resumen_compras o buscar_registros (módulo compras), presenta su proveedor, fecha e artículos, y pide confirmación. Al borrarla se guarda una copia recuperable en papelera. No elimina ventas, notas ni inventario.',
      inputSchema: {
        id: z.string().min(1).describe('Id del registro de compra obtenido de una búsqueda'),
        confirmar: z.literal(true).describe('true solo después de que la persona haya confirmado el borrado')
      },
      annotations: BORRADO
    }, ejecutar(({ id }) => escritura.eliminarRegistro(usuario, { coleccion: 'compras', id })));
  }

  const modulos = Object.keys(datos.MODULOS).filter(puede);
  if (modulos.length) {
    servidor.registerTool('buscar_registros', {
      title: 'Consultar otros módulos',
      description: 'Registros de ' + modulos.join(', ') + ' tal como están guardados (del más reciente al más antiguo). ' +
        'Entregas usa estatus pending (pendiente), delivered (entregado) y cancelled (cancelado).',
      inputSchema: {
        modulo: z.enum(modulos),
        texto: z.string().optional().describe('Texto a buscar en cualquier campo'),
        limite: z.number().int().min(1).max(200).default(30)
      },
      annotations: LECTURA
    }, ejecutar(({ modulo, texto, limite }) => datos.registros(modulo, texto, limite)));
  }

  // ── Altas y cambios ──
  if (puede('notas')) {
    servidor.registerTool('crear_nota_entrega', {
      title: 'Crear nota de entrega',
      description: 'Crea una nota de entrega (folio NE-consecutivo) igual que el botón "Guardar" de la app; por omisión también registra la venta, ' +
        'como la casilla "Registrar también como venta". Confirma con el usuario cliente, artículos, cantidades, precios e IVA antes de usarla.',
      inputSchema: {
        cliente: z.string().min(1).describe('Si coincide con un cliente registrado se usa su nombre exacto'),
        fecha: FECHA.optional().describe('Por omisión hoy'),
        vendedor: z.string().optional().describe('Solo si la persona dice quién vendió; si no, va vacío'),
        con_iva: z.boolean().default(false).describe('true solo si dicen "más IVA": suma 16 % al subtotal. "Sin IVA" o si no dicen nada: false (el precio queda tal cual)'),
        registrar_venta: z.boolean().default(true).describe('false si esa venta ya se capturó en Ventas'),
        forma_pago: z.enum(['contado', 'credito']).default('contado').describe('Contado por omisión; crédito si lo dicen'),
        dias_credito: z.union([z.literal(7), z.literal(14)]).optional().describe('Días de crédito: 7 o 14. Si el cliente no tiene crédito y te dicen los días, se le asignan al guardar (sin pedir permiso a nadie)'),
        anticipo: z.number().positive().optional().describe('Si dicen que la apartaron o dejaron anticipo ("la apartaron con 880"): ese monto. La nota muestra Anticipo y Resta abajo del total; no lo pongas en la descripción'),
        articulos: z.array(z.object({
          descripcion: z.string().min(1),
          cantidad: z.number().positive().default(1),
          precio_unitario: z.number().min(0).describe('Precio por pieza, sin IVA'),
          siniestro: opcional,
          anio: z.string().optional().describe('Año del auto'),
          proveedor: z.string().optional().describe('Opcional: a quién se le compró'),
          costo: z.number().min(0).optional().describe('Opcional: costo total de la partida (pieza + guía + paquetería + logística)'),
          costo_desglose: z.string().optional()
        })).min(1)
      },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.crearNotaEntrega(usuario, a)));
  }

  if (puede('ventas')) {
    servidor.registerTool('crear_venta', {
      title: 'Crear nota de venta',
      description: 'Registra una venta (nota de venta, folio consecutivo) igual que el módulo Ventas: cada partida con el precio al que se vendió (ya con IVA), proveedor y costo total ' +
        '(pieza + guía + paquetería + logística). Desglosa el IVA y calcula la utilidad (lo que pagó el cliente − costo total) y su %, que se usa para las comisiones. ' +
        'Confirma con el usuario antes de usarla. Si después algo quedó mal, se arregla con corregir_venta.',
      inputSchema: {
        cliente: z.string().min(1),
        fecha: FECHA.optional().describe('Por omisión hoy'),
        vendedor: z.string().optional().describe('Quien vendió. Si no eres Dirección, siempre es quien te habla (se pone solo)'),
        forma_pago: z.enum(['contado', 'credito']).default('contado').describe('Contado por omisión; crédito si lo dicen. No lo preguntes.'),
        dias_credito: z.union([z.literal(7), z.literal(14)]).optional().describe('Días de crédito: 7 o 14. Si el cliente no tiene crédito y te dicen los días, se le asignan al guardar (sin pedir permiso a nadie)'),
        estatus: z.enum(ESTATUS_VENTA).default('Pendiente'),
        incluye_datos_fiscales: z.boolean().default(false),
        contacto: z.string().optional().describe('Persona de contacto del cliente (quien pidió la pieza), si la dicen'),
        impuesto_nota: z.string().optional().describe('Cómo se maneja el impuesto, p. ej. "16% Masiva"'),
        confirmar_alertas: z.boolean().optional().describe('Solo después de enseñarle a la persona las alertas que regresó la herramienta y que diga que sí está bien'),
        iva: z.enum(['sin_iva', 'mas_iva', 'incluido']).optional().describe('"mas_iva" si dicen más IVA (suma 16 %); "sin_iva" si dicen sin IVA o no dicen nada (el precio queda tal cual); "incluido" solo si dicen que el precio ya trae IVA'),
        precio_con_iva: z.boolean().optional().describe('Compatibilidad: usa iva'),
        partidas: z.array(PARTIDA_VENTA).min(1)
      },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.crearVenta(usuario, a)));

    servidor.registerTool('corregir_venta', {
      title: 'Corregir venta',
      description: 'Corrige una venta ya guardada cuando alguien se equivocó: precio, costo, proveedor, pieza, siniestro, ajuste, cliente, fecha, contacto, impuesto o forma de pago; ' +
        'también quita o agrega piezas, o deshace la última corrección. Recalcula IVA, total y utilidad y guarda quién cambió qué. Busca la venta por id o folio; ' +
        'las partidas se numeran 1, 2, 3… en el orden de buscar_ventas. Cada vendedor corrige solo sus ventas y si ya están facturadas lo hace Facturación. ' +
        'Muestra el antes y el después y confirma antes de usarla.',
      inputSchema: {
        id: opcional, folio: opcional,
        cambiar_partidas: z.array(z.object({
          numero: z.number().int().min(1).describe('Número de la partida (1 = la primera)'),
          descripcion: z.string().optional(), siniestro: z.string().optional(),
          precio: z.number().min(0).optional().describe('Precio correcto como se vendió (con IVA si precio_con_iva)'),
          iva_porcentaje: z.number().min(0).max(100).optional(), ajuste: z.number().min(0).optional(),
          proveedor: z.string().optional(), costo: z.number().min(0).optional().describe('Costo total correcto: pieza + guía + paquetería + logística'),
          costo_desglose: z.string().optional()
        })).optional(),
        quitar_partidas: z.array(z.number().int().min(1)).optional().describe('Números de partida a quitar'),
        agregar_partidas: z.array(PARTIDA_VENTA).optional(),
        cliente: z.string().optional(), fecha: FECHA.optional(), contacto: z.string().optional(), impuesto_nota: z.string().optional(),
        forma_pago: z.enum(['contado', 'credito']).optional(),
        dias_credito: z.union([z.literal(7), z.literal(14)]).optional().describe('Días de crédito: 7 o 14. Si el cliente no tiene crédito y te dicen los días, se le asignan al guardar (sin pedir permiso a nadie)'),
        precio_con_iva: PRECIO_CON_IVA,
        motivo: z.string().optional().describe('Por qué se corrige, en pocas palabras'),
        deshacer_ultima: z.boolean().optional().describe('true = regresa la venta a como estaba antes de la última corrección'),
        confirmar_alertas: z.boolean().optional().describe('Solo después de enseñarle a la persona las alertas que regresó la herramienta y que diga que sí está bien')
      },
      annotations: ESCRITURA
    }, ejecutar(a => {
      if (!a.id && !a.folio) throw new escritura.ErrorUsuario('Indica el id o el folio de la venta');
      return escritura.corregirVenta(usuario, a);
    }));

    servidor.registerTool('cambiar_estatus_venta', {
      title: 'Cambiar estatus de venta',
      description: 'Cambia el estatus de una venta (Pendiente, Conseguir, En Proceso, Entregado, Cancelado). Busca la venta por id o por folio ("NV #350", "350" o "NV-120").',
      inputSchema: { id: opcional, folio: opcional, estatus: z.enum(ESTATUS_VENTA) },
      annotations: ESCRITURA
    }, ejecutar(a => {
      if (!a.id && !a.folio) throw new escritura.ErrorUsuario('Indica el id o el folio de la venta');
      return escritura.cambiarEstatusVenta(usuario, a);
    }));
  }

  if (puede('clientes')) {
    servidor.registerTool('guardar_cliente', {
      title: 'Alta o cambio de cliente',
      description: 'Sin id da de alta un cliente (código CL consecutivo, como la app; nunca lo duplica: si ya hay uno con el mismo nombre —aunque cambie S.A. de C.V., acentos o espacios—, RFC, teléfono o correo, no lo crea y regresa ese cliente; díselo a la persona. Si el nombre es casi igual a otro, tampoco lo crea y pregunta: solo con es_otro_cliente: true, después de que la persona confirme que es distinto). ' +
        'Con id (de buscar_clientes) cambia solo los campos que mandes.',
      inputSchema: {
        id: opcional, nombre: z.string().optional().describe('Nombre o razón social; obligatorio para alta'), codigo: opcional, rfc: opcional,
        email: opcional, telefono: opcional, calle: opcional, numero_exterior: opcional, numero_interior: opcional, colonia: opcional,
        municipio: opcional, ciudad: opcional, estado: opcional, pais: opcional, codigo_postal: opcional,
        tipo_persona: z.enum(['fisica', 'moral']).optional().describe('Persona física (RFC de 13) o moral (RFC de 12)'),
        regimen_fiscal: z.string().optional().describe('Clave del SAT, p. ej. 601 General de Ley PM, 612 Actividades Empresariales, 621 RIF, 626 RESICO, 616 Sin obligaciones'),
        uso_cfdi: z.string().optional().describe('Clave del SAT, p. ej. G01 Adquisición de mercancías, G03 Gastos en general, S01 Sin efectos fiscales'),
        venta_publica_redes: z.boolean().optional().describe('Cliente de venta pública (redes sociales)'),
        dias_credito: z.union([z.literal(0), z.literal(7), z.literal(14)]).optional().describe('Días de crédito del cliente: 7 o 14 (0 = solo contado)'),
        sin_efectos_fiscales: z.boolean().optional().describe('Cliente sin efectos fiscales (uso de CFDI S01): no se le factura a su nombre; solo se necesita su nombre, el RFC y los datos fiscales son opcionales'),
        es_otro_cliente: z.boolean().optional().describe('Solo si la persona confirmó que es distinto a un cliente con nombre casi igual')
      },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.guardarCliente(usuario, a)));
  }

  if (puede('inventario')) {
    servidor.registerTool('guardar_producto', {
      title: 'Alta o cambio de producto',
      description: 'Da de alta un producto o cambia uno existente (por id, o por código si ya existe). ' +
        'stock pone las existencias en un número; ajuste_stock suma o resta (ej. -2 al vender dos piezas).',
      inputSchema: {
        id: opcional, codigo: opcional, descripcion: opcional, marca: opcional, compatibilidad: opcional,
        precio: z.number().min(0).optional(), stock: z.number().int().optional(), stock_minimo: z.number().int().min(0).optional(),
        clase: opcional, ajuste_stock: z.number().int().optional()
      },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.guardarProducto(usuario, a)));
  }

  if (puede('entregas')) {
    servidor.registerTool('guardar_entrega', {
      title: 'Alta o cambio de entrega',
      description: 'Sin id registra una entrega a domicilio como el módulo Control de Entregas; con id (de buscar_registros, módulo entregas) cambia su estatus u otros datos.',
      inputSchema: {
        id: opcional, cliente: opcional, direccion: opcional, monto: z.number().min(0).optional(),
        metodo_pago: z.enum(['Efectivo', 'Transferencia', 'Tarjeta', 'Ya pagado']).optional(),
        estatus: z.enum(['pendiente', 'entregado', 'cancelado']).optional(), notas: opcional
      },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.guardarEntrega(usuario, a)));
  }

  if (puede('cotizaciones')) {
    servidor.registerTool('crear_cotizacion', {
      title: 'Crear cotización',
      description: 'Crea una cotización (COT-consecutivo, estatus vigente) igual que el módulo Cotizaciones. Confirma con el usuario antes de usarla.',
      inputSchema: { cliente: z.string().min(1), fecha: FECHA.optional(), vendedor: z.string().optional().describe('Solo si la persona dice quién vendió; si no, va vacío'), partidas: z.array(PARTIDA).min(1) },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.crearCotizacion(usuario, a)));
  }

  if (puede('proveedores')) {
    servidor.registerTool('guardar_proveedor', {
      title: 'Alta o cambio de proveedor',
      description: 'Sin id da de alta un proveedor; con id cambia los campos que mandes.',
      inputSchema: { id: opcional, nombre: opcional, contacto: opcional, telefono: opcional, email: opcional, productos: z.string().optional().describe('Qué surte') },
      annotations: ESCRITURA
    }, ejecutar(a => escritura.guardarProveedor(usuario, a)));
  }

  if (puede('borrar')) {
    servidor.registerTool('eliminar_registro', {
      title: 'Eliminar registro',
      description: 'Borra un registro de la app (como el botón 🗑). Antes guarda una copia en la colección "papelera" de Firebase. ' +
        'Úsala solo después de que el usuario confirme explícitamente qué se borra.',
      inputSchema: {
        coleccion: z.enum(escritura.BORRABLES),
        id: z.string().min(1).describe('id del registro (sale en las búsquedas)'),
        confirmar: z.literal(true).describe('true solo si el usuario ya confirmó el borrado')
      },
      annotations: BORRADO
    }, ejecutar(a => escritura.eliminarRegistro(usuario, a)));
  }

  // ── Buzón de Pepito ──
  if (ATIENDE_BUZON.includes(usuario.rol)) {
    servidor.registerTool('revisar_buzon', {
      title: 'Revisar el buzón de Pepito',
      description: 'Pedidos que el equipo dejó en el buzón de la app (módulo Pepito), del más viejo al más nuevo. ' +
        'Contesta cada uno con responder_buzon, en español, breve y claro, como Pepito. Reglas: ' +
        '1) Atiende cada pedido con el rol de quien lo hizo: usa solo herramientas de los módulos en puede_usar; si pide algo fuera de eso, contesta que no tiene permiso y que lo pida a un admin. ' +
        '2) Para consultas, busca los datos y contesta con cifras exactas de las herramientas. ' +
        '3) Para crear, cambiar o borrar: si el pedido NO es la confirmación de una propuesta tuya (ver contexto), NO guardes nada; contesta con exactamente lo que guardarías (cliente, artículos, precios, IVA, total) y marca espera_confirmacion. ' +
        'Si el pedido confirma claramente la propuesta del contexto, hazlo y contesta con el folio. ' +
        '4) Si falta un dato (precio, cantidad, cliente), pregúntalo en la respuesta; nunca lo inventes.',
      inputSchema: {},
      annotations: LECTURA
    }, ejecutar(() => buzon.revisar(PERMISOS)));

    servidor.registerTool('responder_buzon', {
      title: 'Contestar un pedido del buzón',
      description: 'Guarda la respuesta de Pepito a un pedido del buzón; quien lo pidió la ve en la app al momento. ' +
        'Si pidieron una nota o cotización (o la acabas de crear), mándala en adjuntos para que puedan descargar el PDF desde el chat.',
      inputSchema: {
        id: z.string().min(1).describe('id del pedido (sale en revisar_buzon)'),
        respuesta: z.string().min(1).describe('Lo que verá la persona en la app'),
        espera_confirmacion: z.boolean().default(false).describe('true si propones guardar algo y esperas que confirme'),
        adjuntos: z.array(z.object({
          tipo: z.enum(['nota_entrega', 'nota_venta', 'cotizacion']).describe('nota_entrega = NE (id de la nota); nota_venta = NV (id de la venta); cotizacion = COT (id de la cotización)'),
          id: z.string().min(1).describe('id del registro, como lo regresan ver_nota, historial_notas, crear_* o buscar_*'),
          folio: z.string().optional().describe('Folio para el botón, ej. NE-230, NV #243, COT-12')
        })).max(5).default([]).describe('Notas o cotizaciones que la persona pidió o que acabas de crear: en la app le sale un botón para descargar su PDF')
      },
      annotations: ESCRITURA
    }, ejecutar(a => buzon.responder(usuario, a)));
  }

  // ── Día a día: pagos, cotización → venta, costos, comisiones y estado de cuenta (mcp/negocio.js) ──
  // Pagos: dinero; solo Facturación y Dirección de verdad (no se presta "fuera de rol")
  if (['admin', 'facturacion'].includes(usuario.rolReal || usuario.rol) && usuario.rol !== ROLES.AMPLIADO) {
    servidor.registerTool('registrar_pago', {
      title: 'Registrar pago',
      description: 'Registra el pago de un cliente a una factura, igual que Cobranza → Registrar pago: baja el saldo y, si queda en cero, la marca pagada. ' +
        'Si te mandan la foto o el PDF de una transferencia, lee monto, fecha y referencia de ahí; nunca inventes el monto. Busca la factura con cobranza si no la dicen. ' +
        'Un pago a varias facturas se registra factura por factura. Confirma con la persona antes de usarla.',
      inputSchema: {
        factura: z.string().optional().describe('Folio de la factura, ej. A-9001'), id: opcional,
        cliente: z.string().optional().describe('Cliente, para encontrar la factura o confirmarla'),
        monto: z.number().positive().describe('Monto pagado en pesos'),
        fecha: FECHA.optional().describe('Fecha del pago; por omisión hoy'),
        forma: z.enum(['Transferencia', 'Efectivo', 'Cheque', 'Tarjeta']).default('Transferencia'),
        referencia: z.string().optional().describe('Referencia o clave de rastreo de la transferencia'),
        confirmar_alertas: z.boolean().optional().describe('Solo después de enseñarle a la persona las alertas que regresó la herramienta y que diga que sí está bien')
      },
      annotations: ESCRITURA
    }, ejecutar(a => {
      if (!a.id && !a.factura && !a.cliente) throw new escritura.ErrorUsuario('Indica la factura (o el cliente) del pago');
      return negocio.registrarPago(usuario, a);
    }));
  }

  if (puede('notas')) {
    servidor.registerTool('convertir_cotizacion', {
      title: 'Convertir cotización en venta',
      description: 'Cuando el cliente acepta una cotización, crea la nota de venta con las mismas piezas, siniestros y precios (no hay que capturar de nuevo) y marca la cotización como vendida. ' +
        'Pide solo lo que falte de proveedor y costo total de cada pieza (contado por omisión). Muestra el resumen compacto con utilidad y confirma antes de usarla.',
      inputSchema: {
        folio: z.string().optional().describe('Folio de la cotización, ej. COT-45 o 45'), id: opcional,
        forma_pago: z.enum(['contado', 'credito']).default('contado'),
        dias_credito: z.union([z.literal(7), z.literal(14)]).optional().describe('Días de crédito: 7 o 14. Si el cliente no tiene crédito y te dicen los días, se le asignan al guardar (sin pedir permiso a nadie)'),
        costos: z.array(z.object({
          numero: z.number().int().min(1).describe('Número de pieza en la cotización (1 = la primera)'),
          proveedor: z.string().optional(), costo: z.number().min(0).optional().describe('Costo total de esa pieza'),
          costo_desglose: z.string().optional()
        })).default([]),
        fecha: FECHA.optional(), estatus: z.enum(ESTATUS_VENTA).default('Pendiente'),
        vendedor: z.string().optional().describe('Solo Dirección; los demás registran a su nombre'),
        contacto: z.string().optional(), impuesto_nota: z.string().optional(),
        confirmar_alertas: z.boolean().optional().describe('Solo después de enseñarle a la persona las alertas que regresó la herramienta y que diga que sí está bien')
      },
      annotations: ESCRITURA
    }, ejecutar(a => {
      if (!a.id && !a.folio) throw new escritura.ErrorUsuario('Indica el folio de la cotización (COT-45) o su id');
      return negocio.convertirCotizacion(usuario, a);
    }));
  }

  if (puede('ventas')) {
    servidor.registerTool('historial_costos', {
      title: 'Historial de costos por pieza',
      description: 'A quién se le compró una pieza y en cuánto: costos de ventas anteriores (proveedor y costo total de cada partida) y de Compras, con el último, mínimo, máximo y promedio. ' +
        'Úsala para cotizar o para preguntas como "¿en cuánto nos salió la última facia de Versa?".',
      inputSchema: { pieza: z.string().min(2).describe('Pieza a buscar, ej. "facia versa 2020"'), limite: z.number().int().min(1).max(50).default(15) },
      annotations: LECTURA
    }, ejecutar(a => negocio.historialCostos(a)));

    servidor.registerTool('comisiones', {
      title: 'Comisiones por vendedor',
      description: 'Comisión por pagar de cada vendedor en un periodo: utilidad de sus ventas con costo × su porcentaje, lo ya pagado y las ventas sin costo que faltan. ' +
        'Quien no es Dirección ni Facturación solo ve las suyas.',
      inputSchema: { desde: FECHA.optional(), hasta: FECHA.optional(), vendedor: z.string().optional() },
      annotations: LECTURA
    }, ejecutar(a => negocio.comisiones(usuario, a)));
  }

  if ((usuario.rolReal || usuario.rol) === 'admin' && usuario.rol === 'admin') {
    servidor.registerTool('configurar_comision', {
      title: 'Porcentaje de comisión',
      description: 'Define el porcentaje de comisión de un vendedor (sobre la utilidad). Solo Dirección. Confirma antes de usarla.',
      inputSchema: { vendedor: z.string().min(1), porcentaje: z.number().min(0).max(100) },
      annotations: ESCRITURA
    }, ejecutar(a => negocio.configurarComision(usuario, a)));

    servidor.registerTool('marcar_comisiones_pagadas', {
      title: 'Marcar comisiones pagadas',
      description: 'Marca como pagadas las comisiones pendientes de un vendedor en un periodo (para que no se vuelvan a contar). Solo Dirección. Muestra el monto con comisiones antes y confirma.',
      inputSchema: { vendedor: z.string().min(1), desde: FECHA.optional(), hasta: FECHA.optional(), referencia: z.string().optional() },
      annotations: ESCRITURA
    }, ejecutar(a => negocio.marcarComisionesPagadas(usuario, a)));
  }

  if (puede('facturas')) {
    servidor.registerTool('estado_cuenta', {
      title: 'Estado de cuenta de un cliente',
      description: 'Facturas pendientes de un cliente (saldo, vencimiento, días vencida), pagos recientes y un texto listo para mandarle al cliente. ' +
        'Por WhatsApp también se puede mandar en PDF con mandar_pdf (tipo estado_cuenta).',
      inputSchema: { cliente: z.string().min(2), dias_pagos: z.number().int().min(1).max(365).default(60).describe('Pagos de los últimos N días') },
      annotations: LECTURA
    }, ejecutar(a => negocio.estadoCuenta(a)));
  }

  return servidor;
}

module.exports = { crearServidor, PERMISOS };
