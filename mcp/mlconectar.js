// Conectar o cambiar la cuenta de Mercado Libre (solo Dirección; lo llama api/ml.js).
// El permiso (state) va firmado, es de la persona que lo pidió y sirve una sola vez. Si la cuenta autorizada no es la
// que está conectada, no se activa nada hasta que Dirección lo confirme.
const crypto = require('crypto');
const { fb } = require('./firebase');
const ml = require('./mltoken');

const VIDA_ESTADO = 30 * 60000;
const VIDA_PENDIENTE = 20 * 60000;
// Los permisos de un solo uso van en ml_tokens (cerrada al navegador), con un nombre que no es de ninguna cuenta
const idEstado = nonce => '_estado_' + nonce;
const problema = (mensaje, extra) => Object.assign(new Error(mensaje), { http: 400 }, extra);

const firmar = (nonce, exp, uid) => crypto.createHmac('sha256', ml.secreto()).update(['ml-state', nonce, exp, uid].join('|')).digest('hex').slice(0, 40);

async function urlDeConexion(usuario, redirectUri) {
  if (!ml.secreto()) throw problema('Falta la variable ML_SECRET_KEY en Vercel.', { http: 500 });
  const nonce = crypto.randomBytes(16).toString('hex');
  const exp = Date.now() + VIDA_ESTADO;
  await fb().guardar('ml_tokens', idEstado(nonce), { uid: usuario.uid, exp });
  // Limpieza de permisos que nadie usó
  fb().anteriores('ml_tokens', 'exp', Date.now()).then(l => Promise.all(l.filter(d => d.id.startsWith('_estado_')).map(d => fb().borrar('ml_tokens', d.id)))).catch(() => {});
  const state = nonce + '.' + exp + '.' + firmar(nonce, exp, usuario.uid);
  return 'https://auth.mercadolibre.com.mx/authorization?response_type=code&client_id=' + encodeURIComponent(ml.appId()) +
    '&redirect_uri=' + encodeURIComponent(redirectUri) + '&state=' + state;
}

async function usarEstado(state, usuario) {
  const malo = () => problema('Este permiso para conectar Mercado Libre ya no es válido. Toca "Conectar ML" otra vez.', { codigo: 'state_invalido' });
  const m = /^([0-9a-f]{32})\.(\d{10,16})\.([0-9a-f]{40})$/.exec(String(state || ''));
  if (!m || !ml.secreto()) throw malo();
  const [, nonce, exp, firma] = m;
  if (Number(exp) < Date.now() || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(firmar(nonce, Number(exp), usuario.uid)))) throw malo();
  const guardado = await fb().tomar('ml_tokens', idEstado(nonce)); // se lee y se borra a la vez: una sola vez
  if (!guardado || guardado.uid !== usuario.uid) throw malo();
}

async function reintentar(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (i >= 3) throw e;
      await new Promise(r => setTimeout(r, ml.ritmo.guardado[i] || 0));
    }
  }
}

// La cuenta con la que se está trabajando hoy
async function anterior() {
  const c = await ml.candidatas();
  // Aunque ya no estén sus llaves, la marca del importador o la de la pantalla dicen cuál era
  const id = (c.servidor && c.servidor.mlUserId) || c.ids[0] || (c.cfg && c.cfg.mlUserId) || (c.global && c.global.mlUserId) || null;
  if (!id) return null;
  const doc = await ml.leerToken(id);
  const pantalla = (await fb().obtener('config', 'ml_global')) || {};
  return { mlUserId: String(id), nickname: (doc && doc.nickname) || (String(pantalla.mlUserId) === String(id) && pantalla.nickname) || '' };
}

async function conectar({ code, state, usuario, redirectUri }) {
  if (!code || typeof code !== 'string') throw problema('Mercado Libre no mandó el código de autorización. Toca "Conectar ML" otra vez.');
  await usarEstado(state, usuario);
  const { ok, status, j } = await ml.pedirToken({ grant_type: 'authorization_code', client_id: ml.appId(), client_secret: ml.secreto(), code, redirect_uri: redirectUri });
  if (!ok) {
    console.error('ML exchange:', status, j.error || '');
    if (j.error === 'invalid_grant') throw problema('El permiso de Mercado Libre venció o ya se usó. Toca "Conectar ML" otra vez y termina sin esperar.');
    if (/invalid_operator_user_id/.test((j.error || '') + (j.message || ''))) throw problema('Esa cuenta es de colaborador. Entra a Mercado Libre con la cuenta principal (administradora) y vuelve a intentar.');
    throw problema('Mercado Libre no aceptó la conexión (' + (j.message || j.error || status || 'sin respuesta') + '). La conexión anterior sigue igual.');
  }
  let id = j.user_id ? String(j.user_id) : '', nickname = '';
  try {
    // Sin renovar: un 401 aquí no debe tocar las llaves ya guardadas de esa cuenta
    const yo = await ml.pedir('/users/me', { token: j.access_token, mlUserId: id }, { limite: Date.now() + 15000, intentos: 2, renovar: false });
    id = String(yo.id || id);
    nickname = String(yo.nickname || '');
  } catch (e) {
    console.error('ML users/me:', e.message);
  }
  if (!/^\d{1,20}$/.test(id)) throw problema('Mercado Libre no dijo qué cuenta es. Inténtalo de nuevo.');
  const tokens = {
    access_token: j.access_token,
    refresh_token: j.refresh_token || null,
    expires_at: new Date(Date.now() + (Number(j.expires_in) || 21600) * 1000)
  };
  const previa = await anterior();
  if (previa && previa.mlUserId !== id) {
    const confirmacion = crypto.randomBytes(16).toString('hex');
    const pendiente = Object.assign({ confirmacion, uid: usuario.uid, creado: Date.now(), nickname }, tokens);
    const doc = await ml.leerToken(id);
    await reintentar(() => (doc ? fb().actualizar('ml_tokens', id, { pendiente }) : fb().guardar('ml_tokens', id, { pendiente })));
    return { requiereConfirmacion: true, mlUserId: id, nickname, anterior: previa, confirmacion };
  }
  await activar(id, tokens, nickname, usuario, previa);
  return { success: true, mlUserId: id, nickname };
}

