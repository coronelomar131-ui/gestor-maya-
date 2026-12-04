// Ventas de Mercado Libre al gestor, solas.
// Usa la cuenta activa y la renovación de token de mcp/mltoken.js (las mismas que Inventario).
// Cada orden pagada se registra una sola vez como nota de venta (colección ventas, fuente 'mercadolibre') con el comprador,
// las piezas, el precio, el número de orden y el envío de Mercado Envíos; al almacén le llega el aviso de nota nueva.
// Se corre en cada tick de /api/avisos (cada 5 min con cron-job.org), con el botón "Importar ventas" del módulo
// Mercado Libre, y al instante si en la app de ML se configura la URL de notificaciones (POST /api/ml, tema orders_v2).
const { fb } = require('./firebase');
const datos = require('./datos');
const ml = require('./mltoken');
const reservas = require('./reservas');

const CONFIG = 'ml_importacion';
const IVA = 0.16;

const msDe = ml.msDe;

// Token vigente de la cuenta activa: { token, mlUserId, desde }
const tokenValido = () => ml.tokenActivo();

// Órdenes del vendedor desde una fecha (ML pagina de 50 en 50)
async function ordenesDesde(desdeMs, sesion) {
  const desde = new Date(desdeMs).toISOString();
  const todas = [];
  for (let offset = 0; offset < 500; offset += 50) {
    const j = await ml.pedir('/orders/search?seller=' + encodeURIComponent(sesion.mlUserId) + '&order.date_created.from=' + encodeURIComponent(desde) + '&sort=date_asc&limit=50&offset=' + offset, sesion);
    const lote = j.results || [];
    todas.push(...lote);
    if (lote.length < 50 || todas.length >= (j.paging && j.paging.total || 0)) break;
  }
  return todas;
}

const nombreComprador = o => {
  const b = o.buyer || {};
  const nombre = [b.first_name, b.last_name].filter(Boolean).join(' ').trim();
  return (nombre || b.nickname || 'Comprador Mercado Libre') + (b.nickname && nombre ? ' (' + b.nickname + ')' : '');
};
const redondear = n => Math.round((Number(n) || 0) * 100) / 100;

// La orden de ML como nota de venta del gestor (los precios de ML ya traen IVA: se desglosa a 16 %)
function ventaDesdeOrden(o, notaId) {
  const items = (o.order_items || []).map(it => {
    const cantidad = Number(it.quantity) || 1;
    const conIva = redondear((Number(it.unit_price) || 0) * cantidad);
    const precio = redondear(conIva / (1 + IVA));
    return { pedido: ((it.item && it.item.title) || 'Artículo de Mercado Libre') + (cantidad > 1 ? ' x' + cantidad : ''), numSiniestro: '', precio, iva: redondear(conIva - precio), ajuste: 0, mlItemId: it.item && it.item.id || '', mlSku: it.item && it.item.seller_sku || '', cantidad };
  });
  const subtotal = redondear(items.reduce((s, i) => s + i.precio, 0));
  const ivaTotal = redondear(items.reduce((s, i) => s + i.iva, 0));
  const total = redondear(Number(o.total_amount) || subtotal + ivaTotal);
  const fecha = Date.parse(o.date_created) || Date.now();
  const envioId = o.shipping && o.shipping.id ? String(o.shipping.id) : '';
  return {
    notaId, fecha, clienteId: '', clienteNombre: nombreComprador(o), vendedor: 'Mercado Libre',
    items, siniestros: '', subtotal, ivaTotal, ajusteTotal: redondear(subtotal + ivaTotal - total), total,
    incluyeDatosFiscales: false, estado: 'pendiente', estatus: 'Pendiente', etapa: 'registrada',
    fuente: 'mercadolibre', canal: 'mercadolibre', mlOrderId: String(o.id), mlPackId: o.pack_id ? String(o.pack_id) : '', mlEstatus: o.status || '',
    mlComprador: { id: o.buyer && o.buyer.id || null, nickname: o.buyer && o.buyer.nickname || '' },
    envio: { tipo: 'nacional', paqueteria: 'Mercado Envíos', guia: envioId, estatus: envioId ? 'guia_generada' : 'sin_guia', fechaEnvio: null, fechaEntrega: null, observaciones: 'Orden ML #' + o.id },
    tieneFactura: false, facturaURL: '', creadoPor: 'Mercado Libre',
    seguimiento: [{ etapa: 'registrada', fecha: Date.now(), por: 'Mercado Libre', nota: 'Venta de Mercado Libre, orden #' + o.id }],
    createdAt: fb().marcaTiempo()
  };
}

