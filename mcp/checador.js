// Maya Check: asistencia desde WhatsApp, sin checador físico (documento "MAYA CHECK" de Sistemas + Recursos Humanos).
// Flujo: el colaborador manda ENTRADA → se reconoce su teléfono en el catálogo → recibe un enlace temporal de un solo
// uso → la página pide GPS (o se valida la red de la oficina) → el SERVIDOR verifica, guarda la hora y clasifica →
// recibo por WhatsApp y tablero actualizado. Todo con reglas fijas: ninguna IA decide faltas ni bonos.
//
// Colecciones (solo las toca el servidor; cerradas al navegador en firestore.rules):
//   mc_config/general            reglas, sedes, feriados, alertas, regla de bono, encargados
//   mc_empleados/{EMP-001}       catálogo: nombre, teléfono autorizado, área, puesto, sede, horario, días, sueldo, vigencia
//   mc_tokens/{token}            enlaces de un solo uso (vencen a los pocos minutos)
//   mc_registros/{fecha_emp_tipo} un registro por empleado, jornada y tipo (así no hay duplicados ni reenvíos)
//   mc_incidencias/{id}          permisos, vacaciones, faltas, registros manuales, revisiones y anulaciones
//   mc_bitacora/{id}             cambios de catálogo, reglas y aprobaciones (nada se borra)
//   mc_cierres/{AAAA-MM}         cierre mensual autorizado por Dirección
const crypto = require('crypto');
const { fb } = require('./firebase');

const ZONA = 'America/Mexico_City';
const C = { CONFIG: 'mc_config', EMP: 'mc_empleados', TOK: 'mc_tokens', REG: 'mc_registros', INC: 'mc_incidencias', BIT: 'mc_bitacora', CIE: 'mc_cierres', ALE: 'mc_alertas', ALT: 'mc_altas', RET: 'mc_retos' };
const TIPOS = ['entrada', 'salida'];
const RESULTADOS = { puntual: 'Puntual', tolerancia: 'Tolerancia', retardo: 'Retardo', grave: 'Retardo grave', no_laboral: 'Día no laboral', salida: 'Salida' };
// Incidencias: las que justifican el día (no cuentan como falta ni contra el bono), la falta confirmada y las de registro
const INCIDENCIAS = {
  permiso: 'Permiso', vacaciones: 'Vacaciones', incapacidad: 'Incapacidad', comision: 'Comisión', falta_justificada: 'Falta justificada',
  falta: 'Falta confirmada', registro_manual: 'Registro manual', revision: 'Revisión de registro', anular: 'Anular registro'
};
const JUSTIFICAN = ['permiso', 'vacaciones', 'incapacidad', 'comision', 'falta_justificada'];
// Lo que se borra del checador anterior (pedido de Dirección: empezar desde cero)
const ANTERIOR = ['checador_ajustes', 'checador_dias', 'checador_meses', 'checador_personas', 'checador_fotos'];

let reloj = () => Date.now();
const usarReloj = fn => { reloj = fn || (() => Date.now()); };
const falla = (status, mensaje, motivo, extra) => Object.assign(new Error(mensaje), { status, motivo: motivo || '' }, extra || {});
const texto = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const diez = t => String(t || '').replace(/\D/g, '').slice(-10);

// ── Fechas y horas en hora de México (segundos para las reglas internas) ──
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function local(ms) {
  const p = {};
  fmt.formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
  const fecha = p.year + '-' + p.month + '-' + p.day;
  return { fecha, hora: p.hour + ':' + p.minute, horaSeg: p.hour + ':' + p.minute + ':' + p.second, seg: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second), dia: new Date(fecha + 'T12:00:00Z').getUTCDay() };
}
const segDe = h => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(h || '')); return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 : null; };
const esFecha = f => /^\d{4}-\d{2}-\d{2}$/.test(String(f || '')) && new Date(f + 'T12:00:00Z').toISOString().slice(0, 10) === f;
const sumarDias = (f, n) => new Date(Date.parse(f + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const diaDe = f => new Date(f + 'T12:00:00Z').getUTCDay();
const fechaCorta = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-MX', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const hhmm = s => String(Math.floor(s / 3600)).padStart(2, '0') + ':' + String(Math.floor(s % 3600 / 60)).padStart(2, '0');
// Lo que se le enseña a la gente va en 12 horas ("4:36 pm"); por dentro todo se guarda y se calcula en 24 horas
function h12(h) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(h || ''));
  if (!m) return String(h || '');
  const H = Number(m[1]);
  return (H % 12 || 12) + ':' + m[2] + (H < 12 ? ' am' : ' pm');
}

// ── Configuración ──
const POR_DEFECTO = () => ({
  tolerancia: 15,        // 08:01–08:15 tolerancia
  limiteRetardo: 40,     // 08:16–08:40 retardo; después, retardo grave (propuesta)
  minutosEnlace: 2,      // el enlace de WhatsApp vence a los 2 minutos
  minutosRevision: 10,   // tras un intento fallido, hasta 10 minutos para mandar a revisión
  precisionMax: 100,     // GPS menos preciso que esto: reintento o revisión (nunca rechazo definitivo)
  margenGps: 10,         // metros extra que se le dan a un GPS impreciso (0 = solo el radio; máximo 30)
  usarUbicacion: false,  // apagado: solo cuenta el WiFi registrado de cada sede y la app no pide el GPS (se prende en Ajustes)
  sedes: [],             // [{ id, nombre, lat, lng, radio (30–50 m de inicio), ip }]
  feriados: [],          // ['2026-12-25', ...]
  alertas: { a1: true, a16: true, a41: true, semanal: true, faltan: true }, // 08:01, 08:16, 08:41, lista de quién falta y resumen del sábado
  horaFaltan: '08:40',   // a esta hora llega a Dirección la lista de quién falta de checar
  bono: { diasSueldo: 1, aprobada: false, por: '', en: 0 },   // ninguna regla salarial se activa sin aprobación
  encargados: []         // uid de quienes gestionan incidencias (Dirección autoriza)
});
async function leerConfig() {
  const d = await fb().obtener(C.CONFIG, 'general');
  const c = Object.assign(POR_DEFECTO(), d || {});
  c.alertas = Object.assign(POR_DEFECTO().alertas, c.alertas || {});
  c.bono = Object.assign(POR_DEFECTO().bono, c.bono || {});
  ['sedes', 'feriados', 'encargados'].forEach(k => { if (!Array.isArray(c[k])) c[k] = []; });
  return c;
}
const sedeDe = (c, id) => c.sedes.find(s => s.id === id) || null;
const laborable = (c, e, f) => (e.dias || []).includes(diaDe(f)) && !c.feriados.includes(f);
const vigente = (e, f) => e.activo !== false && (!e.desde || f >= e.desde) && (!e.hasta || f <= e.hasta);

// ── Reglas de entrada (sección 03), con segundos ──
// Minutos completos después de la hora de entrada: 08:00:59 todavía es 08:00 (puntual), 08:01:00 ya es tolerancia
function clasificar(c, e, fecha, seg) {
  if (!laborable(c, e, fecha)) return { resultado: 'no_laboral', tarde: 0 };
  const base = segDe(e.entrada) || segDe('08:00');
  const min = Math.floor((seg - base) / 60);
  const tarde = Math.max(0, min);
  if (min <= 0) return { resultado: 'puntual', tarde: 0 };
  if (min <= c.tolerancia) return { resultado: 'tolerancia', tarde };
  if (min <= c.limiteRetardo) return { resultado: 'retardo', tarde };
  return { resultado: 'grave', tarde };
}
const idRegistro = (fecha, emp, tipo) => fecha + '_' + emp + '_' + tipo;
const folioDe = (fecha, emp, tipo, t) => 'MC-' + fecha.replace(/-/g, '') + '-' + String(emp).replace(/\D/g, '').padStart(3, '0').slice(-3) + (tipo === 'entrada' ? 'E' : 'S') + String(Math.floor(t / 1000) % 1000).padStart(3, '0');

