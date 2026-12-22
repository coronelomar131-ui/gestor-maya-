// Maya Check (la lógica está en mcp/checador.js; la página de registro es /checar.html y el panel, /diseno/checador.js).
// Todo por POST { accion, ... }:
//   Sin sesión (enlace de WhatsApp):  token_info · validar        (el token de un solo uso es la llave)
//   Sin sesión (app del teléfono):    app_ligar (código de alta) · app_estado · app_reto · app_checar (firmado con la llave del teléfono)
//   Con sesión del gestor:            mio (lo propio del colaborador)
//   Encargados y Dirección:           tablero · reporte · incidencias · incidencia_crear · empleados · config
//   Solo Dirección:                   incidencia_resolver · empleado_guardar · config_guardar · cerrar_mes · enviar_resumen · purgar_anterior
const acceso = require('../mcp/acceso');
const mc = require('../mcp/checador');
const wa = require('../mcp/whatsapp');
const avisos = require('../mcp/avisos');

function cuerpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch (e) { return {}; }
}
function responder(res, status, datos) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(datos);
}
const enviar = (tel, texto) => (wa.configurado() ? wa.enviarTexto(tel, texto) : Promise.resolve(null));

// Cada registro nuevo (entrada, salida o revisión) también les llega a todos los de Dirección: el mismo recibo, con el
// nombre. Va por avisos.avisar: campanita del gestor + WhatsApp (respeta "avisos al momento" de cada quien; fuera de
// las 24 horas usa la plantilla o queda guardado para cuando escriban). A quien registró no se le repite.
async function avisarDireccion(r, telEmpleado) {
  if (!r || !r.recibo || r.repetido) return r;
  try {
    const para = (await mc.destinatarios()).filter(u => u.rol === 'admin' && (!telEmpleado || u.whatsapp10 !== telEmpleado));
    const aviso = { tipo: 'momento', titulo: 'Maya Check: ' + (r.recibo.nombre || '') + ' · ' + r.recibo.tipo, texto: mc.textoRecibo(r.recibo) };
    await Promise.race([Promise.all(para.map(p => avisos.avisar(p, aviso).catch(() => null))), new Promise(ok => setTimeout(ok, 5000))]);
  } catch (e) { console.error('maya check: aviso a Dirección', e.message); }
  return r;
}

async function enviarResumen(quien, d) {
  const t = await mc.textoMensual(quien, d);
  const para = await mc.destinatarios();
  const r = [];
  for (const p of para.filter(u => u.rol === 'admin')) r.push(await avisos.avisar(p, { tipo: 'momento', titulo: t.titulo, texto: t.texto }));
  return { ok: true, enviados: r };
}

const CON_SESION = {
  mio: q => mc.mio(q),
  tablero: (q, d) => mc.tablero(q, d),
  reporte: (q, d) => mc.reporte(q, d),
  incidencias: (q, d) => mc.listarIncidencias(q, d),
  incidencia_crear: (q, d) => mc.crearIncidencia(q, d),
  incidencia_resolver: (q, d) => mc.resolverIncidencia(q, d),
  empleados: q => mc.listarEmpleados(q),
  empleado_guardar: (q, d) => mc.guardarEmpleado(q, d),
  config: (q, d, req) => mc.verConfig(q, req),
  config_guardar: (q, d) => mc.guardarConfig(q, d),
  cerrar_mes: (q, d) => mc.cerrarMes(q, d),
  enviar_resumen: (q, d) => enviarResumen(q, d),
  purgar_anterior: (q, d) => mc.purgarAnterior(q, d),
  borrar_registros: (q, d) => mc.borrarRegistros(q, d),
  borrar_registro: (q, d) => mc.borrarRegistro(q, d),
  borrar_incidencia: (q, d) => mc.borrarIncidencia(q, d),
  borrar_empleado: (q, d) => mc.borrarEmpleado(q, d),
  probar_ubicacion: (q, d, req) => mc.probarUbicacion(q, d, req),
  agregar_red: (q, d) => mc.agregarRed(q, d),
  alta_crear: (q, d) => mc.crearAlta(q, d),
  quitar_telefono: (q, d) => mc.quitarTelefono(q, d)
};

module.exports = async (req, res) => {
  if (req.method !== 'POST') return responder(res, 405, { error: 'Usa POST' });
  try {
    const d = cuerpo(req) || {};
    const accion = String(d.accion || '');
    if (accion === 'token_info') return responder(res, 200, await mc.infoToken(d));
    if (accion === 'validar') return responder(res, 200, await mc.validar(d, req, enviar).then(r => avisarDireccion(r, r.recibo && r.recibo._tel)));
    // App en el teléfono (sin sesión: el teléfono se identifica con su llave ligada por el código de alta)
    if (accion === 'app_ligar') return responder(res, 200, await mc.ligarTelefono(d));
    if (accion === 'app_estado') return responder(res, 200, await mc.appEstado(d));
    if (accion === 'app_reto') return responder(res, 200, await mc.appReto(d));
    if (accion === 'app_checar') return responder(res, 200, await mc.appChecar(d, req, enviar).then(r => avisarDireccion(r, r.recibo && r.recibo._tel)));
    if (!Object.prototype.hasOwnProperty.call(CON_SESION, accion)) return responder(res, 400, { error: 'Acción no válida' });
    const quien = await acceso.porToken(req);
    if (!quien) return responder(res, 401, { error: 'Inicia sesión de nuevo' });
    quien.nombre = String(quien.nombre || quien.email || 'Usuario').slice(0, 80);
    return responder(res, 200, await CON_SESION[accion](quien, d, req));
  } catch (e) {
    if (e && e.status) return responder(res, e.status, { error: e.message, motivo: e.motivo || '', puedeRevision: !!e.puedeRevision, distancia: e.distancia == null ? null : e.distancia });
    console.error('maya check:', e);
    if (e && (e.code === 8 || /RESOURCE_EXHAUSTED|quota/i.test(e.message || ''))) return responder(res, 503, { error: 'Por hoy se acabó la cuota gratis de Firebase. Avísale a Dirección para un registro manual.', motivo: 'cuota' });
    return responder(res, 500, { error: 'Maya Check no pudo responder. Inténtalo de nuevo.' });
  }
};