// Importa lo pagado que falte. Vuelve a mirar 7 días hacia atrás por si una orden se pagó después de creada, pero
// nunca antes del momento en que se cambió de cuenta.
async function importar(opciones = {}) {
  const ahora = opciones.ahora || Date.now();
  const sesion = await tokenValido();
  const { mlUserId } = sesion;
  const guardada = (await fb().obtener('config', CONFIG)) || {};
  const otraCuenta = !!guardada.mlUserId && String(guardada.mlUserId) !== mlUserId;
  let piso = sesion.desde || 0;
  if (otraCuenta && !piso) {
    // La marca es de otra cuenta y no se sabe cuándo cambió: se empieza ahora (y se recuerda)
    piso = ahora;
    // Si justo ahora se cambió de cuenta, no se importa con la anterior ni se regresa el cambio
    if (!(await ml.marcarDesde(mlUserId, piso))) return { revisadas: 0, importadas: [], omitidas: 0, desde: new Date(piso).toISOString() };
  }
  const cfg = otraCuenta ? { importadas: guardada.importadas, ultimaOrden: new Date(piso) } : guardada;
  const desde = Math.max(opciones.desde || Math.max(msDe(cfg.ultimaOrden) - 7 * 86400000, ahora - 30 * 86400000), piso);
  const ordenes = await ordenesDesde(desde, sesion);
  // Las ventas se leen completas solo si llegó una orden pagada que no se conocía: leerlas en cada revisión (cada 5
  // minutos) acababa con las lecturas diarias de Firebase. Las ya revisadas se recuerdan en la configuración.
  const conocidas = new Set((cfg.conocidas || []).map(String));
  const hayNuevas = ordenes.some(o => o.status === 'paid' && !(o.tags || []).includes('test_order') && !conocidas.has(String(o.id)));
  const ventas = hayNuevas ? await fb().leerColeccion('ventas') : [];
  const yaEstan = new Set([...conocidas, ...ventas.filter(v => v.mlOrderId).map(v => String(v.mlOrderId))]);
  let siguiente = ventas.reduce((m, v) => Math.max(m, parseInt(String(v.notaId || v.notaNumero || '').replace(/\D/g, ''), 10) || 0), 0);
  const importadas = [], omitidas = [];
  let ultima = msDe(cfg.ultimaOrden) || 0;
  for (const o of ordenes) {
    ultima = Math.max(ultima, Date.parse(o.date_created) || 0);
    if (yaEstan.has(String(o.id))) continue;
    if (o.status !== 'paid') { omitidas.push({ orden: String(o.id), estatus: o.status }); continue; }
    if ((o.tags || []).includes('test_order')) { omitidas.push({ orden: String(o.id), estatus: 'prueba' }); continue; }
    siguiente += 1;
    const venta = ventaDesdeOrden(o, String(siguiente));
    const id = await fb().agregar('ventas', venta);
    yaEstan.add(String(o.id));
    importadas.push({ id, folio: 'NV #' + venta.notaId, orden: venta.mlOrderId, comprador: venta.clienteNombre, total: venta.total, piezas: venta.items.map(i => i.pedido) });
  }
  // Almacén: cada orden pagada aparta su pieza y cada cancelación o reembolso la deja para revisar. Lo ya hecho se
  // recuerda en la configuración, así que sin órdenes nuevas no hay lecturas de más. Lo que falle se reintenta.
  const antes = new Set((cfg.piezas || []).map(String));
  const hechas = [], almacen = { reservadas: [], incidencias: [], errores: 0 };
  for (const o of ordenes) {
    const orden = String(o.id);
    const pasos = reservas.pasosDe(o);
    hechas.push(...pasos.map(paso => orden + ':' + paso).filter(k => antes.has(k)));
    const faltan = pasos.filter(paso => !antes.has(orden + ':' + paso));
    if (!faltan.length || Date.parse(o.date_created) < piso) continue;
    try {
      const venta = importadas.find(v => v.orden === orden) || ventas.find(v => String(v.mlOrderId) === orden);
      const r = await reservas.procesarOrden(o, { ventaId: venta && venta.id, pasos: faltan });
      r.hechos.forEach(paso => hechas.push(orden + ':' + paso));
      almacen.reservadas.push(...r.reservadas);
      almacen.incidencias.push(...r.incidencias);
    } catch (e) {
      almacen.errores++;
      console.error('ml: almacén, orden ' + orden, e.message);
    }
  }
  await fb().guardar('config', CONFIG, { ultimaOrden: new Date(ultima || ahora), ultimaRevision: new Date(ahora), importadas: (cfg.importadas || 0) + importadas.length, mlUserId: String(mlUserId), conocidas: ordenes.map(o => String(o.id)).filter(id => yaEstan.has(id)), piezas: hechas }).catch(() => {});
  if (importadas.length) {
    datos.olvidarCache();
    const avisos = require('./avisos');
    for (const v of importadas) await avisos.porEvento('nota_nueva', { col: 'ventas', id: v.id }, null).catch(e => console.error('ml: aviso', e.message));
  }
  return Object.assign({ revisadas: ordenes.length, importadas, omitidas: omitidas.length, desde: new Date(desde).toISOString() },
    almacen.reservadas.length || almacen.incidencias.length || almacen.errores ? { almacen } : {});
}