// ── Distancia y red ──
function metros(a, b) {
  const r = x => x * Math.PI / 180;
  const s = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(s)));
}
// WiFi de la oficina: la sede guarda una o varias IP (separadas por coma). IPv4 se compara exacta; IPv6 por red (/64),
// porque con IPv6 cada teléfono de la misma red tiene su propia dirección pero comparten los primeros 4 bloques
function red64(ip) {
  const v = String(ip || '').toLowerCase().split('%')[0];
  if (!v.includes(':')) return '';
  const partes = v.split('::');
  const izq = partes[0] ? partes[0].split(':') : [];
  const der = partes.length > 1 && partes[1] ? partes[1].split(':') : [];
  const todo = partes.length > 1 ? izq.concat(Array(Math.max(0, 8 - izq.length - der.length)).fill('0'), der) : izq;
  return todo.slice(0, 4).map(x => (x || '0').replace(/^0+(?=.)/, '')).join(':');
}
const ipsDe = sede => String((sede && sede.ip) || '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
function mismaRed(sede, ip) {
  if (!ip) return false;
  return ipsDe(sede).some(x => (x.includes(':') || ip.includes(':') ? red64(x) !== '' && red64(x) === red64(ip) : x === ip));
}
function ipDe(req) {
  const h = (req && req.headers) || {};
  return String(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || '').trim().toLowerCase().replace(/^::ffff:/, '');
}

// ── Catálogo de empleados (sección 06) ──
async function empleados() {
  return (await fb().leerColeccion(C.EMP)).map(e => Object.assign({}, e, { id: e.id })).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es'));
}
async function empleadoPorTelefono(tel) {
  const t = diez(tel);
  if (t.length !== 10) return null;
  const l = (await fb().buscarIgual(C.EMP, 'telefono10', t, 2)).filter(e => e.activo !== false);
  return l.length === 1 ? Object.assign({}, l[0], { id: l[0].id }) : null;
}
function validarEmpleado(d, c) {
  const e = {
    nombre: texto(d.nombre, 80), telefono10: diez(d.telefono), area: texto(d.area, 40), puesto: texto(d.puesto, 40), sede: texto(d.sede, 20),
    entrada: segDe(d.entrada) !== null ? d.entrada : '08:00', salida: segDe(d.salida) !== null ? d.salida : '',
    dias: [...new Set((Array.isArray(d.dias) ? d.dias : [1, 2, 3, 4, 5, 6]).map(Number))].filter(n => Number.isInteger(n) && n >= 0 && n <= 6).sort(),
    sueldoDiario: Math.max(0, Math.round(num(d.sueldoDiario) * 100) / 100), desde: esFecha(d.desde) ? d.desde : '', hasta: esFecha(d.hasta) ? d.hasta : '',
    activo: d.activo !== false, uid: texto(d.uid, 128)
  };
  if (!e.nombre) throw falla(400, 'Falta el nombre');
  if (e.telefono10.length !== 10) throw falla(400, 'El teléfono autorizado debe tener 10 dígitos');
  if (!e.dias.length) throw falla(400, 'Marca al menos un día laboral');
  if (e.sede && !sedeDe(c, e.sede)) throw falla(400, 'Esa sede no existe');
  if (e.desde && e.hasta && e.hasta < e.desde) throw falla(400, 'La vigencia termina antes de empezar');
  return e;
}

// ── Bitácora (nada se borra: se anota quién cambió qué) ──
async function anotar(quien, que, ref) {
  await fb().agregar(C.BIT, { t: reloj(), uid: quien ? quien.uid : '', nombre: quien ? quien.nombre : 'Sistema', que: texto(que, 300), ref: texto(ref, 120) });
}

// ── 1. WhatsApp: ENTRADA / SALIDA / MI ASISTENCIA (sección 04) ──
function comando(t) {
  const n = String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (n === 'entrada') return 'entrada';
  if (n === 'salida') return 'salida';
  if (n === 'mi asistencia') return 'asistencia';
  return '';
}
// Token de un solo uso, ligado al empleado y al evento, con expiración. msgT = hora del mensaje según WhatsApp
async function crearEnlace(e, tipo, msgT) {
  const c = await leerConfig();
  const ahora = reloj();
  const token = crypto.randomBytes(24).toString('base64url');
  await fb().guardar(C.TOK, token, { emp: e.id, tipo, creado: ahora, expira: ahora + c.minutosEnlace * 60000, msgT: msgT || ahora, intentos: 0 });
  return { token, minutos: c.minutosEnlace };
}
// Lo que contesta Pepito por WhatsApp (sin IA). base = dirección del gestor
async function atenderWhatsApp(de, cuerpo, msgT, base) {
  const cmd = comando(cuerpo);
  if (!cmd) return null;
  const e = await empleadoPorTelefono(de);
  if (!e) return { cmd, texto: 'Tu teléfono no está registrado en Maya Check. Pide a Dirección que te dé de alta con este número.' };
  const hoy = local(reloj()).fecha;
  if (!vigente(e, hoy)) return { cmd, texto: 'Tu registro en Maya Check no está vigente. Avísale a Dirección.' };
  if (cmd === 'asistencia') return { cmd, texto: await miAsistencia(e) };
  const ya = await fb().obtener(C.REG, idRegistro(hoy, e.id, cmd));
  if (ya && ya.estado !== 'anulado') return { cmd, texto: 'Tu ' + cmd + ' de hoy ya está registrada: ' + h12(ya.hora) + (ya.resultado && cmd === 'entrada' ? ' | ' + RESULTADOS[ya.resultado] : '') + ' | Folio ' + ya.folio + (ya.estado === 'revision' ? ' (en revisión)' : '') + '.' };
  const { token, minutos } = await crearEnlace(e, cmd, msgT);
  return { cmd, texto: 'Hola ' + String(e.nombre).split(' ')[0] + '. Para validar tu *' + cmd.toUpperCase() + '* abre este enlace y toca el botón (vence en ' + minutos + ' min):\n' + base + '/checar.html#t=' + token };
}
// Sus últimos 7 días, del más nuevo al más viejo (lo usan MI ASISTENCIA y la lista de la app)
async function semanaDe(e) {
  const c = await leerConfig();
  const hoy = local(reloj()).fecha;
  const dias = [];
  for (let i = 0; i <= 6; i++) {
    const f = sumarDias(hoy, -i);
    const [en, sa] = await Promise.all(TIPOS.map(t => fb().obtener(C.REG, idRegistro(f, e.id, t))));
    const ent = en && en.estado !== 'anulado' ? en : null, sal = sa && sa.estado !== 'anulado' ? sa : null;
    const sinRegistro = !ent && !sal && laborable(c, e, f) && vigente(e, f) && f < hoy;
    if (!ent && !sal && !sinRegistro) continue;
    dias.push({ fecha: f, etiqueta: fechaCorta(f), hoy: f === hoy, sinRegistro,
      entrada: ent ? { hora: ent.hora, hora12: h12(ent.hora), resultado: ent.resultado, resultadoTexto: RESULTADOS[ent.resultado], estado: ent.estado } : null,
      salida: sal ? { hora: sal.hora, hora12: h12(sal.hora), estado: sal.estado } : null });
  }
  return dias;
}
async function miAsistencia(e) {
  const lineas = (await semanaDe(e)).slice().reverse().map(d => '• ' + d.etiqueta + ': ' + (d.sinRegistro ? 'sin registro' :
    (d.entrada ? 'entrada ' + d.entrada.hora12 + ' ' + d.entrada.resultadoTexto + (d.entrada.estado === 'revision' ? ' (en revisión)' : '') : 'sin entrada') + (d.salida ? ' · salida ' + d.salida.hora12 : '')));
  return '*Tu asistencia (últimos 7 días)*\n' + (lineas.join('\n') || 'Sin registros todavía.') + '\nComandos: ENTRADA, SALIDA, MI ASISTENCIA.';
}

// ── 2. Página móvil de registro (sección 04) ──
async function leerToken(token) {
  const t = texto(token, 64);
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(t)) throw falla(400, 'Este enlace no es válido. Escribe ENTRADA o SALIDA de nuevo por WhatsApp.', 'token');
  const d = await fb().obtener(C.TOK, t);
  if (!d) throw falla(410, 'Este enlace ya se usó o no existe. Escribe ENTRADA o SALIDA de nuevo por WhatsApp.', 'token');
  return Object.assign({ id: t }, d);
}
async function infoToken(d) {
  const tk = await leerToken(d.token);
  const e = await fb().obtener(C.EMP, tk.emp);
  if (!e) throw falla(410, 'Tu registro ya no está en el catálogo. Avísale a Dirección.', 'token');
  const c = await leerConfig();
  const ahora = reloj();
  const s = sedeDe(c, e.sede);
  return { ok: true, nombre: e.nombre, tipo: tk.tipo, sede: s ? s.nombre : '', vence: tk.expira, ahora, vencido: ahora > tk.expira, puedeRevision: tk.intentos > 0 && ahora <= tk.creado + c.minutosRevision * 60000, pideUbicacion: !!c.usarUbicacion };
}

// Revisa la presencia: GPS (variante A) contra la sede; si no, la IP fija de la oficina (variante B)
// Margen por la imprecisión del GPS: se acepta si el círculo de precisión toca la geocerca, pero el margen nunca pasa de
// MARGEN_MAX metros (así un GPS muy impreciso no abre la puerta desde lejos). Ubicación de hace más de EDAD_MAX: se reintenta.
const MARGEN_MAX = 30, EDAD_MAX = 30000; // MARGEN_MAX: tope del margen que se puede poner en Ajustes
const distanciaTexto = m => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m');
function dentro(sede, ubic, c) {
  const dist = Math.round(metros(sede, ubic));
  const tope = Math.min(MARGEN_MAX, Math.max(0, num(c.margenGps)));
  const margen = Math.min(Math.round(ubic.precision), tope);
  return { dist, margen, ok: ubic.precision <= c.precisionMax && dist - margen <= sede.radio };
}
function presencia(c, sede, ubic, ip) {
  if (!sede) return { ok: false, motivo: 'sin_sede', mensaje: 'Tu sede todavía no tiene ubicación registrada. Avísale a Dirección o manda tu registro a revisión.' };
  const wifi = mismaRed(sede, ip);
  // Con la ubicación apagada (Ajustes), todas las sedes van por su WiFi
  const modo = c.usarUbicacion ? (sede.modo || 'cualquiera') : 'wifi';
  // Solo su WiFi: no importa el GPS; hay que estar conectado al WiFi de la sede
  if (modo === 'wifi') {
    if (!ipsDe(sede).length) return { ok: false, motivo: 'sin_red', mensaje: sede.nombre + ' todavía no tiene su WiFi registrado. Avísale a Dirección.' };
    if (!wifi) return { ok: false, motivo: 'red', mensaje: 'Para checar en ' + sede.nombre + ' tienes que estar conectado a su WiFi (no con datos). Conéctate y reintenta.' };
    return { ok: true, metodo: 'wifi', dist: ubic ? Math.round(metros(sede, ubic)) : null, precision: ubic ? Math.round(ubic.precision) : null };
  }
  // Modo estricto de la sede: hace falta la ubicación Y su WiFi (para distinguir lugares muy cercanos, p. ej. tienda y bodega)
  if (modo === 'ambos') {
    if (!ipsDe(sede).length) return { ok: false, motivo: 'sin_red', mensaje: sede.nombre + ' exige su WiFi pero no tiene ninguno registrado. Avísale a Dirección.' };
    if (!wifi) return { ok: false, motivo: 'red', mensaje: 'Para checar en ' + sede.nombre + ' tienes que estar conectado a su WiFi (no con datos). Conéctate y reintenta.' };
    if (!ubic) return { ok: false, motivo: 'sin_ubicacion', mensaje: 'No se recibió tu ubicación. Da permiso de ubicación al navegador y reintenta.' };
    const d = dentro(sede, ubic, c), precision = Math.round(ubic.precision);
    if (ubic.edad > EDAD_MAX) return { ok: false, motivo: 'vieja', dist: d.dist, precision, mensaje: 'Tu teléfono mandó una ubicación vieja. Toca Reintentar para tomar una nueva.' };
    if (!d.ok) return { ok: false, motivo: ubic.precision > c.precisionMax ? 'impreciso' : 'fuera', dist: d.dist, precision, mensaje: ubic.precision > c.precisionMax ? 'El GPS está impreciso (±' + precision + ' m). Acércate a una ventana y reintenta.' : 'Estás a ' + distanciaTexto(d.dist) + ' de ' + sede.nombre + ' (se aceptan ' + sede.radio + ' m). Si estás ahí, espera unos segundos y reintenta.' };
    return { ok: true, metodo: 'gps+wifi', dist: d.dist, precision };
  }
  if (ubic) {
    const d = dentro(sede, ubic, c), dist = d.dist, precision = Math.round(ubic.precision);
    if (d.ok && ubic.edad <= EDAD_MAX) return { ok: true, metodo: 'gps', dist, precision };
    if (wifi) return { ok: true, metodo: 'wifi', dist, precision };
    if (ubic.edad > EDAD_MAX) return { ok: false, motivo: 'vieja', dist, precision, mensaje: 'Tu teléfono mandó una ubicación vieja. Toca Reintentar para tomar una nueva.' };
    if (ubic.precision > c.precisionMax) return { ok: false, motivo: 'impreciso', dist, precision, mensaje: 'El GPS está impreciso (±' + precision + ' m; se acepta hasta ±' + c.precisionMax + ' m). Activa la ubicación precisa, acércate a una ventana o sal un momento y reintenta.' };
    return { ok: false, motivo: 'fuera', dist, precision, mensaje: 'Estás a ' + distanciaTexto(dist) + ' de ' + sede.nombre + ' (se aceptan ' + sede.radio + ' m). Si estás ahí, espera unos segundos y reintenta.' };
  }
  if (wifi) return { ok: true, metodo: 'wifi', dist: null, precision: null };
  return { ok: false, motivo: 'sin_ubicacion', mensaje: 'No se recibió tu ubicación. Da permiso de ubicación al navegador y reintenta, o conéctate al wifi de la oficina.' };
}
// edad = milisegundos desde que el teléfono tomó la lectura; muestras = cuántas lecturas tomó la página
function leerUbicacion(u) {
  if (!u || typeof u !== 'object') return null;
  const lat = Number(u.lat), lng = Number(u.lng), precision = Number(u.precision);
  if (![lat, lng, precision].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || precision < 0 || (lat === 0 && lng === 0)) return null;
  const edad = Number.isFinite(Number(u.edad)) ? Math.max(0, Number(u.edad)) : 0;
  return { lat, lng, precision, edad, muestras: Math.min(99, Math.max(1, Math.round(Number(u.muestras) || 1))) };
}
// Señales para revisar (no rechazan): lo típico de una ubicación inventada o de checar por otro
function senalesDe(sede, ubic, regsHoy, emp) {
  const l = [];
  if (!ubic) return l;
  if (ubic.precision < 2) l.push('Precisión de ±' + ubic.precision + ' m: demasiado exacta para un teléfono (puede ser una ubicación simulada).');
  if (sede && ubic.lat === sede.lat && ubic.lng === sede.lng) l.push('Coordenadas idénticas a las guardadas de la sede (puede ser una ubicación simulada).');
  const gemelo = regsHoy.find(r => r.emp !== emp && r.lat === ubic.lat && r.lng === ubic.lng);
  if (gemelo) l.push('Exactamente las mismas coordenadas que ' + gemelo.nombre + ' hoy (¿mismo teléfono?).');
  return l;
}

