// Cuenta de Mercado Libre en la pantalla: conectar y cambiar de cuenta (solo Dirección), terminar la conexión al
// regresar de Mercado Libre (aunque haya que iniciar sesión primero) y avisar cuando la conexión se cae.
// La cuenta activa la decide el servidor (/api/ml?action=cuenta). Se carga después de seguridad.js.

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const aviso = (mensaje, tipo) => window.toast && window.toast(String(mensaje).replace(/</g, '‹').replace(/>/g, '›'), tipo);
const LLAVE = 'ml_oauth';           // lo que dejó el regreso de Mercado Libre (script de entrada de index.html)
const VIDA_CODIGO = 10 * 60 * 1000; // el código de Mercado Libre vence pronto

const usuarioActual = () => window.auth && window.auth.currentUser;
// La app está a la vista solo cuando ya se leyó el perfil (y con él el rol). Antes de eso #app está oculta por la hoja de
// estilos, sin atributo style, y el rol todavía es el de arranque ("vendedor").
const dentro = () => { const app = document.getElementById('app'); return !!(usuarioActual() && app && getComputedStyle(app).display !== 'none'); };
const esDireccion = () => window.currentRole === 'admin';
const puedeML = () => (window.mayaRoles ? window.mayaRoles.puedeModulo(window.currentRole, 'mercadolibre') : esDireccion());

async function api(accion, datos) {
  const u = usuarioActual();
  if (!u) throw new Error('Inicia sesión de nuevo');
  const headers = { Authorization: 'Bearer ' + await u.getIdToken() };
  let r;
  try {
    r = datos
      ? await window.fetch('/api/ml', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify(Object.assign({ action: accion }, datos)) })
      : await window.fetch('/api/ml?action=' + accion, { headers });
  } catch (e) {
    throw new Error('No hay conexión. Revisa tu internet.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.message || j.error || 'No se pudo (error ' + r.status + ')');
  return j;
}

// ── Cuenta activa ──
let recordada = null; // { id, hasta }
sessionStorage.removeItem('ml_user_id_cache'); // las pestañas ya no se quedan con una cuenta vieja

window.obtenerMLUserId = async function () {
  if (recordada && recordada.hasta > Date.now()) return recordada.id;
  for (let i = 0; i < 100 && !usuarioActual(); i++) await new Promise(r => setTimeout(r, 50));
  try {
    const c = await api('cuenta');
    pintarEstado(c);
    recordada = { id: c.conectado ? c.mlUserId : null, hasta: Date.now() + 30000 };
    return recordada.id;
  } catch (e) {
    console.warn('Cuenta de Mercado Libre:', e.message);
    try {
      const d = await window.getDoc(window.doc(window.db, 'config', 'ml_global'));
      return d.exists() && d.data().activo ? d.data().mlUserId : null;
    } catch (x) { return null; }
  }
};

// ── Aviso de conexión caída ──
let avisoActual = '', cerrado = '';
function mostrarAviso(tipo, texto) {
  const clave = tipo + '|' + texto;
  avisoActual = clave;
  if (cerrado === clave) return;
  const referencia = document.getElementById('mod-mercadolibre');
  if (!referencia || !referencia.parentNode) return;
  let caja = document.getElementById('ml-aviso-conexion');
  if (caja && caja.dataset.clave === clave && caja.dataset.rol === String(window.currentRole)) return;
  if (!caja) {
    caja = document.createElement('div');
    caja.id = 'ml-aviso-conexion';
    caja.setAttribute('role', 'alert');
    referencia.parentNode.insertBefore(caja, referencia.parentNode.firstChild);
  }
  caja.dataset.clave = clave;
  caja.dataset.rol = String(window.currentRole);
  caja.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:12px 16px;margin:0 0 16px;border-radius:10px;font-size:14px;line-height:1.4;' +
    (tipo === 'caida' ? 'background:#7f1d1d;border:1px solid #f87171;color:#fff' : 'background:#78350f;border:1px solid #fbbf24;color:#fff');
  const accion = tipo !== 'caida' ? '' : esDireccion()
    ? '<button type="button" class="btn btn-primary btn-sm" style="width:auto;flex:0 0 auto;margin:0" data-ml-reconectar>Reconectar Mercado Libre</button>'
    : '<strong>Avísale a Dirección para que la reconecte.</strong>';
  caja.innerHTML = '<span style="flex:1;min-width:200px">' + (tipo === 'caida' ? '<strong>Mercado Libre está desconectado.</strong> ' : '') + esc(texto) + '</span>' + accion +
    '<button type="button" class="btn btn-secondary btn-sm" style="width:auto;flex:0 0 auto;margin:0" data-ml-cerrar>Cerrar</button>';
  caja.querySelector('[data-ml-cerrar]').onclick = () => { cerrado = clave; caja.remove(); };
  const r = caja.querySelector('[data-ml-reconectar]');
  if (r) r.onclick = () => window.loginMercadoLibre();
}
function quitarAviso() {
  avisoActual = cerrado = '';
  const caja = document.getElementById('ml-aviso-conexion');
  if (caja) caja.remove();
}
const CAIDA = 'Lo que ves es la última copia guardada; no se actualiza ni entran ventas hasta reconectar.';
function pintarEstado(c) {
  if (c.necesitaReconectar) mostrarAviso('caida', CAIDA);
  else if (avisoActual.startsWith('caida')) quitarAviso();
}

// Todas las respuestas de /api/ml pasan por aquí: si algo falla en segundo plano, se ve
const fetchPrevio = window.fetch;
window.fetch = async function (entrada, opciones) {
  const r = await fetchPrevio.call(window, entrada, opciones);
  try {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada), location.href);
    if (url.origin === location.origin && /^\/api\/ml\/?$/.test(url.pathname)) {
      const accion = url.searchParams.get('action') || (opciones && typeof opciones.body === 'string' ? JSON.parse(opciones.body).action : '');
      if (['inventory', 'ordenes', 'sync', 'productos'].includes(accion) && usuarioActual()) {
        r.clone().json().then(j => {
          if (j.error === 'token_expired') mostrarAviso('caida', CAIDA);
          else if (accion === 'inventory' && (!r.ok || j.error)) mostrarAviso('falla', 'No se pudo actualizar desde Mercado Libre; ves la última copia. ' + (j.error || ''));
          else if (accion === 'inventory' && j.incompleta) mostrarAviso('falla', 'Mercado Libre mandó la lista incompleta: se actualizó lo que llegó y no se borró nada.');
          else if (accion === 'inventory' || (accion === 'ordenes' && r.ok && avisoActual.startsWith('caida'))) quitarAviso();
        }).catch(() => {});
      }
    }
  } catch (e) { /* el aviso nunca debe romper la llamada */ }
  return r;
};

