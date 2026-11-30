const acceso = require('../mcp/acceso');
const roles = require('../public/diseno/roles.js');
const ml = require('../mcp/mltoken');
const conexion = require('../mcp/mlconectar');
const publicaciones = require('../mcp/mlpublicaciones');

if (!process.env.ML_SECRET_KEY) console.error('⚠️ ML_SECRET_KEY no configurada en variables de entorno');
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://gestor-maya.vercel.app';
const ML_REDIRECT_URI = process.env.ML_REDIRECT_URI || `${FRONTEND_URL}/callback`;

// Qué rol puede cada acción (roles.js). El inventario lo consulta todo el equipo: cada sesión ayuda a refrescar la
// caché compartida ml_productos. Órdenes y cambios son solo de quien tiene el módulo Mercado Libre. Conectar o cambiar
// de cuenta es solo de Dirección.
const conModuloML = rol => roles.puedeModulo(rol, 'mercadolibre');
const delEquipo = rol => roles.PERMISOS_MCP.inventario_consulta.includes(rol);
const direccion = rol => rol === 'admin';
const PERMISOS = {
  cuenta: delEquipo,
  inventory: delEquipo,
  ordenes: conModuloML,
  productos: conModuloML,
  sync: conModuloML,
  'login-url': direccion,
  exchange: direccion,
  'confirmar-cuenta': direccion,
  'cancelar-cuenta': direccion
};
const SOLO_POST = ['sync', 'exchange', 'confirmar-cuenta', 'cancelar-cuenta'];

// Solo se mandan a ML los campos recibidos: cantidad entera >= 0 y precio > 0
function validarCambio(quantity, price) {
  const numero = v => (typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN);
  const cambios = {};
  if (quantity !== undefined) {
    const n = numero(quantity);
    if (!Number.isInteger(n) || n < 0) return { error: 'La cantidad debe ser un número entero, de 0 en adelante' };
    cambios.available_quantity = n;
  }
  if (price !== undefined) {
    const n = numero(price);
    if (!Number.isFinite(n) || n <= 0) return { error: 'El precio debe ser un número mayor a cero' };
    cambios.price = n;
  }
  if (!Object.keys(cambios).length) return { error: 'No hay ningún cambio que enviar' };
  return { cambios };
}

// Solo "token_expired" cuando de verdad hay que reconectar; lo demás se explica tal cual
function responderError(res, error) {
  if (error.reconectar) return res.status(401).json({ error: 'token_expired', reconectar: true, message: error.message });
  if (error.status === 429) return res.status(429).json({ error: 'Mercado Libre está saturado. Espera un par de minutos e inténtalo de nuevo.' });
  return res.status(error.http || (error.pasajero || error.status ? 502 : 500)).json({ error: error.data?.message || error.message });
}

// Notificaciones de ML: se contesta rápido, pero no antes de tener el token guardado (si Vercel congela la función a
// media renovación se pierde el refresh_token, que es de un solo uso)
async function atenderNotificacion(cuerpo) {
  let listo;
  const conToken = new Promise(r => { listo = r; });
  const trabajo = require('../mcp/mercadolibre').notificacion(cuerpo, { alTenerToken: listo })
    .then(r => console.log('ML notificación:', JSON.stringify(r)))
    .catch(e => console.error('ML notificación:', e.message));
  let reloj;
  await Promise.race([conToken, trabajo, new Promise(r => { reloj = setTimeout(r, 25000); })]);
  clearTimeout(reloj);
}