// Valida y registra (motor de asistencia). d = { token, ubicacion, revision, motivo }
async function validar(d, req, enviar) {
  const tk = await leerToken(d.token);
  const c = await leerConfig();
  const ahora = reloj();
  const e0 = await fb().obtener(C.EMP, tk.emp);
  if (!e0) throw falla(410, 'Tu registro ya no está en el catálogo. Avísale a Dirección.', 'token');
  const e = Object.assign({}, e0, { id: tk.emp });
  const m = local(tk.msgT);
  const fecha = m.fecha, tipo = tk.tipo;
  if (!vigente(e, fecha)) throw falla(403, 'Tu registro en Maya Check no está vigente. Avísale a Dirección.', 'vigencia');
  const revision = d.revision === true;
  if (revision) {
    if (!(tk.intentos > 0 && ahora <= tk.creado + c.minutosRevision * 60000)) throw falla(410, 'El tiempo para mandar a revisión terminó. Escribe ' + tipo.toUpperCase() + ' de nuevo por WhatsApp.', 'token');
    if (texto(d.motivo, 300).length < 3) throw falla(400, 'Escribe el motivo para la revisión (por ejemplo: "no agarra el GPS").', 'motivo');
  } else if (ahora > tk.expira) throw falla(410, 'El enlace venció. Escribe ' + tipo.toUpperCase() + ' de nuevo por WhatsApp.', 'vencido');

  return registrar({ c, e, tipo, msgT: tk.msgT, ahora, ubic: leerUbicacion(d.ubicacion), ip: ipDe(req), revision, motivo: d.motivo, origen: 'WhatsApp', enviar,
    alFallar: async pr => {
      await fb().modificar(C.TOK, tk.id, x => ({ intentos: num(x.intentos) + 1, ultimo: pr.motivo }));
      return ahora <= tk.creado + c.minutosRevision * 60000;
    },
    alTerminar: () => fb().borrar(C.TOK, tk.id) });
}
// El motor común (WhatsApp y app): revisa la presencia, clasifica y guarda un solo registro por empleado, jornada y tipo
async function registrar(o) {
  const { c, e, tipo, msgT, ahora, ubic, ip, revision } = o;
  const m = local(msgT), fecha = m.fecha;
  const sede = sedeDe(c, e.sede);
  const pr = presencia(c, sede, ubic, ip);
  if (!pr.ok && !revision) {
    if ((pr.motivo === 'red' || pr.motivo === 'sin_red') && ip) await anotarRedVista(ip, e, sede, ahora).catch(() => {});
    const puede = await o.alFallar(pr);
    throw falla(422, pr.mensaje, pr.motivo, { puedeRevision: puede, distancia: pr.dist });
  }
  const senales = pr.ok && pr.metodo === 'gps' ? senalesDe(sede, ubic, await registrosEntre(fecha, fecha), e.id) : [];
  // Ubicación sospechosa (típica de una app de GPS falso): no cuenta sola, se va a revisión de Dirección
  const sospechosa = senales.length > 0;
  const valido = pr.ok && !sospechosa;
  const cl = tipo === 'entrada' ? clasificar(c, e, fecha, m.seg) : { resultado: laborable(c, e, fecha) ? 'salida' : 'no_laboral', tarde: 0 };
  const id = idRegistro(fecha, e.id, tipo);
  const reg = {
    folio: folioDe(fecha, e.id, tipo, msgT), emp: e.id, nombre: e.nombre, area: e.area || '', fecha, tipo,
    msgT, valT: ahora, hora: m.hora, horaSeg: m.horaSeg, horaValidacion: local(ahora).horaSeg, origen: o.origen,
    sede: e.sede || '', sedeNombre: sede ? sede.nombre : '', metodo: pr.ok ? pr.metodo : 'revision', dist: pr.dist == null ? null : pr.dist, precision: pr.precision == null ? null : pr.precision,
    resultado: cl.resultado, tarde: cl.tarde, estado: valido ? 'valido' : 'revision',
    motivoRevision: sospechosa ? 'Ubicación sospechosa: ' + senales.join(' ') : revision ? (pr.mensaje ? pr.motivo + ': ' : '') + texto(o.motivo, 300) : '', ip,
    lat: ubic ? ubic.lat : null, lng: ubic ? ubic.lng : null, muestras: ubic ? ubic.muestras : 0, senales
  };
  const previo = await fb().obtener(C.REG, id);
  if (previo && previo.estado !== 'anulado') {
    await o.alTerminar();
    return { ok: true, repetido: true, recibo: reciboDe(previo) };
  }
  // crear() solo gana una vez aunque lleguen dos envíos a la vez
  if (previo) await fb().guardar(C.REG, id + '_anulado_' + previo.valT, previo);
  const creado = previo ? (await fb().guardar(C.REG, id, reg), true) : await fb().crear(C.REG, id, reg);
  await o.alTerminar();
  if (!creado) return { ok: true, repetido: true, recibo: reciboDe(await fb().obtener(C.REG, id)) };
  if (!valido) {
    await fb().agregar(C.INC, { tipo: 'revision', emp: e.id, nombre: e.nombre, fecha, hasta: fecha, registro: id, tipoRegistro: tipo, hora: m.hora, motivo: reg.motivoRevision, evidencia: '',
      solicitante: { uid: '', nombre: e.nombre + ' (' + o.origen + ')' }, creado: ahora, estado: 'pendiente', historial: [{ t: ahora, nombre: e.nombre, que: sospechosa ? 'Ubicación sospechosa: quedó en revisión automática' : 'Pidió revisión desde ' + (o.origen === 'app' ? 'la app' : 'la página de registro') }] });
  }
  const recibo = reciboDe(reg);
  Object.defineProperty(recibo, '_tel', { value: e.telefono10 || '', enumerable: false });
  if (o.enviar && e.telefono10) await Promise.race([o.enviar(e.telefono10, textoRecibo(recibo)).catch(() => null), new Promise(ok => setTimeout(ok, 4000))]);
  return { ok: true, recibo };
}
function reciboDe(r) {
  return { folio: r.folio, tipo: r.tipo, fecha: r.fecha, hora: r.hora, hora12: h12(r.hora), resultado: r.resultado, resultadoTexto: RESULTADOS[r.resultado] || '', estado: r.estado, metodo: r.metodo, nombre: r.nombre };
}
// Recibo de WhatsApp: primero el nombre del colaborador (así se reconoce aunque lo reenvíe o lo vea Dirección)
function textoRecibo(rc) {
  const quien = rc.nombre ? '*' + rc.nombre + '*\n' : '';
  if (rc.estado === 'revision') return '📝 ' + quien + (rc.tipo === 'entrada' ? 'Entrada' : 'Salida') + ' ' + h12(rc.hora) + ' enviada a revisión | Folio ' + rc.folio + '. Dirección la revisará y te avisa.';
  return '✅ ' + quien + (rc.tipo === 'entrada' ? 'Entrada' : 'Salida') + ' registrada ' + h12(rc.hora) + (rc.tipo === 'entrada' || rc.resultado === 'no_laboral' ? ' | ' + rc.resultadoTexto : '') + ' | Folio ' + rc.folio;
}