// ── Ventanas ──
function ventana(titulo, cuerpo, botones) {
  return new Promise(resolver => {
    const previa = document.getElementById('modal-ml-cuenta');
    if (previa) previa.remove();
    const v = document.createElement('div');
    v.id = 'modal-ml-cuenta';
    v.className = 'modal-overlay open';
    v.style.zIndex = '100000';
    v.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-label="' + esc(titulo) + '" style="max-width:480px">' +
      '<div class="modal-head"><h3>' + esc(titulo) + '</h3></div><div class="modal-body" style="line-height:1.5">' + cuerpo + '</div>' +
      // El primer botón es el de salir: es el que toca el botón Atrás del teléfono (movil.js busca data-ml-no)
      '<div class="modal-footer" style="flex-wrap:wrap">' + botones.map((b, i) => '<button type="button" class="btn ' + (b.principal ? 'btn-primary' : 'btn-secondary') + '" data-i="' + i + '"' + (i ? '' : ' data-ml-no') + '>' + esc(b.texto) + '</button>').join('') + '</div></div>';
    // Cambiar de módulo cierra todas las ventanas de la app: esta sigue abierta hasta que se conteste
    const sigue = new MutationObserver(() => { if (!v.classList.contains('open')) v.classList.add('open'); });
    v.addEventListener('click', e => {
      const b = e.target.closest('button[data-i]');
      if (!b) return;
      sigue.disconnect();
      v.remove();
      resolver(botones[Number(b.dataset.i)].valor);
    });
    document.body.appendChild(v);
    sigue.observe(v, { attributes: true, attributeFilter: ['class'] });
  });
}
const nombreCuenta = c => esc(c.nickname ? c.nickname + ' (número ' + c.mlUserId + ')' : 'número ' + c.mlUserId);

// ── Conectar o cambiar de cuenta ──
let abriendo = false;
window.loginMercadoLibre = async function () {
  if (!dentro()) return aviso('Inicia sesión de nuevo', 'error');
  if (!esDireccion()) return aviso('Solo Dirección puede conectar o cambiar la cuenta de Mercado Libre.', 'error');
  if (abriendo) return;
  abriendo = true;
  try {
    const c = await api('cuenta');
    if (c.conectado) {
      const seguir = await ventana('Conectar Mercado Libre',
        '<p>Ya hay una cuenta conectada: <strong>' + nombreCuenta(c) + '</strong>.</p>' +
        '<p style="margin-top:10px">Para <strong>reconectarla</strong>, entra en Mercado Libre con esa misma cuenta.</p>' +
        '<p style="margin-top:10px">Para <strong>cambiar de cuenta</strong>: primero toca "Importar ventas al gestor", luego cierra sesión en Mercado Libre y entra con la cuenta nueva (la principal, no un colaborador). Antes de cambiar se te pedirá confirmar.</p>',
        [{ texto: 'Cancelar', valor: false }, { texto: 'Continuar a Mercado Libre', valor: true, principal: true }]);
      if (!seguir) return;
    }
    const d = await api('login-url');
    window.location.href = d.loginUrl;
  } catch (e) {
    aviso(e.message, 'error');
  } finally {
    abriendo = false;
  }
};