// Aparta o marca la pieza de una orden avisada. Si falla, la revisión periódica lo reintenta
async function piezasDe(o, ventaId) {
  try {
    const r = await reservas.procesarOrden(o, { ventaId });
    return r.reservadas.length || r.incidencias.length ? { piezas: { reservadas: r.reservadas, incidencias: r.incidencias } } : {};
  } catch (e) {
    console.error('ml: almacén, orden ' + o.id, e.message);
    return { almacenPendiente: true };
  }
}

// Notificación de ML (tema orders_v2): { resource: '/orders/123', topic, user_id }. Trae esa orden y la importa si está
// pagada. Las de otra cuenta u otra aplicación no se atienden.
async function notificacion(cuerpo, { alTenerToken } = {}) {
  const m = /\/orders\/(\d+)/.exec(String(cuerpo && cuerpo.resource || ''));
  if (!m || !/orders/.test(String(cuerpo.topic || ''))) return { ignorada: true };
  if (cuerpo.application_id && String(cuerpo.application_id) !== ml.appId()) return { ignorada: true, motivo: 'otra aplicación' };
  if (cuerpo.user_id) {
    const activa = await ml.cuentaActiva();
    if (activa && String(cuerpo.user_id) !== activa) return { ignorada: true, motivo: 'otra cuenta' };
  }
  const sesion = await tokenValido();
  // El aviso llega sin sesión: una orden que no sea nuestra no debe provocar renovaciones (el importador la revisa luego)
  const o = await ml.pedir('/orders/' + m[1], sesion, { renovar: false });
  if (o.seller && o.seller.id && String(o.seller.id) !== sesion.mlUserId) return { ignorada: true, motivo: 'otra cuenta' };
  if (sesion.desde && Date.parse(o.date_created) < sesion.desde) return { ignorada: true, motivo: 'anterior al cambio de cuenta' };
  const ventas = await fb().buscarIgual('ventas', 'mlOrderId', String(o.id));
  if (ventas.length) return Object.assign({ yaEstaba: true, orden: String(o.id) }, await piezasDe(o, ventas[0].id));
  if (o.status !== 'paid') return Object.assign({ pendiente: true, orden: String(o.id), estatus: o.status }, await piezasDe(o, ''));
  // (alTenerToken libera la respuesta a ML: se llama cuando la pieza ya quedó apartada, para que Vercel no corte eso)
  const todas = await fb().leerColeccion('ventas');
  const notaId = String(todas.reduce((mx, v) => Math.max(mx, parseInt(String(v.notaId || v.notaNumero || '').replace(/\D/g, ''), 10) || 0), 0) + 1);
  const venta = ventaDesdeOrden(o, notaId);
  const id = await fb().agregar('ventas', venta);
  datos.olvidarCache();
  const almacen = await piezasDe(o, id);
  if (alTenerToken) alTenerToken();
  await require('./avisos').porEvento('nota_nueva', { col: 'ventas', id }, null).catch(() => {});
  return Object.assign({ importada: { id, folio: 'NV #' + notaId, orden: String(o.id) } }, almacen);
}

module.exports = { importar, notificacion, ventaDesdeOrden, tokenValido, CONFIG };