// ── App en el teléfono (sin Meta): código de alta de un solo uso y teléfono ligado con llave propia ──
// Dirección genera un código para cada colaborador (esa es la aprobación). La app (checar.html instalada en la pantalla
// de inicio) crea una llave que nunca sale del teléfono, la liga con el código y desde entonces firma cada registro con
// un reto de un solo uso que da el servidor. La presencia se revisa igual que por WhatsApp (GPS o red de la oficina).
const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const normCodigo = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
async function crearAlta(quien, d) {
  await exigir(quien, 'direccion');
  const id = texto(d.emp, 20);
  const e = await fb().obtener(C.EMP, id);
  if (!e || e.activo === false) throw falla(404, 'No encontré a ese colaborador activo');
  if (e.altaCodigo) await fb().borrar(C.ALT, e.altaCodigo);
  let codigo = '';
  for (let i = 0; i < 8; i++) codigo += LETRAS[crypto.randomInt(LETRAS.length)];
  const expira = reloj() + 72 * 3600000;
  await fb().guardar(C.ALT, codigo, { emp: id, creado: reloj(), expira, por: quien.nombre });
  await fb().actualizar(C.EMP, id, { altaCodigo: codigo });
  await anotar(quien, 'Generó código de alta de la app para ' + e.nombre + (e.dispositivoId ? ' (reemplaza su teléfono ligado)' : ''), C.EMP + '/' + id);
  return { ok: true, codigo: codigo.slice(0, 4) + '-' + codigo.slice(4), expira };
}
async function quitarTelefono(quien, d) {
  await exigir(quien, 'direccion');
  const id = texto(d.emp, 20);
  const e = await fb().obtener(C.EMP, id);
  if (!e) throw falla(404, 'No encontré a ese colaborador');
  await fb().actualizar(C.EMP, id, { dispositivoId: '', dispositivo: null });
  await anotar(quien, 'Quitó el teléfono ligado de ' + e.nombre, C.EMP + '/' + id);
  return { ok: true };
}
function llavePublica(jwk) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || jwk.d) return null;
  try { return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' }); } catch (e) { return null; }
}
async function ligarTelefono(d) {
  const codigo = normCodigo(d.codigo);
  if (codigo.length !== 8) throw falla(400, 'El código tiene 8 letras y números (por ejemplo ABCD-2345).', 'codigo');
  const alta = await fb().obtener(C.ALT, codigo);
  if (!alta || alta.expira < reloj()) throw falla(410, 'Ese código no existe, ya se usó o venció. Pide uno nuevo a Dirección.', 'codigo');
  if (!llavePublica(d.jwk)) throw falla(400, 'Este navegador no pudo crear la llave del teléfono. Usa Safari (iPhone) o Chrome (Android) actualizados.', 'llave');
  const e = await fb().obtener(C.EMP, alta.emp);
  if (!e || e.activo === false) throw falla(410, 'Tu registro no está activo. Avísale a Dirección.', 'codigo');
  const jwk = { kty: 'EC', crv: 'P-256', x: d.jwk.x, y: d.jwk.y };
  const dispositivoId = crypto.createHash('sha256').update(jwk.x + '.' + jwk.y).digest('base64url');
  // El código sirve una sola vez: se borra antes de ligar
  await fb().borrar(C.ALT, codigo);
  await fb().actualizar(C.EMP, alta.emp, { dispositivoId, dispositivo: { jwk, equipo: texto(d.equipo, 60), desde: reloj() }, altaCodigo: '' });
  await anotar(null, 'Se ligó el teléfono de ' + e.nombre + ' (' + (texto(d.equipo, 60) || 'sin nombre') + ') con el código de ' + alta.por, C.EMP + '/' + alta.emp);
  return { ok: true, dispositivo: dispositivoId, nombre: e.nombre };
}
async function empleadoDeDispositivo(dev) {
  const id = texto(dev, 64);
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(id)) throw falla(401, 'Este teléfono no está ligado. Escribe tu código de alta.', 'sin_ligar');
  const l = await fb().buscarIgual(C.EMP, 'dispositivoId', id, 2);
  const e = l.length === 1 ? Object.assign({}, l[0], { id: l[0].id }) : null;
  if (!e || e.activo === false) throw falla(401, 'Este teléfono ya no está ligado (Dirección lo quitó o se ligó otro). Pide un código nuevo.', 'sin_ligar');
  return e;
}
async function appEstado(d) {
  const e = await empleadoDeDispositivo(d.dispositivo);
  const c = await leerConfig();
  const hoy = local(reloj()).fecha;
  const [en, sa] = await Promise.all(TIPOS.map(t => fb().obtener(C.REG, idRegistro(hoy, e.id, t))));
  const vivo = r => (r && r.estado !== 'anulado' ? reciboDe(r) : null);
  return { ok: true, nombre: e.nombre, sede: (sedeDe(c, e.sede) || {}).nombre || '', entrada: e.entrada, entrada12: h12(e.entrada), laborable: laborable(c, e, hoy) && vigente(e, hoy), hoy, ahora: reloj(), pideUbicacion: !!c.usarUbicacion, hoyEntrada: vivo(en), hoySalida: vivo(sa), semana: await semanaDe(e) };
}
async function appReto(d) {
  const e = await empleadoDeDispositivo(d.dispositivo);
  const reto = crypto.randomBytes(18).toString('base64url');
  await fb().guardar(C.RET, reto, { dev: e.dispositivoId, expira: reloj() + 2 * 60000 });
  return { ok: true, reto };
}
const mensajeApp = d => [d.reto, d.tipo, d.revision === true ? 'revision' : 'normal', d.ubicacion ? [d.ubicacion.lat, d.ubicacion.lng, d.ubicacion.precision, d.ubicacion.edad].join(',') : 'sin'].join('|');
async function appChecar(d, req, enviar) {
  const e = await empleadoDeDispositivo(d.dispositivo);
  const tipo = String(d.tipo || '');
  if (!TIPOS.includes(tipo)) throw falla(400, 'No se entendió qué quieres registrar');
  // Reto de un solo uso, firmado con la llave que solo tiene este teléfono
  const r = await fb().obtener(C.RET, texto(d.reto, 40));
  if (r) await fb().borrar(C.RET, texto(d.reto, 40));
  if (!r || r.dev !== e.dispositivoId || r.expira < reloj()) throw falla(400, 'La solicitud caducó. Toca el botón otra vez.', 'reto');
  const llave = llavePublica(e.dispositivo && e.dispositivo.jwk);
  let firma = false;
  try { firma = !!llave && crypto.verify('sha256', Buffer.from(mensajeApp(d)), { key: llave, dsaEncoding: 'ieee-p1363' }, Buffer.from(String(d.firma || ''), 'base64')); } catch (x) { firma = false; }
  if (!firma) throw falla(403, 'Este teléfono no pudo comprobar su llave. Pide a Dirección un código nuevo.', 'firma');
  const c = await leerConfig();
  const ahora = reloj();
  if (!vigente(e, local(ahora).fecha)) throw falla(403, 'Tu registro en Maya Check no está vigente. Avísale a Dirección.', 'vigencia');
  const revision = d.revision === true;
  if (revision && texto(d.motivo, 300).length < 3) throw falla(400, 'Escribe el motivo para la revisión (por ejemplo: "no agarra el GPS").', 'motivo');
  // En la app la hora que cuenta es la del servidor al recibir el registro
  return registrar({ c, e, tipo, msgT: ahora, ahora, ubic: leerUbicacion(d.ubicacion), ip: ipDe(req), revision, motivo: d.motivo, origen: 'app', enviar,
    alFallar: async () => true, alTerminar: async () => {} });
}

// ── Quién puede qué (sección 05): empleado ve lo suyo; encargado gestiona incidencias; Dirección autoriza ──
async function papel(quien) {
  const c = await leerConfig();
  if (quien.rol === 'admin') return { c, direccion: true, encargado: true };
  return { c, direccion: false, encargado: c.encargados.includes(quien.uid) };
}
async function exigir(quien, nivel) {
  const p = await papel(quien);
  if (nivel === 'direccion' && !p.direccion) throw falla(403, 'Esto solo lo autoriza Dirección', 'permiso');
  if (nivel === 'encargado' && !p.encargado) throw falla(403, 'Esto es para Dirección o encargados', 'permiso');
  return p;
}

// ── Registros e incidencias de un periodo ──
async function registrosEntre(desde, hasta) {
  return (await fb().rango(C.REG, 'fecha', desde, sumarDias(hasta, 1), 5000)).filter(r => /^\d{4}-\d{2}-\d{2}_[^_]+_(entrada|salida)$/.test(r.id));
}
async function incidenciasEntre(desde, hasta) {
  // Una incidencia de varios días (vacaciones) pudo empezar antes: se buscan desde 31 días antes
  return (await fb().rango(C.INC, 'fecha', sumarDias(desde, -31), sumarDias(hasta, 1), 2000)).filter(i => (i.hasta || i.fecha) >= desde);
}
const cubre = (i, f) => i.fecha <= f && f <= (i.hasta || i.fecha);

// Estado de cada empleado en cada día (lo usan el tablero, los reportes y las alertas)
function estadoDia(c, e, f, regs, incs, ahora) {
  const ent = regs.find(r => r.emp === e.id && r.fecha === f && r.tipo === 'entrada' && r.estado !== 'anulado');
  const sal = regs.find(r => r.emp === e.id && r.fecha === f && r.tipo === 'salida' && r.estado !== 'anulado');
  const mias = incs.filter(i => i.emp === e.id && cubre(i, f));
  const aprob = mias.filter(i => i.estado === 'aprobada');
  const just = aprob.find(i => JUSTIFICAN.includes(i.tipo));
  const falta = aprob.find(i => i.tipo === 'falta');
  const lab = laborable(c, e, f) && vigente(e, f);
  const l = local(ahora);
  let situacion;
  if (ent && ent.estado === 'valido') situacion = ent.resultado;
  else if (ent && ent.estado === 'revision') situacion = 'revision';
  else if (!lab) situacion = 'descanso';
  else if (just) situacion = 'justificado';
  else if (falta) situacion = 'falta';
  else if (f > l.fecha || (f === l.fecha && l.seg < (segDe(e.entrada) || 0) + 60)) situacion = 'por_llegar';
  else situacion = 'sin_registro'; // sin registro ≠ falta: queda pendiente de conciliar
  return {
    emp: e.id, nombre: e.nombre, area: e.area || '', fecha: f, laborable: lab, situacion, horario: e.entrada,
    entrada: ent ? { id: ent.id, hora: ent.horaSeg || ent.hora, resultado: ent.resultado, tarde: ent.tarde, metodo: ent.metodo, dist: ent.dist, precision: ent.precision, folio: ent.folio, estado: ent.estado, horaValidacion: ent.horaValidacion, motivoRevision: ent.motivoRevision || '', senales: ent.senales || [] } : null,
    salida: sal ? { id: sal.id, hora: sal.horaSeg || sal.hora, metodo: sal.metodo, folio: sal.folio, estado: sal.estado } : null,
    incidencias: mias.map(i => ({ id: i.id, tipo: i.tipo, estado: i.estado, motivo: i.motivo || '' })),
    sinSalida: !!ent && !sal && f < l.fecha
  };
}