// ── Regreso de Mercado Libre ──
function leerRegreso() {
  try { return JSON.parse(sessionStorage.getItem(LLAVE) || 'null'); } catch (e) { return null; }
}

function notaEnEntrada(texto) {
  const pantalla = document.getElementById('login-screen');
  let nota = document.getElementById('ml-nota-entrada');
  if (!texto) { if (nota) nota.remove(); return; }
  if (!pantalla || nota) return;
  nota = document.createElement('div');
  nota.id = 'ml-nota-entrada';
  nota.setAttribute('role', 'status');
  nota.style.cssText = 'position:fixed;left:16px;right:16px;top:12px;margin:0 auto;max-width:460px;z-index:100000;padding:12px 16px;border-radius:10px;background:#1E4F7A;border:1px solid #3BBCD4;color:#fff;font-size:14px;line-height:1.4;text-align:center';
  nota.textContent = texto;
  pantalla.appendChild(nota);
}

async function terminarConexion() {
  const regreso = leerRegreso();
  if (!regreso) return;
  const quitar = () => { sessionStorage.removeItem(LLAVE); notaEnEntrada(''); };
  const vencido = () => Date.now() - regreso.t > VIDA_CODIGO;
  if (!dentro()) notaEnEntrada('Para terminar de conectar Mercado Libre, inicia sesión ahora (tienes pocos minutos).');
  while (!dentro()) await new Promise(r => setTimeout(r, 300));
  const otraVez = [{ texto: 'Cerrar', valor: false }, { texto: 'Intentar otra vez', valor: true, principal: true }];
  const fallo = async mensaje => { if (await ventana('No se conectó Mercado Libre', '<p>' + esc(mensaje) + '</p>', esDireccion() ? otraVez : [otraVez[0]])) window.loginMercadoLibre(); };
  if (vencido()) {
    quitar();
    return fallo('Pasó demasiado tiempo desde que autorizaste en Mercado Libre. Vuelve a intentarlo.');
  }
  quitar(); // el código sirve una sola vez
  if (!esDireccion()) return fallo('Solo Dirección puede conectar Mercado Libre. Entra con la cuenta de Dirección y toca "Conectar ML".');
  if (regreso.error || !regreso.code) return fallo('Mercado Libre no dio el permiso' + (regreso.error ? ' (' + regreso.error + ')' : '') + '. La conexión anterior sigue igual.');
  aviso('Terminando de conectar Mercado Libre…', 'info');
  try {
    let r = await api('exchange', { code: regreso.code, state: regreso.state || '' });
    if (r.requiereConfirmacion) {
      const cambiar = await ventana('¿Cambiar de cuenta de Mercado Libre?',
        '<p>Hoy está conectada: <strong>' + nombreCuenta(r.anterior) + '</strong></p>' +
        '<p style="margin-top:8px">Acabas de autorizar OTRA: <strong>' + nombreCuenta(r) + '</strong></p>' +
        '<ul style="margin:12px 0 0 18px"><li>Se mostrarán las publicaciones de la cuenta nueva.</li><li>Las ventas se importarán desde este momento.</li>' +
        '<li>Las ventas ya registradas en el gestor se conservan.</li><li>Si faltan ventas por importar de la cuenta actual, elige "No cambiar" e impórtalas primero.</li></ul>',
        [{ texto: 'No cambiar', valor: false, principal: true }, { texto: 'Sí, cambiar de cuenta', valor: true }]);
      const datos = { mlUserId: r.mlUserId, confirmacion: r.confirmacion };
      if (!cambiar) {
        await api('cancelar-cuenta', datos);
        return aviso('No se cambió nada: sigue la cuenta de antes.', 'info');
      }
      aviso('Cambiando de cuenta, espera un momento sin cerrar la página…', 'info');
      r = await api('confirmar-cuenta', datos);
    }
    recordada = null;
    quitarAviso();
    await ventana('Mercado Libre conectado', '<p>Quedó conectada la cuenta <strong>' + nombreCuenta(r) + '</strong>.</p>', [{ texto: 'Entendido', valor: true, principal: true }]);
    if (window.showModule) window.showModule('mercadolibre');
    if (window.sincronizarInventarioML) window.sincronizarInventarioML(false);
  } catch (e) {
    await fallo(e.message);
  }
}
terminarConexion();

// Al entrar, quien maneja Mercado Libre se entera si la conexión está caída
(async () => {
  while (!dentro()) await new Promise(r => setTimeout(r, 500));
  if (!leerRegreso() && puedeML()) {
    try { pintarEstado(await api('cuenta')); } catch (e) { console.warn('Estado de Mercado Libre:', e.message); }
  }
})();
