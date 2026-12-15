// Checador: entradas y salidas del equipo (la lógica está en mcp/checador.js; la pantalla, en public/diseno/checador.js).
// Todo por POST { accion, ... }:
//   Cualquier persona con sesión:  reto (da el gesto de la foto) · estado · checar · probar (revisa sin checar) · falla (algo falló en su aparato)
//   Solo Dirección:                admin_config · admin_guardar · admin_oficina · admin_red · admin_liberar · admin_kiosco · admin_corregir · admin_reporte · admin_foto
//                                  admin_pc (marcar o quitar la computadora fija) · admin_pc_reto · admin_pc_latido
//                                  admin_nfc (crear, cambiar, quitar o ver la tarjeta NFC de una oficina)
//   Pantalla de la oficina:        codigos (con sesión de Dirección, o con el enlace de pantalla, que no sirve para nada más)
const acceso = require('../mcp/acceso');
const checador = require('../mcp/checador');
const wa = require('../mcp/whatsapp');

// Recibo por WhatsApp (Maya Check): "Entrada registrada 07:57 | Puntual | Folio MC-…". Si la persona no tiene
// WhatsApp en su perfil o no ha escrito en 24 horas, no llega y no pasa nada: el registro ya quedó guardado.
async function mandarRecibo(quien, r) {
  if (!r || !r.recibo || r.repetido || !quien.whatsapp10 || !wa.configurado()) return;
  const envio = wa.enviarTexto(quien.whatsapp10, '✅ ' + checador.textoRecibo(r.recibo)).catch(() => null);
  await Promise.race([envio, new Promise(ok => setTimeout(ok, 4000))]);
}

const ADMIN = {
  admin_config: checador.adminConfig, admin_guardar: checador.adminGuardar, admin_oficina: checador.adminOficina, admin_red: checador.adminRed, admin_liberar: checador.adminLiberar,
  admin_kiosco: checador.adminKiosco, admin_corregir: checador.adminCorregir, admin_reporte: checador.adminReporte, admin_foto: checador.adminFoto,
  admin_pc: checador.adminPc, admin_pc_reto: checador.adminPcReto, admin_pc_latido: checador.adminPcLatido,
  admin_nfc: checador.adminNfc
};

function cuerpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch (e) { return {}; }
}
function responder(res, status, datos) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(datos);
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return responder(res, 405, { error: 'Usa POST' });
  try {
    const d = cuerpo(req) || {};
    const accion = String(d.accion || '');
    if (accion === 'codigos' && d.kiosco !== undefined) return responder(res, 200, await checador.codigos(null, String(d.kiosco)));

    const quien = await acceso.porToken(req);
    if (!quien) return responder(res, 401, { error: 'Inicia sesión de nuevo' });
    // El nombre sale del perfil, que la app puede cambiar: siempre texto corto
    quien.nombre = (typeof quien.nombre === 'string' && checador.texto(quien.nombre, 80)) || checador.texto(quien.email, 80) || 'Usuario';
    if (accion === 'reto') return responder(res, 200, await checador.reto(quien, d));
    if (accion === 'estado') return responder(res, 200, await checador.estado(quien));
    if (accion === 'checar') {
      const r = await checador.checar(quien, d, req);
      await mandarRecibo(quien, r);
      return responder(res, 200, r);
    }
    if (accion === 'probar') return responder(res, 200, await checador.probar(quien, d, req));
    if (accion === 'falla') return responder(res, 200, await checador.fallaAparato(quien, d));
    if (accion === 'codigos') return responder(res, 200, await checador.codigos(quien));
    if (Object.prototype.hasOwnProperty.call(ADMIN, accion)) {
      if (quien.rol !== 'admin') return responder(res, 403, { error: 'Esto es solo de Dirección', motivo: 'permiso' });
      return responder(res, 200, await ADMIN[accion](quien, d, req));
    }
    return responder(res, 400, { error: 'Acción no válida' });
  } catch (e) {
    if (e && e.status) return responder(res, e.status, { error: e.message, motivo: e.motivo || '', distancia: e.distancia });
    console.error('checador:', e);
    if (e && (e.code === 8 || /RESOURCE_EXHAUSTED|quota/i.test(e.message || ''))) {
      return responder(res, 503, { error: 'Por hoy se acabó la cuota gratis de Firebase. Avísale a Dirección tu hora para que la capture mañana.', motivo: 'cuota' });
    }
    return responder(res, 500, { error: 'El checador no pudo responder. Inténtalo de nuevo.' });
  }
};