// ── Tablero diario (sección 07) ──
async function tablero(quien, d) {
  const { c } = await exigir(quien, 'encargado');
  const ahora = reloj(), hoy = local(ahora).fecha;
  const f = esFecha(d.fecha) && d.fecha <= hoy ? d.fecha : hoy;
  const [emps, regs, incs] = await Promise.all([empleados(), registrosEntre(f, f), incidenciasEntre(f, f)]);
  const filas = emps.filter(e => vigente(e, f) || regs.some(r => r.emp === e.id)).map(e => estadoDia(c, e, f, regs, incs, ahora))
    .filter(x => x.laborable || x.entrada || x.salida);
  const cuenta = k => filas.filter(x => x.situacion === k).length;
  return {
    ok: true, fecha: f, hoy, ahora, filas,
    conteo: { programados: filas.filter(x => x.laborable).length, puntual: cuenta('puntual'), tolerancia: cuenta('tolerancia'), retardo: cuenta('retardo'), grave: cuenta('grave'),
      sin_registro: cuenta('sin_registro'), por_llegar: cuenta('por_llegar'), revision: cuenta('revision'), justificado: cuenta('justificado'), falta: cuenta('falta'), no_laboral: cuenta('no_laboral') },
    areas: [...new Set(emps.map(e => e.area).filter(Boolean))].sort(),
    pendientes: (await fb().buscarIgual(C.INC, 'estado', 'pendiente', 100)).length
  };
}

// ── Reportes semanal y mensual, bono y prenómina (secciones 07 y 08) ──
async function calcular(c, desde, hasta) {
  const ahora = reloj();
  const [emps, regs, incs] = await Promise.all([empleados(), registrosEntre(desde, hasta), incidenciasEntre(desde, hasta)]);
  const fechas = [];
  for (let f = desde; f <= hasta && fechas.length < 62; f = sumarDias(f, 1)) fechas.push(f);
  const personas = emps.map(e => {
    const r = { emp: e.id, nombre: e.nombre, area: e.area || '', puesto: e.puesto || '', sueldoDiario: num(e.sueldoDiario), programados: 0, justificados: 0, elegibles: 0, asistencias: 0,
      puntual: 0, tolerancia: 0, retardo: 0, grave: 0, minutosRetraso: 0, faltas: 0, sinRegistro: 0, revision: 0, sinSalida: 0, noLaboral: 0, incidencias: 0, dias: [] };
    fechas.forEach(f => {
      const x = estadoDia(c, e, f, regs, incs, ahora);
      if (!x.laborable && !x.entrada) return;
      r.dias.push({ fecha: f, situacion: x.situacion, entrada: x.entrada ? x.entrada.hora : '', salida: x.salida ? x.salida.hora : '', tarde: x.entrada ? x.entrada.tarde : 0, metodo: x.entrada ? x.entrada.metodo : '', folio: x.entrada ? x.entrada.folio : '' });
      r.incidencias += x.incidencias.filter(i => i.estado === 'aprobada').length;
      if (x.laborable) r.programados++;
      if (x.situacion === 'por_llegar') { r.programados--; return; }
      if (x.situacion === 'no_laboral') r.noLaboral++;
      if (['puntual', 'tolerancia', 'retardo', 'grave'].includes(x.situacion)) { r.asistencias++; r[x.situacion]++; r.minutosRetraso += x.entrada.tarde || 0; }
      if (x.situacion === 'justificado') r.justificados++;
      if (x.situacion === 'falta') r.faltas++;
      if (x.situacion === 'sin_registro') r.sinRegistro++;
      if (x.situacion === 'revision') r.revision++;
      if (x.sinSalida) r.sinSalida++;
    });
    r.elegibles = Math.max(0, r.programados - r.justificados);
    r.puntualidad = r.elegibles ? Math.round((r.puntual + r.tolerancia) / r.elegibles * 1000) / 10 : null;
    // Regla propuesta (editable): cumple si fue puntual (o en tolerancia) todas las jornadas elegibles, sin retardos ni
    // faltas injustificadas. Lo sin registro o en revisión se concilia antes: mientras tanto queda "pendiente"
    const limpio = r.elegibles > 0 && r.retardo === 0 && r.grave === 0 && r.faltas === 0;
    r.bono = !limpio ? 'no' : (r.sinRegistro || r.revision) ? 'pendiente' : r.puntual + r.tolerancia >= r.elegibles ? 'cumple' : 'no';
    r.bonoSugerido = r.bono === 'cumple' ? Math.round(c.bono.diasSueldo * r.sueldoDiario * 100) / 100 : 0;
    r.acumula = r.retardo + r.grave >= 3;
    return r;
  }).filter(r => r.programados || r.asistencias || r.noLaboral);
  return { desde, hasta, personas, bono: c.bono, generado: ahora };
}
async function reporte(quien, d) {
  const { c, direccion } = await exigir(quien, 'encargado');
  const hoy = local(reloj()).fecha;
  const hasta = esFecha(d.hasta) && d.hasta <= hoy ? d.hasta : hoy;
  const desde = esFecha(d.desde) && d.desde <= hasta ? d.desde : sumarDias(hasta, -6);
  if (Date.parse(hasta) - Date.parse(desde) > 61 * 86400000) throw falla(400, 'Pide como máximo 62 días a la vez');
  const r = await calcular(c, desde, hasta);
  // El sueldo y el bono solo los ve Dirección
  if (!direccion) r.personas.forEach(p => { delete p.sueldoDiario; delete p.bonoSugerido; delete p.bono; });
  const cierre = /^\d{4}-\d{2}-01$/.test(desde) ? await fb().obtener(C.CIE, desde.slice(0, 7)) : null;
  return Object.assign({ ok: true, direccion, cierre: cierre ? { por: cierre.por, en: cierre.en } : null }, r);
}
// Cierre mensual autorizado: guarda la foto del mes y no se puede rehacer sin dejar rastro
async function cerrarMes(quien, d) {
  const { c } = await exigir(quien, 'direccion');
  const mes = /^\d{4}-\d{2}$/.test(String(d.mes || '')) ? d.mes : '';
  if (!mes) throw falla(400, 'Elige el mes');
  const desde = mes + '-01', hasta = sumarDias(sumarDias(desde, 32).slice(0, 8) + '01', -1);
  if (hasta >= local(reloj()).fecha) throw falla(400, 'El mes todavía no termina');
  if (!c.bono.aprobada) throw falla(409, 'Primero Dirección debe aprobar la regla de bono en Ajustes', 'bono');
  const r = await calcular(c, desde, hasta);
  if (r.personas.some(p => p.sinRegistro || p.revision)) throw falla(409, 'Hay días sin registro o en revisión: concílialos (incidencias) antes de cerrar el mes.', 'pendientes');
  const doc = { mes, por: quien.nombre, uid: quien.uid, en: reloj(), bono: c.bono, personas: r.personas.map(p => { const x = Object.assign({}, p); delete x.dias; return x; }) };
  if (!(await fb().crear(C.CIE, mes, doc))) throw falla(409, 'Ese mes ya se cerró', 'cerrado');
  await anotar(quien, 'Cerró el mes ' + mes, C.CIE + '/' + mes);
  return { ok: true, cierre: { mes, por: doc.por, en: doc.en } };
}

