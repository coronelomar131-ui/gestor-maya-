// Almacén (Nenuquito): etapas de cada pieza, reserva, salida física, publicación ligada y listas de pendientes.
// Las reglas del camino están en public/diseno/piezas.js. Cada cambio de etapa va en una transacción (dos personas o
// dos órdenes no reservan la misma pieza) y queda en el historial de la pieza. Aquí NO se escribe nada en Mercado Libre.
const { fb } = require('./firebase');
const datos = require('./datos');
const escritura = require('./escritura');
const piezas = require('../public/diseno/piezas.js');
const ROLES = require('../public/diseno/roles.js');
const { ErrorUsuario } = escritura;

const MAX_HISTORIAL = 60;
const SIEMPRE = Number.MAX_SAFE_INTEGER;
const ORDEN = piezas.ETAPAS.map(e => e.clave);
const TODAS = piezas.ETAPAS.concat(piezas.APARTE);

const limpio = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max || 200);
const nombreDe = u => u.nombre || u.email || 'Usuario';
const rolDe = u => u && (u.rolReal || u.rol);
const puede = u => !!u && (ROLES.PERMISOS_MCP.inventario || []).includes(rolDe(u));
const puedeVer = u => !!u && (ROLES.PERMISOS_MCP.inventario_consulta || []).includes(u.rol);
const definidos = o => Object.keys(o).reduce((r, k) => { if (o[k] !== undefined) r[k] = o[k]; return r; }, {});

// El historial solo crece (se guardan los últimos 60 pasos)
function conHistorial(p, etapa, por, uid, nota, origen) {
  return (Array.isArray(p.historial) ? p.historial : []).concat({ etapa, fecha: Date.now(), por: por || '', uid: uid || '', nota: limpio(nota, 300), origen: origen || 'pepito' }).slice(-MAX_HISTORIAL);
}

function etapaPedida(v) {
  const q = datos.norm(limpio(v, 40)).replace(/_/g, ' ');
  const e = TODAS.find(x => datos.norm(x.clave).replace(/_/g, ' ') === q || datos.norm(x.nombre) === q) || (q === 'con fotos' ? TODAS.find(x => x.clave === 'fotos_listas') : null);
  if (!e) throw new ErrorUsuario('Etapas: ' + TODAS.map(x => x.nombre).join(', ') + '.');
  return e;
}

const cuantasFotos = p => (p.tieneFoto ? 1 : 0) + (Array.isArray(p.fotosExtra) ? p.fotosExtra.filter(Boolean).length : 0);
// Las mismas condiciones que pide la pantalla (oficina-inventario-flujo.js) además del orden del camino
const VALIDAN = ['admin', 'facturacion'];
function faltaPara(de, a, p, args) {
  if (a === 'fotos_listas') {
    if (de !== 'etiquetada') return 'las fotos finales van después de etiquetar: primero tiene que estar Etiquetada.';
    if (!cuantasFotos(p)) return 'todavía no tiene fotos. Manda las fotos finales con su SKU.';
    if (args.evidencia_sku !== true) return 'confirma que una de las fotos muestra la etiqueta con el SKU (evidencia_sku).';
  }
  if (a === 'validada') {
    if (de !== 'fotos_listas') return 'para validar primero tiene que estar en Fotos listas.';
    const autos = (Array.isArray(p.aplicaciones) ? p.aplicaciones : []).filter(x => x && x.modelo);
    if (!autos.length || !autos.every(x => x.anioDesde || x.anioHasta)) return 'le falta el modelo y los años del auto: captúralos en Inventario antes de validar.';
  }
  return '';
}