module.exports = async function handler(req, res) {
  try {
    // Notificaciones de Mercado Libre (URL de callbacks de la app, tema orders_v2)
    if (req.method === 'POST' && req.body && req.body.topic && req.body.resource) {
      await atenderNotificacion(req.body);
      return res.status(200).json({ ok: true });
    }
    const params = { ...req.query, ...(req.body || {}) };
    const { action, mlUserId, itemId, quantity, price, code, state, confirmacion } = params;

    // ── Todo necesita sesión del gestor y un rol con permiso ──
    const usuario = await acceso.porToken(req);
    if (!usuario) return res.status(401).json({ error: 'Inicia sesión de nuevo' });
    if (!Object.prototype.hasOwnProperty.call(PERMISOS, action)) return res.status(400).json({ error: 'Invalid action' });
    if (!PERMISOS[action](usuario.rol)) {
      return res.status(403).json({ error: PERMISOS[action] === direccion ? 'Solo Dirección puede conectar o cambiar la cuenta de Mercado Libre' : 'Tu rol no tiene permiso para esto en Mercado Libre' });
    }
    if (SOLO_POST.includes(action) && req.method !== 'POST') return res.status(405).json({ error: 'Usa POST' });
    // Van dentro de direcciones de ML y de Firestore: solo con su formato
    if (mlUserId && !/^\d{1,20}$/.test(String(mlUserId))) return res.status(400).json({ error: 'Usuario de Mercado Libre no válido' });

    try {
      // ── Conexión ──
      if (action === 'cuenta') return res.status(200).json(Object.assign({ success: true }, await conexion.estado()));
      if (action === 'login-url') return res.status(200).json({ loginUrl: await conexion.urlDeConexion(usuario, ML_REDIRECT_URI) });
      if (action === 'exchange') return res.status(200).json(await conexion.conectar({ code, state, usuario, redirectUri: ML_REDIRECT_URI }));
      if (action === 'confirmar-cuenta') return res.status(200).json(await conexion.confirmar({ mlUserId, confirmacion, usuario }));
      if (action === 'cancelar-cuenta') return res.status(200).json(await conexion.cancelar({ mlUserId, confirmacion, usuario }));

      if (action === 'sync') {
        if (!/^[A-Za-z]{3}\d{1,20}$/.test(String(itemId))) return res.status(400).json({ error: 'Publicación no válida' });
        const { cambios, error: invalido } = validarCambio(quantity, price);
        if (invalido) return res.status(400).json({ error: invalido });
        const sesion = await ml.tokenActivo();
        if (mlUserId && String(mlUserId) !== sesion.mlUserId) return res.status(409).json({ error: 'La cuenta de Mercado Libre cambió. Actualiza la página e inténtalo de nuevo.' });
        try {
          const data = await ml.pedir(`/items/${itemId}`, sesion, { metodo: 'PUT', cuerpo: cambios });
          console.log('ML sync:', itemId, JSON.stringify(cambios), 'por', usuario.email);
          return res.status(200).json({ success: true, data });
        } catch (error) {
          console.error('Sync error:', error.message);
          if (error.reconectar) throw error;
          const detalle = error.data?.cause?.[0]?.message || error.data?.message || error.message;
          return res.status(500).json({ error: 'Mercado Libre no aceptó el cambio: ' + detalle });
        }
      }

      // Siempre la cuenta activa del servidor: el mlUserId que mande una pestaña vieja no se usa
      const sesion = await ml.tokenActivo();

      // ── Inventario completo (activas + pausadas = todas las vendibles) ──
      if (action === 'inventory') {
        const r = await publicaciones.leerInventario(sesion);
        const items = r.crudos.map(publicaciones.resumir).filter(p => !p.status || p.status === 'active' || p.status === 'paused');
        console.log(`Inventory total: ${items.length}${r.incompleta ? ' (incompleta: ' + r.motivos.join('; ') + ')' : ''}`);
        // Las pantallas anteriores (sin v=2) borrarían lo que falte: a ellas no se les entrega una lista a medias
        if (r.incompleta && (String(params.v) !== '2' || !items.length)) {
          return res.status(502).json({ error: 'Mercado Libre no entregó la lista completa; no se cambió nada. Inténtalo en unos minutos (si sigue, actualiza la página).' });
        }
        return res.status(200).json({ success: true, mlUserId: sesion.mlUserId, count: items.length, items, incompleta: r.incompleta, esperados: r.esperados });
      }

      // ── Órdenes recientes ──
      if (action === 'ordenes') {
        const data = await ml.pedir(`/orders/search?seller=${sesion.mlUserId}&sort=date_desc&limit=20`, sesion);
        return res.status(200).json({ success: true, mlUserId: sesion.mlUserId, count: data.results?.length || 0, results: data.results || [] });
      }

      // ── Legacy: productos (se conserva por compatibilidad) ──
      const lista = await ml.pedir('/users/me/items/search?limit=100', sesion);
      const ids = lista.results || [];
      const productos = [];
      for (let i = 0; i < ids.length; i += 20) {
        productos.push(...(await publicaciones.detalle(ids.slice(i, i + 20), sesion, Date.now() + 15000)).values());
      }
      return res.status(200).json({ success: true, total: productos.length, productos });
    } catch (error) {
      console.error('ML ' + action + ':', error.message);
      return responderError(res, error);
    }
  } catch (error) {
    console.error('Handler error:', error.message);
    res.status(500).json({ error: error.message });
  }
};