// ── Incidencias (sección 06): tipo, motivo, evidencia, solicitante, aprobador, fecha y cambio auditado ──
async function listarIncidencias(quien, d) {
  await exigir(quien, 'encargado');
  const hoy = local(reloj()).fecha;
  const pendientes = await fb().buscarIgual(C.INC, 'estado', 'pendiente', 200);
  const recientes = await fb().rango(C.INC, 'fecha', sumarDias(hoy, -60), sumarDias(hoy, 31), 300);
  const todas = new Map();
  pendientes.concat(recientes).forEach(i => todas.set(i.id, i));
  return { ok: true, lista: [...todas.values()].sort((a, b) => (a.estado === 'pendiente' ? 0 : 1) - (b.estado === 'pendiente' ? 0 : 1) || b.creado - a.creado), tipos: INCIDENCIAS };
}
async function crearIncidencia(quien, d) {
  const { direccion } = await exigir(quien, 'encargado');
  const tipo = String(d.tipo || '');
  if (!INCIDENCIAS[tipo] || tipo === 'revision') throw falla(400, 'Elige el tipo de incidencia');
  const e = await fb().obtener(C.EMP, texto(d.emp, 40));
  if (!e) throw falla(400, 'Elige al colaborador');
  const fecha = esFecha(d.fecha) ? d.fecha : '';
  if (!fecha) throw falla(400, 'Falta la fecha');
  const hasta = JUSTIFICAN.includes(tipo) && esFecha(d.hasta) && d.hasta >= fecha ? d.hasta : fecha;
  const motivo = texto(d.motivo, 300);
  if (motivo.length < 3) throw falla(400, 'Escribe el motivo');
  const inc = { tipo, emp: texto(d.emp, 40), nombre: e.nombre, fecha, hasta, motivo, evidencia: texto(d.evidencia, 300), solicitante: { uid: quien.uid, nombre: quien.nombre }, creado: reloj(), estado: 'pendiente', historial: [{ t: reloj(), nombre: quien.nombre, que: 'Creó la incidencia' }] };
  if (tipo === 'registro_manual') {
    if (!TIPOS.includes(d.tipoRegistro)) throw falla(400, 'Di si es entrada o salida');
    if (segDe(d.hora) === null) throw falla(400, 'Falta la hora real');
    if (fecha > local(reloj()).fecha) throw falla(400, 'No se registra a futuro');
    inc.tipoRegistro = d.tipoRegistro; inc.hora = d.hora;
  }
  if (tipo === 'anular') {
    // Se puede dar el id del registro (botón Anular del tablero) o su folio (MC-…) escrito a mano
    let regId = texto(d.registro, 80), reg = await fb().obtener(C.REG, regId);
    if (!reg && /^MC-/i.test(regId)) {
      const hallado = (await registrosEntre(fecha, fecha)).find(r => r.folio === regId.toUpperCase());
      if (hallado) { regId = hallado.id; reg = hallado; }
    }
    if (!reg || reg.emp !== inc.emp || reg.fecha !== fecha) throw falla(400, 'No encontré ese registro de ' + e.nombre + ' el ' + fecha + '. Revisa el folio.');
    if (reg.estado === 'anulado') throw falla(409, 'Ese registro ya está anulado');
    inc.registro = regId; inc.tipoRegistro = reg.tipo; inc.hora = reg.hora;
  }
  const id = await fb().agregar(C.INC, inc);
  await anotar(quien, 'Incidencia ' + INCIDENCIAS[tipo] + ' de ' + e.nombre + ' (' + fecha + ')', C.INC + '/' + id);
  // Dirección autoriza: si la crea Dirección, queda aprobada en el mismo paso (con su nombre como aprobador)
  if (direccion && d.aprobar !== false) return resolverIncidencia(quien, { id, decision: 'aprobar', nota: 'Creada y aprobada por Dirección' });
  return { ok: true, id };
}
async function resolverIncidencia(quien, d) {
  await exigir(quien, 'direccion');
  const id = texto(d.id, 60);
  const inc = await fb().obtener(C.INC, id);
  if (!inc) throw falla(404, 'No encontré esa incidencia');
  if (inc.estado !== 'pendiente') throw falla(409, 'Esa incidencia ya se resolvió (' + inc.estado + ')');
  const aprobar = d.decision === 'aprobar';
  const ahora = reloj();
  if (aprobar) await aplicar(inc, quien, ahora);
  const historial = (inc.historial || []).concat({ t: ahora, nombre: quien.nombre, que: (aprobar ? 'Aprobó' : 'Rechazó') + (d.nota ? ': ' + texto(d.nota, 200) : '') });
  await fb().actualizar(C.INC, id, { estado: aprobar ? 'aprobada' : 'rechazada', aprobador: { uid: quien.uid, nombre: quien.nombre }, resuelto: ahora, historial });
  if (!aprobar && inc.tipo === 'revision' && inc.registro) await fb().actualizar(C.REG, inc.registro, { estado: 'anulado', anulado: { por: quien.nombre, en: ahora, motivo: 'Revisión rechazada' } });
  await anotar(quien, (aprobar ? 'Aprobó ' : 'Rechazó ') + INCIDENCIAS[inc.tipo] + ' de ' + inc.nombre + ' (' + inc.fecha + ')', C.INC + '/' + id);
  return { ok: true, estado: aprobar ? 'aprobada' : 'rechazada' };
}
// Lo que pasa al aprobar: la revisión valida el registro; el manual crea uno con la hora real; anular lo marca (sin borrarlo)
async function aplicar(inc, quien, ahora) {
  if (inc.tipo === 'revision' && inc.registro) await fb().actualizar(C.REG, inc.registro, { estado: 'valido', aprobado: { por: quien.nombre, en: ahora } });
  if (inc.tipo === 'anular' && inc.registro) await fb().actualizar(C.REG, inc.registro, { estado: 'anulado', anulado: { por: quien.nombre, en: ahora, motivo: inc.motivo } });
  if (inc.tipo === 'registro_manual') {
    const c = await leerConfig();
    const e = Object.assign({}, await fb().obtener(C.EMP, inc.emp), { id: inc.emp });
    const seg = segDe(inc.hora);
    const cl = inc.tipoRegistro === 'entrada' ? clasificar(c, e, inc.fecha, seg) : { resultado: laborable(c, e, inc.fecha) ? 'salida' : 'no_laboral', tarde: 0 };
    const id = idRegistro(inc.fecha, inc.emp, inc.tipoRegistro);
    const t = Date.parse(inc.fecha + 'T' + inc.hora + ':00-06:00');
    const reg = { folio: folioDe(inc.fecha, inc.emp, inc.tipoRegistro, t), emp: inc.emp, nombre: inc.nombre, area: e.area || '', fecha: inc.fecha, tipo: inc.tipoRegistro, msgT: t, valT: ahora, hora: inc.hora, horaSeg: inc.hora + ':00', horaValidacion: local(ahora).horaSeg,
      sede: e.sede || '', sedeNombre: '', metodo: 'manual', dist: null, precision: null, resultado: cl.resultado, tarde: cl.tarde, estado: 'valido', motivoRevision: '', ip: '',
      manual: { motivo: inc.motivo, evidencia: inc.evidencia || '', solicitante: inc.solicitante.nombre, aprobador: quien.nombre } };
    const previo = await fb().obtener(C.REG, id);
    if (previo && previo.estado !== 'anulado') throw falla(409, 'Ya hay un registro de ' + inc.tipoRegistro + ' ese día (' + h12(previo.hora) + '). Si está mal, primero anúlalo.', 'duplicado');
    if (previo) await fb().guardar(C.REG, id + '_anulado_' + previo.valT, previo);
    await fb().guardar(C.REG, id, reg);
  }
}