// Qué cambia al pasar la pieza p a la etapa "a" (o por qué no se puede). Se usa para el resumen y dentro de la transacción
function planear(u, p, a, args) {
  const de = piezas.etapaDe(p);
  // (el motivo es obligatorio en correcciones, incidencias y devoluciones)
  const motivo = limpio(args.motivo, 300);
  const sku = p.sku || p.codigo;
  if (de === a) {
    // Dirección puede cerrar una alerta sin mover la pieza (p. ej. un reembolso de algo que no regresa)
    if (!(p.incidencia && a !== 'incidencia' && a !== 'devuelta' && rolDe(u) === 'admin' && motivo)) {
      throw new ErrorUsuario(sku + ' ya está en "' + piezas.nombreEtapa(a) + '".' + (p.incidencia && a !== 'incidencia' ? ' Su alerta la cierra Dirección, con motivo.' : ''));
    }
    return { de, movimiento: null, cambios: { incidencia: null, historial: conHistorial(p, a, nombreDe(u), u.uid, 'Alerta revisada: ' + motivo, 'pepito'), updatedAt: fb().marcaTiempo(), updatedBy: u.uid || '' } };
  }
  if (a === 'validada' && !VALIDAN.includes(rolDe(u))) throw new ErrorUsuario('La compatibilidad de ' + sku + ' la valida Dirección o Facturación.');
  const normal = piezas.puedePasar(de, a);
  const falta = normal ? faltaPara(de, a, p, args) : '';
  // Dirección puede saltarse una condición, pero queda como corrección con su motivo
  const saltada = !!falta && rolDe(u) === 'admin' && !!motivo;
  if (falta && !saltada) throw new ErrorUsuario(sku + ': ' + falta);
  if (a === 'devuelta' && !normal && rolDe(u) === 'admin' && !p.salidaEn) throw new ErrorUsuario(sku + ': solo se devuelve una pieza que ya salió.');
  if (!normal) {
    const paso = '"' + piezas.nombreEtapa(de) + '" a "' + piezas.nombreEtapa(a) + '"';
    if (rolDe(u) !== 'admin') {
      throw new ErrorUsuario(sku + ': pasar de ' + paso + ' es una corrección y solo la hace Dirección, con motivo.' +
        (a === 'publicada' ? ' Para publicar primero tiene que estar Validada.' : a === 'reservada' || a === 'salida' ? ' Primero tiene que estar Etiquetada.' : ''));
    }
    if (!motivo) throw new ErrorUsuario('Pasar ' + sku + ' de ' + paso + ' es una corrección: dime el motivo.');
  }
  if ((a === 'incidencia' || a === 'devuelta') && !motivo) throw new ErrorUsuario('Dime el motivo de la ' + (a === 'incidencia' ? 'incidencia' : 'devolución') + ' de ' + sku + '.');
  if (normal && a === 'reservada' && !piezas.disponible(p)) throw new ErrorUsuario(sku + ' no está disponible para reservar (sin existencia o archivada).');
  if (normal && a === 'salida' && (p.archivado || !(Number(p.stock) > 0))) throw new ErrorUsuario(sku + ' no tiene existencia: no se puede confirmar la salida.');

  const ahora = Date.now(), por = nombreDe(u);
  const cambios = { etapaPieza: a, historial: conHistorial(p, a, por, u.uid, [normal && !saltada ? '' : 'Corrección:', motivo, args.orden ? 'Orden ' + limpio(args.orden, 40) : ''].filter(Boolean).join(' '), 'pepito'),
    updatedAt: fb().marcaTiempo(), updatedBy: u.uid || '' };
  const reserva = () => ({ origen: 'manual', orden: limpio(args.orden, 40).replace(/^#/, ''), ventaId: '', fecha: ahora, por });
  if (a === 'etiquetada') Object.assign(cambios, { etiquetaPendiente: false, etiquetaConfirmadaEn: ahora, etiquetaConfirmadaPor: por });
  if (a === 'fotos_listas') Object.assign(cambios, { fotosFinalesEn: ahora, fotosFinalesPor: por, evidenciaSku: args.evidencia_sku === true });
  if (a === 'validada') Object.assign(cambios, { validadaEn: ahora, validadaPor: por });
  if (a === 'reservada' && (normal || !p.reserva)) cambios.reserva = reserva();
  // Si ya había salido (alerta o devolución anotada por error) se conserva la fecha de aquella salida
  if (a === 'salida') Object.assign(cambios, { stock: 0 }, p.salidaEn && !(Number(p.stock) > 0) ? {} : { salidaEn: ahora, salidaPor: por });
  if (a === 'incidencia' || a === 'devuelta') cambios.incidencia = { motivo, fecha: ahora, por };
  if (a === 'devuelta') {
    // Como en la pantalla: la devolución suelta la reserva; si era de una orden, la orden queda recordada para su reembolso
    cambios.reserva = null;
    const orden = String((p.reserva && p.reserva.orden) || '');
    if (/^\d{6,}$/.test(orden)) cambios.mlOrdenes = [...new Set((p.mlOrdenes || []).concat(orden))].slice(-20);
  }
  if (!normal && a !== 'incidencia' && a !== 'devuelta') {
    // Corrección de Dirección: queda revisada
    cambios.incidencia = null;
    const i = ORDEN.indexOf(a);
    if (i < ORDEN.indexOf('reservada')) cambios.reserva = null;
    // Las marcas de pasos que quedaron por delante ya no valen
    if (i >= 0 && i < ORDEN.indexOf('validada')) Object.assign(cambios, { validadaEn: null, validadaPor: '' });
    if (i >= 0 && i < ORDEN.indexOf('fotos_listas')) Object.assign(cambios, { fotosFinalesEn: null, fotosFinalesPor: '', evidenciaSku: false });
    if (i === 0) Object.assign(cambios, { etiquetaConfirmadaEn: null, etiquetaConfirmadaPor: '', etiquetaPendiente: true });
    // Una pieza que había salido y regresa (devolución revisada) recupera su existencia
    if (i < ORDEN.indexOf('salida') && p.salidaEn && !(Number(p.stock) > 0)) Object.assign(cambios, { stock: 1, salidaEn: null, salidaPor: '' });
  }
  const antes = Number(p.stock) || 0;
  const despues = cambios.stock === undefined ? antes : cambios.stock;
  const movimiento = antes === despues ? null : { tipo: despues < antes ? 'salida' : 'entrada', antes, despues, motivo: despues < antes ? 'Salida confirmada' : 'Regresó después de revisión', nota: motivo };
  return { de, cambios, movimiento };
}

async function anotarMovimiento(u, p, productoId, m) {
  try {
    await fb().agregar('movimientos', { productoId, codigo: p.codigo || '', descripcion: p.descripcion || '', tipo: m.tipo, cantidad: m.despues - m.antes, stockAntes: m.antes, stockDespues: m.despues,
      motivo: m.motivo, nota: m.nota || '', por: u.uid || '', porNombre: nombreDe(u), createdAt: fb().marcaTiempo(), origen: 'pepito' });
  } catch (e) { console.warn('No se pudo anotar el movimiento:', e.message); }
}

const avisoML = (p, a) => (p.ml && p.ml.itemId && (a === 'reservada' || a === 'salida' || a === 'incidencia')
  ? 'Está ligada a ' + p.ml.itemId + ': revisa o pausa la publicación en Mercado Libre (el gestor no la cambia).' : '');

async function cambiarEtapa(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede cambiar piezas.');
  const etapa = etapaPedida(a.etapa);
  const p = await require('./recepcion').porSku(a.sku);
  const sku = p.sku || p.codigo;
  // La propuesta recuerda en qué etapa estaba: si cambió antes del SÍ, un avance no se convierte solo en corrección
  const sinCambios = actual => {
    if (!opciones.soloRevisar && a.desde && piezas.etapaDe(actual) !== a.desde) {
      throw new ErrorUsuario(sku + ' cambió mientras confirmabas: ahora está en "' + piezas.nombreEtapa(piezas.etapaDe(actual)) + '". Di NO y pídemelo otra vez.');
    }
  };
  sinCambios(p);
  const previo = planear(u, p, etapa.clave, a);
  const resumen = definidos({ sku, descripcion: p.descripcion, antes: piezas.nombreEtapa(previo.de), despues: etapa.nombre, motivo: limpio(a.motivo, 300) || undefined,
    orden: limpio(a.orden, 40) || undefined, recordatorio_ml: avisoML(p, etapa.clave) || undefined });
  if (opciones.soloRevisar) {
    return { alertas: [], args: definidos({ sku, etapa: etapa.clave, motivo: limpio(a.motivo, 300) || undefined, orden: limpio(a.orden, 40) || undefined,
      evidencia_sku: a.evidencia_sku === true || undefined, desde: previo.de, hay_mas_pendiente: a.hay_mas_pendiente || undefined }), resumen };
  }
  // Se vuelve a revisar con lo que haya en ese instante: si otra persona o una orden se adelantó, aquí se detiene
  let hecho = null;
  const ok = await fb().modificar('productos', p.id, actual => {
    sinCambios(actual);
    hecho = planear(u, Object.assign({ id: p.id }, actual), etapa.clave, a);
    return hecho.cambios;
  });
  if (!ok) throw new ErrorUsuario('Esa pieza ya no existe.');
  if (hecho.movimiento) await anotarMovimiento(u, p, p.id, hecho.movimiento);
  datos.olvidarCache();
  return Object.assign(resumen, { antes: piezas.nombreEtapa(hecho.de) });
}

const reservar = (u, a, opciones) => cambiarEtapa(u, Object.assign({}, a, { etapa: 'reservada' }), opciones);
const confirmarSalida = (u, a, opciones) => cambiarEtapa(u, Object.assign({}, a, { etapa: 'salida' }), opciones);

// ── Publicación de Mercado Libre: solo se guarda a cuál corresponde el SKU ──
function leerPublicacion(texto, variacion) {
  const t = limpio(texto, 500);
  // En una dirección de catálogo (/p/MLM…) la publicación va en wid= o item_id=
  const directo = /(?:wid|item_id)(?:=|%3A|:)(ML[A-Z])-?(\d{6,15})/i.exec(t);
  const m = directo || (/\/p\/ML[A-Z]\d+/i.test(t) ? null : /\b(ML[A-Z])[-\s]?(\d{6,15})\b/i.exec(t));
  if (!m) throw new ErrorUsuario('No reconozco la publicación. Mándame su número (MLM123456789) o el enlace de la publicación.');
  const v = String(variacion || (/[?&]variation(?:_id)?=(\d+)/i.exec(t) || [])[1] || '').replace(/\D/g, '').slice(0, 20);
  const enlace = /^https:\/\/([a-z0-9-]+\.)*mercadolibre\.com(\.[a-z]{2})?\/\S+$/i.test(t) ? t : '';
  return { itemId: (m[1] + m[2]).toUpperCase(), variacionId: v, permalink: enlace };
}

async function ligarPublicacion(u, a, opciones = {}) {
  if (!puede(u)) throw new ErrorUsuario('Tu rol no puede cambiar piezas.');
  const pub = leerPublicacion(a.publicacion, a.variacion);
  const p = await require('./recepcion').porSku(a.sku);
  const sku = p.sku || p.codigo;
  const otras = (await fb().buscarIgual('productos', 'ml.itemId', pub.itemId)).filter(x => x.id !== p.id && !x.archivado && (!pub.variacionId || !x.ml.variacionId || x.ml.variacionId === pub.variacionId));
  const avisos = [];
  const otraLiga = x => !!(x.ml && x.ml.itemId && (x.ml.itemId !== pub.itemId || (x.ml.variacionId || '') !== pub.variacionId));
  const soloDireccion = x => { if (otraLiga(x) && rolDe(u) !== 'admin') throw new ErrorUsuario(sku + ' ya está ligada a ' + x.ml.itemId + '. Solo Dirección cambia una publicación ya ligada.'); };
  soloDireccion(p);
  if (otraLiga(p)) avisos.push('Reemplaza la liga anterior (' + p.ml.itemId + ').');
  if (otras.length) avisos.push('Ojo: esa publicación ya está ligada a ' + otras.slice(0, 5).map(x => x.sku || x.codigo).join(', ') + '.');
  if (!['validada', 'publicada'].includes(piezas.etapaDe(p))) avisos.push('La pieza está en "' + piezas.nombreEtapa(piezas.etapaDe(p)) + '" (todavía falta validarla antes de publicar).');
  const resumen = definidos({ sku, descripcion: p.descripcion, publicacion: pub.itemId, variacion: pub.variacionId || undefined, avisos });
  if (opciones.soloRevisar) return { alertas: [], args: definidos({ sku, publicacion: pub.permalink || pub.itemId, variacion: pub.variacionId || undefined, hay_mas_pendiente: a.hay_mas_pendiente || undefined }), resumen };
  if (!pub.permalink) pub.permalink = ((await fb().obtener('ml_productos', pub.itemId).catch(() => null)) || {}).permalink || '';
  const ok = await fb().modificar('productos', p.id, actual => {
    soloDireccion(actual);
    return {
      ml: Object.assign({}, pub, { ligadoEn: Date.now(), por: nombreDe(u) }),
      historial: conHistorial(actual, piezas.etapaDe(actual), nombreDe(u), u.uid, 'Ligada a ' + pub.itemId + (pub.variacionId ? ' variación ' + pub.variacionId : ''), 'pepito'),
      updatedAt: fb().marcaTiempo(), updatedBy: u.uid || ''
    };
  });
  if (!ok) throw new ErrorUsuario('Esa pieza ya no existe.');
  datos.olvidarCache();
  return resumen;
}

// ── Entradas del día y pendientes (consultas puntuales: nunca se lee todo el inventario) ──
const VISTAS = {
  etiquetar: 'Pendientes de etiquetar', fotografiar: 'Pendientes de fotografiar', validar: 'Pendientes de validar', publicar: 'Pendientes de publicar',
  publicadas: 'Publicadas', reservadas: 'Reservadas', salidas: 'Salidas del día', alertas: 'Incidencias y devoluciones'
};
const DE_ETAPA = { etiquetar: ['recibida', 'limpia'], fotografiar: ['etiquetada', 'limpia'], validar: ['fotos_listas', 'con_fotos'], publicar: ['validada'], publicadas: ['publicada'], reservadas: ['reservada'] };
const PENDIENTES = ['etiquetar', 'fotografiar', 'validar', 'publicar'];
const TOPE = 200;

function diaDe(fecha) {
  const f = limpio(fecha, 10) || datos.fechaISO(new Date());
  // Ciudad de México: UTC-6 todo el año
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(f) ? Date.parse(f + 'T00:00:00-06:00') : NaN;
  if (!Number.isFinite(desde)) throw new ErrorUsuario('La fecha va como AAAA-MM-DD.');
  return { fecha: f, desde, hasta: desde + 86400000 };
}

const renglon = p => definidos({ sku: p.sku || p.codigo, descripcion: p.descripcion, etapa: piezas.nombreEtapa(piezas.etapaDe(p)), estado: p.estadoPieza || undefined, ubicacion: p.ubicacion || undefined,
  etiqueta_pendiente: p.etiquetaPendiente === true || undefined, recibida_por: p.recibidoPor || undefined,
  recibida: p.recibidoEn ? new Date(p.recibidoEn).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : undefined,
  motivo: p.incidencia ? p.incidencia.motivo : undefined, orden: p.reserva && p.reserva.orden ? p.reserva.orden : undefined, disponible: piezas.disponible(p) });

async function deVista(vista, fecha) {
  if (vista === 'salidas') { const d = diaDe(fecha); return (await fb().rango('productos', 'salidaEn', d.desde, d.hasta, TOPE)).filter(p => p.sku); }
  if (vista === 'alertas') return (await fb().rango('productos', 'incidencia.fecha', 1, SIEMPRE, TOPE)).filter(p => p.sku);
  const lista = [];
  for (const e of DE_ETAPA[vista]) lista.push(...await fb().buscarIgual('productos', 'etapaPieza', e, TOPE));
  // En los pendientes solo cuenta lo que sigue en el almacén
  return lista.filter(p => p.sku && piezas.etapaDe(p) === DE_ETAPA[vista][0] && (!PENDIENTES.includes(vista) || Number(p.stock) > 0));
}

async function entradas(u, a = {}) {
  if (!puedeVer(u)) throw new ErrorUsuario('Tu rol no puede ver el almacén.');
  const vista = a.vista || 'hoy';
  const maximo = 40;
  const armar = lista => { const l = lista.filter(p => !p.archivado).sort((x, y) => (y.recibidoEn || 0) - (x.recibidoEn || 0)); return { total: l.length, piezas: l.slice(0, maximo).map(renglon), hay_mas: l.length > maximo || undefined }; };
  if (vista === 'hoy') {
    const d = diaDe(a.fecha);
    const lista = (await fb().rango('productos', 'recibidoEn', d.desde, d.hasta, TOPE)).filter(p => p.sku);
    return definidos(Object.assign({ vista: 'Entradas del ' + d.fecha, por_etiquetar: lista.filter(p => !p.archivado && piezas.etapaDe(p) === 'recibida').length }, armar(lista)));
  }
  if (vista === 'pendientes') {
    const r = {};
    for (const v of PENDIENTES) r[v] = armar(await deVista(v));
    return { vista: 'Pendientes', listas: r };
  }
  if (!VISTAS[vista]) throw new ErrorUsuario('Puedo ver: hoy, pendientes, ' + Object.keys(VISTAS).join(', ') + '.');
  return definidos(Object.assign({ vista: VISTAS[vista] }, armar(await deVista(vista, a.fecha))));
}

module.exports = { puede, puedeVer, conHistorial, planear, cambiarEtapa, reservar, confirmarSalida, ligarPublicacion, leerPublicacion, entradas, VISTAS };