async function pendienteDe(mlUserId, confirmacion, usuario) {
  const doc = await ml.leerToken(mlUserId);
  const p = doc && doc.pendiente;
  if (!p || p.confirmacion !== confirmacion || p.uid !== usuario.uid) throw problema('Ese cambio de cuenta ya no está pendiente. Toca "Conectar ML" otra vez.');
  return { doc, p };
}

async function confirmar({ mlUserId, confirmacion, usuario }) {
  const id = String(mlUserId || '');
  const { p } = await pendienteDe(id, confirmacion, usuario);
  if (Date.now() - p.creado > VIDA_PENDIENTE) throw problema('Pasó demasiado tiempo. Toca "Conectar ML" otra vez.');
  const previa = await anterior();
  await activar(id, { access_token: p.access_token, refresh_token: p.refresh_token, expires_at: p.expires_at }, p.nickname, usuario, previa);
  return { success: true, mlUserId: id, nickname: p.nickname };
}

async function cancelar({ mlUserId, confirmacion, usuario }) {
  const id = String(mlUserId || '');
  const { doc } = await pendienteDe(id, confirmacion, usuario);
  if (ml.tieneToken(doc)) await fb().actualizar('ml_tokens', id, { pendiente: null });
  else await fb().borrar('ml_tokens', id);
  return { success: true };
}

async function activar(id, tokens, nickname, usuario, previa) {
  const cambia = !!(previa && previa.mlUserId !== id);
  const ahora = new Date();
  const doc = Object.assign({}, await ml.leerToken(id));
  delete doc.pendiente;
  await reintentar(() => fb().guardar('ml_tokens', id, Object.assign(doc, tokens, { nickname: nickname || doc.nickname || '', created_at: ahora, updated_at: ahora, renovando: null, reconectar: false })));
  const servidor = await ml.leerCuenta();
  // Se anota qué publicaciones había ANTES de activar la cuenta nueva: solo esas se quitan después. Así no se borra
  // lo que otro equipo sincronice de la cuenta nueva mientras tanto.
  const viejas = cambia ? await fb().leerColeccion('ml_productos').catch(e => { console.error('ML: ml_productos', e.message); return []; }) : [];
  // Primero la cuenta activa (con "desde"): si algo falla después, el importador ya no mira antes del cambio
  await reintentar(() => ml.guardarCuenta({ mlUserId: id, desde: cambia ? ahora.getTime() : (servidor && String(servidor.mlUserId) === id && servidor.desde) || 0, fecha: ahora, por: usuario.uid }));
  if (cambia) {
    // La cuenta nueva importa ventas desde este momento; las notas ya registradas no se tocan
    const cfg = (await fb().obtener('config', 'ml_importacion').catch(() => null)) || {};
    await reintentar(() => fb().guardar('config', 'ml_importacion', { ultimaOrden: ahora, ultimaRevision: ahora, importadas: cfg.importadas || 0, mlUserId: id }))
      .catch(e => console.error('ML: config/ml_importacion', e.message));
  }
  await reintentar(() => ml.copiarAPantalla(id, { nickname: nickname || '', conectadoEn: ahora })).catch(e => console.error('ML: config/ml_global', e.message));
  if (cambia) await limpiarCache(viejas).catch(e => console.error('ML: no se limpió la copia de publicaciones', e.message));
}

// Quita la copia de publicaciones de la cuenta anterior (se vuelve a llenar sola). Si no alcanza el tiempo, la
// siguiente sincronización de la pantalla termina de quitarlas. Las huellas se borran antes (por si se corta) y
// después (por si alguien sincronizó mientras tanto): así la siguiente sincronización compara contra lo guardado.
async function limpiarCache(viejas, plazo = 25000) {
  const limite = Date.now() + plazo;
  const olvidar = () => Promise.all([fb().borrar('config', 'ml_firmas'), fb().borrar('config', 'ml_ultima_sync')]);
  await olvidar();
  for (let i = 0; i < viejas.length && Date.now() < limite; i += 40) {
    await Promise.all(viejas.slice(i, i + 40).map(p => fb().borrar('ml_productos', p.id)));
  }
  await olvidar();
}

// Para la pantalla: qué cuenta está activa y si hay que reconectar (no llama a Mercado Libre)
async function estado() {
  const c = await ml.candidatas();
  const id = c.ids[0];
  if (!id) return { conectado: false, mlUserId: null, necesitaReconectar: false };
  const doc = (await ml.leerToken(id)) || {};
  const pantalla = (await fb().obtener('config', 'ml_global')) || {};
  if (c.fija && (String(pantalla.mlUserId) !== id || pantalla.activo !== true)) await ml.copiarAPantalla(id, { nickname: doc.nickname || '' }).catch(() => {});
  const necesita = !!doc.reconectar || (!doc.refresh_token && !ml.vigente(doc, 0));
  return { conectado: true, mlUserId: id, nickname: doc.nickname || (String(pantalla.mlUserId) === id && pantalla.nickname) || '', necesitaReconectar: necesita };
}

module.exports = { urlDeConexion, conectar, confirmar, cancelar, estado, limpiarCache };