// ── Catálogo y ajustes (solo Dirección; queda en la bitácora) ──
async function listarEmpleados(quien) {
  const { direccion } = await exigir(quien, 'encargado');
  const l = await empleados();
  const paraDireccion = e => Object.assign({}, e, { dispositivo: e.dispositivo ? { equipo: e.dispositivo.equipo || '', desde: e.dispositivo.desde || 0 } : null, altaCodigo: e.altaCodigo ? e.altaCodigo.slice(0, 4) + '-' + e.altaCodigo.slice(4) : '' });
  return { ok: true, empleados: direccion ? l.map(paraDireccion) : l.map(e => ({ id: e.id, nombre: e.nombre, area: e.area, puesto: e.puesto, sede: e.sede, entrada: e.entrada, activo: e.activo })) };
}
async function guardarEmpleado(quien, d) {
  const { c } = await exigir(quien, 'direccion');
  const e = validarEmpleado(d, c);
  const todos = await empleados();
  const otro = todos.find(x => x.telefono10 === e.telefono10 && x.id !== d.id && x.activo !== false);
  if (otro && e.activo) throw falla(409, 'Ese teléfono ya es de ' + otro.nombre);
  let id = texto(d.id, 20);
  // Sin fecha de inicio, la vigencia empieza el día del alta (no se cuentan días "sin registro" de antes)
  if (!e.desde && !id) e.desde = local(reloj()).fecha;
  if (!e.desde && id) e.desde = (todos.find(x => x.id === id) || {}).desde || '';
  if (id) {
    if (!todos.some(x => x.id === id)) throw falla(404, 'No encontré a ese colaborador');
  } else {
    const n = todos.reduce((m, x) => Math.max(m, Number(String(x.id).replace(/\D/g, '')) || 0), 0) + 1;
    id = 'EMP-' + String(n).padStart(3, '0');
  }
  // Lo de la app (teléfono ligado y código pendiente) no se toca al editar los datos
  const antes = todos.find(x => x.id === id) || {};
  await fb().guardar(C.EMP, id, Object.assign(e, { id, actualizado: reloj(), dispositivoId: antes.dispositivoId || '', dispositivo: antes.dispositivo || null, altaCodigo: antes.altaCodigo || '' }));
  await anotar(quien, (d.id ? 'Cambió' : 'Dio de alta') + ' a ' + e.nombre + ' (' + id + ')' + (e.activo ? '' : ' — inactivo'), C.EMP + '/' + id);
  return { ok: true, id };
}
function vistaConfig(c) {
  return Object.assign({}, c);
}
async function verConfig(quien, req) {
  const { c, direccion } = await exigir(quien, 'encargado');
  const bit = direccion ? (await fb().rango(C.BIT, 't', 0, reloj() + 1, 40)) : [];
  return { ok: true, config: vistaConfig(c), direccion, miIp: direccion ? ipDe(req) : '', bitacora: bit, incidencias: INCIDENCIAS, redesVistas: direccion ? await redesVistas() : [] };
}
async function guardarConfig(quien, d) {
  const { c } = await exigir(quien, 'direccion');
  const x = Object.assign({}, c);
  const entero = (v, a, b, que) => { const n = Number(v); if (!Number.isInteger(n) || n < a || n > b) throw falla(400, que + ' debe estar entre ' + a + ' y ' + b); return n; };
  const cambios = [];
  if (d.tolerancia !== undefined) x.tolerancia = entero(d.tolerancia, 0, 60, 'La tolerancia');
  if (d.limiteRetardo !== undefined) x.limiteRetardo = entero(d.limiteRetardo, 1, 240, 'El límite de retardo');
  if (x.limiteRetardo <= x.tolerancia) throw falla(400, 'El retardo grave debe empezar después de la tolerancia');
  if (d.minutosEnlace !== undefined) x.minutosEnlace = entero(d.minutosEnlace, 1, 10, 'Los minutos del enlace');
  if (d.precisionMax !== undefined) x.precisionMax = entero(d.precisionMax, 10, 500, 'La precisión del GPS');
  if (d.usarUbicacion !== undefined) x.usarUbicacion = d.usarUbicacion === true;
  if (d.margenGps !== undefined) x.margenGps = entero(d.margenGps, 0, MARGEN_MAX, 'El margen del GPS');
  if (d.feriados !== undefined) x.feriados = [...new Set((Array.isArray(d.feriados) ? d.feriados : []).filter(esFecha))].sort();
  if (d.alertas !== undefined) x.alertas = { a1: d.alertas.a1 === true, a16: d.alertas.a16 === true, a41: d.alertas.a41 === true, semanal: d.alertas.semanal === true, faltan: d.alertas.faltan === true };
  if (d.horaFaltan !== undefined) { if (segDe(d.horaFaltan) === null) throw falla(400, 'La hora de la lista de quién falta no es válida'); x.horaFaltan = d.horaFaltan; }
  if (d.encargados !== undefined) x.encargados = [...new Set((Array.isArray(d.encargados) ? d.encargados : []).map(u => texto(u, 128)).filter(Boolean))];
  if (d.bono !== undefined) {
    const dias = Number(d.bono.diasSueldo);
    if (!(dias > 0 && dias <= 5)) throw falla(400, 'El bono debe ser entre 0.5 y 5 días de sueldo');
    const aprobada = d.bono.aprobada === true;
    x.bono = { diasSueldo: dias, aprobada, por: aprobada ? (c.bono.aprobada && c.bono.diasSueldo === dias ? c.bono.por : quien.nombre) : '', en: aprobada ? (c.bono.aprobada && c.bono.diasSueldo === dias ? c.bono.en : reloj()) : 0 };
  }
  if (d.sedes !== undefined) {
    x.sedes = (Array.isArray(d.sedes) ? d.sedes : []).slice(0, 10).map((s, i) => {
      const lat = Number(s.lat), lng = Number(s.lng), radio = Number(s.radio);
      const nombre = texto(s.nombre, 60);
      if (!nombre) throw falla(400, 'Cada sede necesita nombre');
      if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || (lat === 0 && lng === 0) || !Number.isFinite(lat) || !Number.isFinite(lng)) throw falla(400, 'La ubicación de ' + nombre + ' no es válida');
      if (!(radio >= 10 && radio <= 300)) throw falla(400, 'El radio de ' + nombre + ' debe estar entre 10 y 300 m');
      const ip = [...new Set(String(s.ip || '').toLowerCase().split(/[\s,;]+/).filter(Boolean))].slice(0, 6).join(', ');
      if (ip && !ip.split(', ').every(x => /^(\d{1,3}\.){3}\d{1,3}$/.test(x) || /^[0-9a-f:]{2,45}$/.test(x))) throw falla(400, 'La IP de ' + nombre + ' no es válida');
      const m = s.medida && Number.isFinite(Number(s.medida.precision)) ? { precision: Math.round(Number(s.medida.precision)), muestras: Math.round(Number(s.medida.muestras) || 1), en: Number(s.medida.en) || reloj() } : null;
      const modo = ['ambos', 'wifi'].includes(s.modo) ? s.modo : 'cualquiera';
      if (modo !== 'cualquiera' && !ip) throw falla(400, nombre + ': para exigir el WiFi primero registra su IP (Usar la IP de esta conexión, conectado a su WiFi)');
      return Object.assign({ id: texto(s.id, 20) || 'S' + (Date.now().toString(36) + i).slice(-6), nombre, lat, lng, radio: Math.round(radio), ip, modo }, m ? { medida: m } : {});
    });
  }
  ['tolerancia', 'limiteRetardo', 'minutosEnlace', 'precisionMax', 'margenGps', 'usarUbicacion', 'feriados', 'alertas', 'horaFaltan', 'encargados', 'bono', 'sedes'].forEach(k => { if (JSON.stringify(c[k]) !== JSON.stringify(x[k])) cambios.push(k); });
  if (!cambios.length) return { ok: true, config: vistaConfig(c), sinCambios: true };
  await fb().guardar(C.CONFIG, 'general', x);
  await anotar(quien, 'Cambió ajustes: ' + cambios.join(', ') + (cambios.includes('bono') ? ' (regla de bono ' + (x.bono.aprobada ? 'APROBADA, ' + x.bono.diasSueldo + ' día(s) de sueldo' : 'sin aprobar') + ')' : ''), C.CONFIG + '/general');
  return { ok: true, config: vistaConfig(x) };
}
// "Probar desde aquí": dice a qué distancia está cada sede y si se aceptaría (no registra nada)
async function probarUbicacion(quien, d, req) {
  const { c } = await exigir(quien, 'encargado');
  const ubic = leerUbicacion(d.ubicacion);
  if (!ubic && c.usarUbicacion) throw falla(400, 'No llegó la ubicación. Da permiso de ubicación y reintenta.');
  const ip = ipDe(req);
  return { ok: true, usarUbicacion: !!c.usarUbicacion, precision: ubic ? Math.round(ubic.precision) : null, precisionMax: c.precisionMax, sedes: c.sedes.map(s => {
    const x = ubic ? dentro(s, ubic, c) : { dist: null, margen: 0, ok: false };
    const wifi = mismaRed(s, ip);
    const modo = c.usarUbicacion ? (s.modo || 'cualquiera') : 'wifi';
    return { id: s.id, nombre: s.nombre, radio: s.radio, dist: x.dist, margen: x.margen, wifi, modo, pasa: modo === 'ambos' ? x.ok && wifi : modo === 'wifi' ? wifi : x.ok || wifi };
  }) };
}
// ── Borrar cosas sueltas (Dirección). Se borra de verdad, pero queda anotado en la bitácora qué era ──
async function borrarRegistro(quien, d) {
  await exigir(quien, 'direccion');
  const id = texto(d.id, 80);
  const r = await fb().obtener(C.REG, id);
  if (!r) throw falla(404, 'Ese registro ya no existe');
  await fb().borrar(C.REG, id);
  // Su revisión pendiente (si había) ya no tiene sentido
  for (const i of await fb().buscarIgual(C.INC, 'registro', id, 20)) if (i.estado === 'pendiente') await fb().borrar(C.INC, i.id);
  await anotar(quien, 'Borró la ' + r.tipo + ' de ' + r.nombre + ' del ' + r.fecha + ' (' + h12(r.hora) + ', folio ' + r.folio + ')', C.REG + '/' + id);
  return { ok: true };
}
// Borrar una incidencia deshace lo que hizo al aprobarse: la anulación devuelve el registro, el registro manual se quita
// y la revisión se lleva su registro "en revisión"
async function borrarIncidencia(quien, d) {
  await exigir(quien, 'direccion');
  const id = texto(d.id, 60);
  const inc = await fb().obtener(C.INC, id);
  if (!inc) throw falla(404, 'Esa incidencia ya no existe');
  if (inc.registro) {
    const r = await fb().obtener(C.REG, inc.registro);
    if (r && inc.tipo === 'anular' && inc.estado === 'aprobada' && r.estado === 'anulado') await fb().actualizar(C.REG, inc.registro, { estado: 'valido', anulado: null });
    if (r && inc.tipo === 'revision' && r.estado === 'revision') await fb().borrar(C.REG, inc.registro);
  }
  if (inc.tipo === 'registro_manual' && inc.estado === 'aprobada') {
    const rid = idRegistro(inc.fecha, inc.emp, inc.tipoRegistro);
    const r = await fb().obtener(C.REG, rid);
    if (r && r.metodo === 'manual') await fb().borrar(C.REG, rid);
  }
  await fb().borrar(C.INC, id);
  await anotar(quien, 'Borró la incidencia ' + (INCIDENCIAS[inc.tipo] || inc.tipo) + ' de ' + inc.nombre + ' (' + inc.fecha + ', ' + inc.estado + ')', C.INC + '/' + id);
  return { ok: true };
}
// Borrar a un colaborador del catálogo (su teléfono deja de servir). Sus registros pasados se quedan
async function borrarEmpleado(quien, d) {
  await exigir(quien, 'direccion');
  const id = texto(d.id, 20);
  const e = await fb().obtener(C.EMP, id);
  if (!e) throw falla(404, 'Ese colaborador ya no existe');
  if (e.altaCodigo) await fb().borrar(C.ALT, e.altaCodigo);
  await fb().borrar(C.EMP, id);
  await anotar(quien, 'Borró del catálogo a ' + e.nombre + ' (' + id + ', tel. ' + (e.telefono10 || '') + ')', C.EMP + '/' + id);
  return { ok: true };
}

// "Empezar de cero" (antes de arrancar en serio): borra registros de prueba, incidencias, alertas, cierres y enlaces
// pendientes. NO toca el catálogo, los teléfonos ligados, las sedes ni las reglas. Queda anotado en la bitácora.
const DE_PRUEBA = ['REG', 'INC', 'ALE', 'CIE', 'TOK', 'RET'];
async function borrarRegistros(quien, d) {
  await exigir(quien, 'direccion');
  if (d.confirmar !== 'BORRAR') throw falla(400, 'Escribe BORRAR para confirmar');
  const borrados = {};
  for (const k of DE_PRUEBA) borrados[C[k]] = await fb().vaciar(C[k], 5000);
  const total = Object.values(borrados).reduce((a, n) => a + n, 0);
  await anotar(quien, 'Empezó de cero: borró ' + total + ' documentos de prueba (' + Object.entries(borrados).filter(([, n]) => n).map(([k, n]) => k.replace('mc_', '') + ' ' + n).join(', ') + ')', 'empezar_de_cero');
  return { ok: true, borrados, total };
}
// ── Redes vistas en intentos rechazados por WiFi: Dirección las revisa y, si eran de la sede, las agrega ──
// Sirve para teléfonos que salen por otra dirección (por ejemplo IPv6) aunque estén en el mismo WiFi.
const redDeIp = ip => (ip.includes(':') ? red64(ip) + '::/64' : ip);
async function anotarRedVista(ip, e, sede, t) {
  const doc = (await fb().obtener(C.ALE, 'redes')) || {};
  const red = redDeIp(ip);
  const lista = (doc.lista || []).filter(x => !(x.red === red && x.emp === e.id));
  lista.unshift({ ip, red, tipo: ip.includes(':') ? 'IPv6' : 'IPv4', emp: e.id, nombre: e.nombre, sede: sede ? sede.id : '', sedeNombre: sede ? sede.nombre : '', t });
  await fb().guardar(C.ALE, 'redes', { lista: lista.slice(0, 15) });
}
async function redesVistas() {
  const c = await leerConfig();
  const doc = (await fb().obtener(C.ALE, 'redes')) || {};
  // Las que ya quedaron agregadas a su sede ya no se enseñan
  return (doc.lista || []).filter(x => { const s = sedeDe(c, x.sede); return !s || !mismaRed(s, x.ip); });
}
async function agregarRed(quien, d) {
  const { c } = await exigir(quien, 'direccion');
  const sede = sedeDe(c, texto(d.sede, 20));
  if (!sede) throw falla(404, 'Esa sede ya no existe');
  const ip = texto(d.ip, 45).toLowerCase();
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && !/^[0-9a-f:]{2,45}$/.test(ip)) throw falla(400, 'Esa dirección no es válida');
  if (!mismaRed(sede, ip)) {
    const ips = ipsDe(sede).concat(ip).slice(-6);
    await fb().guardar(C.CONFIG, 'general', Object.assign({}, c, { sedes: c.sedes.map(s => (s.id === sede.id ? Object.assign({}, s, { ip: ips.join(', ') }) : s)) }));
    await anotar(quien, 'Agregó la red ' + redDeIp(ip) + ' al WiFi de ' + sede.nombre, C.CONFIG + '/general');
  }
  return { ok: true };
}
async function purgarAnterior(quien, d) {
  await exigir(quien, 'direccion');
  if (d.confirmar !== 'BORRAR') throw falla(400, 'Escribe BORRAR para confirmar');
  const borrados = {};
  for (const col of ANTERIOR) borrados[col] = await fb().vaciar(col, 5000);
  await anotar(quien, 'Borró los datos del checador anterior: ' + JSON.stringify(borrados), 'checador_anterior');
  return { ok: true, borrados };
}

// ── Lo del propio colaborador en el gestor ("Empleado ve sus registros") ──
async function mio(quien) {
  const p = await papel(quien);
  const perfil = await fb().perfil(quien.uid);
  const tel = diez(perfil && perfil.whatsapp10);
  const emps = await empleados();
  const e = emps.find(x => x.uid === quien.uid) || (tel ? emps.find(x => x.telefono10 === tel && x.activo !== false) : null);
  const base = { ok: true, direccion: p.direccion, encargado: p.encargado };
  if (!e) return Object.assign(base, { empleado: null });
  const hoy = local(reloj()).fecha, desde = sumarDias(hoy, -13);
  const regs = (await registrosEntre(desde, hoy)).filter(r => r.emp === e.id);
  return Object.assign(base, { empleado: { id: e.id, nombre: e.nombre, entrada: e.entrada, sede: (sedeDe(p.c, e.sede) || {}).nombre || '' },
    registros: regs.map(r => ({ fecha: r.fecha, tipo: r.tipo, hora: r.horaSeg || r.hora, resultado: r.resultado, folio: r.folio, estado: r.estado, metodo: r.metodo })).sort((a, b) => (b.fecha + b.tipo).localeCompare(a.fecha + a.tipo)) });
}

// ── Alertas a Dirección y encargados (sección 07): 08:01, 08:16 y 08:41 según el horario de cada quien; sábado ──
async function alertas(ahora) {
  const t = ahora || reloj(), l = local(t);
  if (l.seg < 5 * 3600 || l.seg > 14 * 3600 + 59 * 60) return [];
  const c = await leerConfig();
  const salida = [];
  const umbrales = [['a1', 1, 'Aún sin registro de entrada'], ['a16', c.tolerancia + 1, 'Pasó la tolerancia y no han registrado'], ['a41', c.limiteRetardo + 1, 'Retardo grave o sin registro']].filter(u => c.alertas[u[0]]);
  if (umbrales.length && l.seg < 13 * 3600) {
    const emps = (await empleados()).filter(e => laborable(c, e, l.fecha) && vigente(e, l.fecha));
    // Qué toca ahora: cada umbral, por cada hora de entrada distinta, una sola vez (y dentro de 2 horas)
    const tocan = [];
    umbrales.forEach(([k, min, titulo]) => [...new Set(emps.map(e => e.entrada))].forEach(h => {
      const s = (segDe(h) || 0) + min * 60;
      if (l.seg >= s && l.seg < s + 7200) tocan.push({ clave: k + '_' + h, k, h, titulo, s });
    }));
    if (tocan.length) {
      const enviadas = ((await fb().obtener(C.ALE, l.fecha)) || {}).enviadas || [];
      const nuevas = tocan.filter(x => !enviadas.includes(x.clave));
      if (nuevas.length) {
        const [regs, incs] = await Promise.all([registrosEntre(l.fecha, l.fecha), incidenciasEntre(l.fecha, l.fecha)]);
        for (const x of nuevas) {
          if (!(await fb().reservar(C.ALE, l.fecha + '_' + x.clave, 'dia', l.fecha))) continue;
          const grupo = emps.filter(e => e.entrada === x.h).map(e => estadoDia(c, e, l.fecha, regs, incs, t));
          const sin = grupo.filter(g => !g.entrada && g.situacion !== 'justificado' && g.situacion !== 'falta').map(g => g.nombre);
          const graves = x.k === 'a41' ? grupo.filter(g => g.entrada && ['retardo', 'grave'].includes(g.entrada.resultado)).map(g => g.nombre + ' ' + h12(g.entrada.hora) + ' (' + RESULTADOS[g.entrada.resultado].toLowerCase() + ')') : [];
          if (sin.length || graves.length) {
            salida.push({ clave: x.k, titulo: 'Maya Check: ' + x.titulo, texto: '*Maya Check · ' + h12(hhmm(x.s)) + '* (entrada ' + h12(x.h) + ')\n' +
              (sin.length ? x.titulo + ': ' + sin.join(', ') + '.\nSin registro no es falta: puede tener permiso, comisión o una falla. Concílialo antes de confirmar.' : '') +
              (graves.length ? (sin.length ? '\n' : '') + 'Llegaron tarde: ' + graves.join(', ') + '.' : '') });
          }
        }
        await fb().guardar(C.ALE, l.fecha, { enviadas: enviadas.concat(nuevas.map(x => x.clave)) });
      }
    }
  }
  // Lista de quién falta de checar, a una hora fija (8:40 am por omisión), solo a Dirección. Quien entra más tarde
  // todavía no cuenta, y quien tiene permiso o vacaciones aprobados tampoco
  const hf = segDe(c.horaFaltan) || segDe('08:40');
  if (c.alertas.faltan && l.seg >= hf && l.seg < hf + 7200) {
    const emps = (await empleados()).filter(e => laborable(c, e, l.fecha) && vigente(e, l.fecha) && (segDe(e.entrada) || 0) <= hf);
    if (emps.length && await fb().reservar(C.ALE, 'faltan', 'dia', l.fecha)) {
      const [regs, incs] = await Promise.all([registrosEntre(l.fecha, l.fecha), incidenciasEntre(l.fecha, l.fecha)]);
      const est = emps.map(e => estadoDia(c, e, l.fecha, regs, incs, t));
      const faltan = est.filter(x => !x.entrada && x.situacion !== 'justificado' && x.situacion !== 'falta');
      const just = est.filter(x => x.situacion === 'justificado').map(x => x.nombre);
      salida.push({ clave: 'faltan', soloDireccion: true, titulo: 'Maya Check: quién falta de checar', texto: '*Maya Check · ' + h12(hhmm(hf)) + '*\n' +
        (faltan.length ? 'Faltan de checar entrada (' + faltan.length + ' de ' + est.length + '):\n' + faltan.map(x => '• ' + x.nombre + ' (entra ' + h12(x.horario) + ')').join('\n') + '\nSin registro no es falta: puede tener permiso o comisión.'
          : '✅ Ya checaron todos (' + est.length + ').') + (just.length ? '\nCon permiso o vacaciones: ' + just.join(', ') + '.' : '') });
    }
  }
  // Semanal, cada sábado (después de las 14:00): resumen y acumulaciones, sin sanción automática
  if (c.alertas.semanal && l.dia === 6 && l.seg >= 14 * 3600 && await fb().reservar(C.ALE, 'semanal', 'dia', l.fecha)) {
    const r = await calcular(c, sumarDias(l.fecha, -5), l.fecha);
    if (r.personas.length) {
      const lineas = r.personas.map(p => '• ' + p.nombre + ': ' + p.asistencias + '/' + p.programados + ' asistencias' + (p.retardo + p.grave ? ' · ' + (p.retardo + p.grave) + ' retardo(s), ' + p.minutosRetraso + ' min' : '') +
        (p.justificados ? ' · ' + p.justificados + ' permiso(s)' : '') + (p.faltas ? ' · ' + p.faltas + ' falta(s) confirmada(s)' : '') + (p.sinRegistro ? ' · ' + p.sinRegistro + ' sin registro' : ''));
      const acum = r.personas.filter(p => p.acumula).map(p => p.nombre);
      salida.push({ clave: 'semanal', titulo: 'Maya Check: resumen semanal', texto: '*Maya Check · semana del ' + fechaCorta(r.desde) + ' al ' + fechaCorta(r.hasta) + '*\n' + lineas.join('\n') +
        (acum.length ? '\n\n⚠️ Acumulan 3 o más retardos: ' + acum.join(', ') + '. Es un aviso: no se aplica ninguna sanción automática.' : '') + '\n\nDetalle y CSV: gestor → Maya Check → Reportes.' });
    }
  }
  // Limpieza de enlaces vencidos (no guardan nada útil)
  try { for (const col of [C.TOK, C.RET, C.ALT]) for (const v of await fb().anteriores(col, 'expira', t - 3600000)) await fb().borrar(col, v.id); } catch (e) { /* no es importante */ }
  return salida;
}
async function destinatarios() {
  const c = await leerConfig();
  return (await fb().leerColeccion('usuarios')).filter(u => u && typeof u.uid === 'string' && (u.rol === 'admin' || c.encargados.includes(u.uid)));
}
// Resumen mensual a Dirección (botón "Enviar resumen a Dirección")
async function textoMensual(quien, d) {
  const r = await reporte(quien, d);
  const lineas = r.personas.map(p => '• ' + p.nombre + ': ' + (p.puntualidad == null ? '—' : p.puntualidad + ' %') + ' puntualidad · ' + p.asistencias + '/' + p.elegibles + ' días elegibles' +
    (p.retardo + p.grave ? ' · ' + (p.retardo + p.grave) + ' retardo(s)' : '') + (p.faltas ? ' · ' + p.faltas + ' falta(s)' : '') + (r.bono.aprobada && p.bono ? ' · bono: ' + p.bono + (p.bonoSugerido ? ' ($' + p.bonoSugerido.toLocaleString('es-MX') + ')' : '') : ''));
  return { titulo: 'Maya Check: resumen ' + r.desde + ' a ' + r.hasta, texto: '*Maya Check · ' + fechaCorta(r.desde) + ' al ' + fechaCorta(r.hasta) + '*\n' + lineas.join('\n') + (r.bono.aprobada ? '' : '\n\nLa regla de bono no está aprobada: no se sugiere ningún monto.') + '\nNingún ajuste de nómina se aplica sin autorización.' };
}

module.exports = {
  h12, mismaRed, red64, C, TIPOS, RESULTADOS, INCIDENCIAS, ANTERIOR, usarReloj, local, clasificar, comando, folioDe, textoRecibo, ipDe, metros,
  atenderWhatsApp, miAsistencia, infoToken, validar, crearAlta, quitarTelefono, ligarTelefono, appEstado, appReto, appChecar, mensajeApp, tablero, reporte, cerrarMes, listarIncidencias, crearIncidencia, resolverIncidencia,
  listarEmpleados, guardarEmpleado, verConfig, guardarConfig, purgarAnterior, agregarRed, borrarRegistros, borrarRegistro, borrarIncidencia, borrarEmpleado, probarUbicacion, MARGEN_MAX, mio, alertas, destinatarios, textoMensual, leerConfig
};
