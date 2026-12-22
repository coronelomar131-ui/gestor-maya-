// Pruebas de aceptación de Maya Check (sección 10 del documento): casos normales, de excepción, cierre y seguridad.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { usar } = require('./firebase');
const mc = require('./checador');
const manejar = require('../api/checador');
const wa = require('./whatsapp');

function crearBase() {
  const cols = new Map();
  const col = n => cols.get(n) || cols.set(n, new Map()).get(n);
  const copia = v => (v == null ? v : JSON.parse(JSON.stringify(v)));
  let auto = 0;
  return {
    col,
    async obtener(c, id) { return copia(col(c).get(id)) || null; },
    async guardar(c, id, d) { col(c).set(id, copia(d)); },
    async crear(c, id, d) { if (col(c).has(id)) return false; col(c).set(id, copia(d)); return true; },
    async agregar(c, d) { const id = 'a' + (++auto); col(c).set(id, copia(d)); return id; },
    async actualizar(c, id, d) { if (!col(c).has(id)) throw new Error('no existe ' + c + '/' + id); col(c).set(id, Object.assign(col(c).get(id), copia(d))); },
    async borrar(c, id) { col(c).delete(id); },
    async modificar(c, id, fn) { const d = col(c).get(id); if (!d) return null; const x = fn(copia(d)); if (x) Object.assign(d, x); return x || null; },
    async buscarIgual(c, campo, valor, limite) { return [...col(c)].filter(([, d]) => d[campo] === valor).slice(0, limite || 1e9).map(([id, d]) => Object.assign({ id }, copia(d))); },
    async rango(c, campo, desde, hasta, limite) { return [...col(c)].filter(([, d]) => d[campo] >= desde && d[campo] < hasta).sort((a, b) => (a[1][campo] < b[1][campo] ? 1 : -1)).slice(0, limite || 50).map(([id, d]) => Object.assign({ id }, copia(d))); },
    async leerColeccion(c) { return [...col(c)].map(([id, d]) => Object.assign({ id }, copia(d))); },
    async anteriores(c, campo, valor) { return [...col(c)].filter(([, d]) => d[campo] < valor).map(([id, d]) => Object.assign({ id }, copia(d))); },
    async reservar(c, id, campo, valor) { const d = col(c).get(id); if (d && d[campo] === valor) return false; col(c).set(id, Object.assign({}, d, { [campo]: valor })); return true; },
    async perfil(uid) { return copia([...col('usuarios').values()].find(u => u.uid === uid)) || null; },
    async cuentaCreada() { return 0; },
    async verificarIdToken(t) { if (!/^t:/.test(t)) throw new Error('token'); return { uid: t.slice(2), email: t.slice(2) + '@maya.mx' }; },
    async vaciar(c) { const n = col(c).size; col(c).clear(); return n; }
  };
}

let db, ahora;
const SEDE = { lat: 19.4326077, lng: -99.1332081 };
const aLas = (hora, fecha = '2026-12-14') => { ahora = Date.parse(fecha + 'T' + hora + (hora.length === 5 ? ':00' : '') + '-06:00'); }; // 14 dic 2026: lunes
let jit = 0;
const enSede = (m = {}) => Object.assign({ lat: SEDE.lat + 0.0001 + (++jit) * 0.0000013, lng: SEDE.lng + jit * 0.0000011, precision: 15 }, m); // ~11 m, cada lectura un poco distinta (como en la vida real)
const lejos = () => ({ lat: SEDE.lat + 0.01, lng: SEDE.lng, precision: 12 }); // ~1.1 km
const enviados = [];
wa.configurado = () => true;
wa.enviarTexto = async (tel, t) => { enviados.push({ tel, t }); return { ok: true }; };

async function pedir(uid, datos, ip) {
  const req = { method: 'POST', headers: Object.assign({ 'x-real-ip': ip || '201.1.1.1' }, uid ? { authorization: 'Bearer t:' + uid } : {}), body: datos };
  const res = { setHeader() {}, status(s) { this.codigo = s; return this; }, json(j) { this.cuerpo = j; return this; } };
  await manejar(req, res);
  return { status: res.codigo, c: res.cuerpo };
}
const ok = async (uid, datos) => { const r = await pedir(uid, datos); assert.equal(r.status, 200, JSON.stringify(r.c)); return r.c; };

beforeEach(async () => {
  db = crearBase(); usar(db); enviados.length = 0;
  aLas('07:00'); mc.usarReloj(() => ahora);
  [['dir', 'Omar Dirección', 'admin'], ['enc', 'Elena Encargada', 'almacen'], ['ven', 'Víctor Ventas', 'vendedor']].forEach(([uid, nombre, rol], i) => db.col('usuarios').set('u' + i, { uid, nombre, rol, whatsapp10: '55000000' + String(i).padStart(2, '0') }));
  await ok('dir', { accion: 'config_guardar', sedes: [{ nombre: 'Bodega Centro', lat: SEDE.lat, lng: SEDE.lng, radio: 50, ip: '200.10.10.10' }], encargados: ['enc'], usarUbicacion: true }); // las pruebas de GPS necesitan la ubicación prendida (por omisión va apagada: solo WiFi)
  const sede = (await ok('dir', { accion: 'config' })).config.sedes[0].id;
  for (const [nombre, tel, entrada, sueldo] of [['Ana López', '5511111111', '08:00', 400], ['Beto Ruiz', '5522222222', '08:00', 350], ['Carla Díaz', '5533333333', '09:00', 500]]) {
    await ok('dir', { accion: 'empleado_guardar', nombre, telefono: tel, area: 'Almacén', puesto: 'Auxiliar', sede, entrada, dias: [1, 2, 3, 4, 5, 6], sueldoDiario: sueldo, desde: '2026-01-01' });
  }
});

// WhatsApp → token → página → validación. Regresa la respuesta de validar (o el error)
async function registrar(tel, cmd, hora, fecha, ubic, ip) {
  aLas(hora, fecha);
  const r = await mc.atenderWhatsApp('521' + tel, cmd, ahora, 'https://gestor');
  const token = (/#t=([A-Za-z0-9_-]+)/.exec(r.texto) || [])[1];
  if (!token) return { texto: r.texto };
  ahora += 20000; // lo que tarda en abrir el enlace
  const info = await pedir(null, { accion: 'token_info', token });
  const v = await pedir(null, { accion: 'validar', token, ubicacion: ubic === undefined ? enSede() : ubic }, ip);
  return { token, info: info.c, status: v.status, c: v.c, texto: r.texto };
}

test('Normales: entrada puntual, tolerancia, retardo y grave con folio, hora local y recibo por WhatsApp', async () => {
  const casos = [['5511111111', '07:59:59', 'puntual'], ['5522222222', '08:15:30', 'tolerancia'], ['5533333333', '09:16:00', 'retardo']];
  for (const [tel, hora, res] of casos) {
    const r = await registrar(tel, 'ENTRADA', hora);
    assert.equal(r.status, 200, JSON.stringify(r.c));
    assert.equal(r.c.recibo.resultado, res, tel);
    assert.match(r.c.recibo.folio, /^MC-20261214-\d{3}E\d{3}$/);
  }
  assert.equal((await registrar('5511111111', 'ENTRADA', '08:00:59', '2026-12-15')).c.recibo.resultado, 'puntual', '08:00:59 todavía es puntual');
  assert.equal((await registrar('5522222222', 'ENTRADA', '08:41:00', '2026-12-15')).c.recibo.resultado, 'grave');
  assert.equal((await registrar('5533333333', 'ENTRADA', '09:40:00', '2026-12-15')).c.recibo.resultado, 'retardo', 'horario distinto: 09:00 + 40');
  const r = await registrar('5511111111', 'ENTRADA', '07:57', '2026-12-16');
  assert.equal(r.info.nombre, 'Ana López');
  assert.equal(r.info.sede, 'Bodega Centro');
  assert.match(mc.textoRecibo(r.c.recibo), /^✅ \*Ana López\*\nEntrada registrada 7:57 am \| Puntual \| Folio MC-20261216-/);
  assert.ok(enviados.some(x => x.tel === '5511111111' && /Entrada registrada 7:57 am \| Puntual/.test(x.t)));
  // Salida y fecha local: a las 23:30 de México ya es otro día en UTC, pero la jornada es la de México
  const s = await registrar('5511111111', 'SALIDA', '23:30', '2026-12-16');
  assert.equal(s.c.recibo.fecha, '2026-12-16');
  assert.equal(s.c.recibo.resultado, 'salida');
  const reg = db.col('mc_registros').get('2026-12-16_EMP-001_entrada');
  assert.equal(reg.metodo, 'gps');
  assert.ok(reg.dist < 50 && reg.horaValidacion && reg.msgT < reg.valT);
});

test('Normales: día no laboral, MI ASISTENCIA y reporte semanal', async () => {
  const dom = await registrar('5511111111', 'ENTRADA', '10:00', '2026-12-20'); // domingo
  assert.equal(dom.c.recibo.resultado, 'no_laboral');
  await registrar('5511111111', 'ENTRADA', '08:20', '2026-12-14');
  aLas('18:00', '2026-12-15');
  const mi = await mc.atenderWhatsApp('5215511111111', 'mi asistencia', ahora, 'https://gestor');
  assert.match(mi.texto, /lun 14 de dic: entrada 8:20 am Retardo/);
  aLas('15:00', '2026-12-19');
  const rep = await ok('dir', { accion: 'reporte', desde: '2026-12-14', hasta: '2026-12-19' });
  const ana = rep.personas.find(p => p.nombre === 'Ana López');
  assert.deepEqual([ana.programados, ana.asistencias, ana.retardo, ana.minutosRetraso, ana.sinRegistro, ana.faltas], [6, 1, 1, 20, 5, 0], 'sin registro ≠ falta');
});

test('Excepción: fuera de sede, GPS impreciso, sin permiso con WiFi de oficina, WiFi caído y revisión', async () => {
  let r = await registrar('5511111111', 'ENTRADA', '07:55', undefined, lejos());
  assert.equal(r.status, 422);
  assert.equal(r.c.motivo, 'fuera');
  assert.match(r.c.error, /a 1\.1 km de Bodega Centro/);
  assert.equal(r.c.puedeRevision, true);
  assert.equal(db.col('mc_registros').size, 0, 'nunca se registra sola fuera de la sede');
  // Mandar a revisión: queda guardado "en revisión" con la hora del mensaje y una incidencia pendiente
  ahora += 60000;
  const rev = await pedir(null, { accion: 'validar', token: r.token, revision: true, motivo: 'Estoy en la bodega, el GPS falla' });
  assert.equal(rev.status, 200, JSON.stringify(rev.c));
  assert.equal(rev.c.recibo.estado, 'revision');
  assert.equal(rev.c.recibo.hora, '07:55');
  const inc = [...db.col('mc_incidencias').values()].find(i => i.tipo === 'revision');
  assert.equal(inc.estado, 'pendiente');
  // GPS impreciso: reintento, no rechazo
  r = await registrar('5522222222', 'ENTRADA', '07:58', undefined, enSede({ precision: 900 }));
  assert.equal(r.c.motivo, 'impreciso');
  // Sin permiso de ubicación pero en el WiFi de la oficina (IP pública fija)
  r = await registrar('5522222222', 'ENTRADA', '07:59', undefined, null, '200.10.10.10');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-002_entrada').metodo, 'wifi');
  // WiFi caído y sin ubicación
  r = await registrar('5533333333', 'ENTRADA', '08:50', undefined, null, '187.1.2.3');
  assert.equal(r.c.motivo, 'sin_ubicacion');
});

test('Excepción: token vencido, de un solo uso, duplicado, teléfono no registrado e inactivo', async () => {
  aLas('07:50');
  let w = await mc.atenderWhatsApp('5215511111111', 'Entrada', ahora, 'https://gestor');
  const token = /#t=([A-Za-z0-9_-]+)/.exec(w.texto)[1];
  ahora += 3 * 60000; // vence a los 2 min
  let v = await pedir(null, { accion: 'validar', token, ubicacion: enSede() });
  assert.equal(v.status, 410);
  assert.equal(v.c.motivo, 'vencido');
  const r = await registrar('5511111111', 'ENTRADA', '07:56');
  assert.equal(r.status, 200);
  v = await pedir(null, { accion: 'validar', token: r.token, ubicacion: enSede() });
  assert.equal(v.status, 410, 'el enlace sirve una sola vez');
  aLas('08:30');
  w = await mc.atenderWhatsApp('5215511111111', 'ENTRADA', ahora, 'https://gestor');
  assert.match(w.texto, /ya está registrada: 7:56 am \| Puntual \| Folio MC-/);
  assert.equal(db.col('mc_registros').size, 1, 'sin duplicados');
  assert.match((await mc.atenderWhatsApp('5219999999999', 'ENTRADA', ahora, 'https://gestor')).texto, /no está registrado en Maya Check/);
  assert.equal(await mc.atenderWhatsApp('5215511111111', 'hola pepito', ahora, 'https://gestor'), null, 'lo demás lo atiende Pepito');
  await ok('dir', { accion: 'empleado_guardar', id: 'EMP-002', nombre: 'Beto Ruiz', telefono: '5522222222', dias: [1, 2, 3, 4, 5, 6], activo: false });
  assert.match((await mc.atenderWhatsApp('5215522222222', 'ENTRADA', ahora, 'https://gestor')).texto, /no está registrado/);
});

test('Excepción: registro manual autorizado y anulación auditada (el original no se borra)', async () => {
  aLas('10:00');
  const id = (await ok('enc', { accion: 'incidencia_crear', tipo: 'registro_manual', emp: 'EMP-003', fecha: '2026-12-14', tipoRegistro: 'entrada', hora: '08:55', motivo: 'Sin internet en su teléfono', evidencia: 'Foto en el grupo' })).id;
  assert.equal(db.col('mc_incidencias').get(id).estado, 'pendiente', 'el encargado gestiona; Dirección autoriza');
  assert.equal((await pedir('enc', { accion: 'incidencia_resolver', id, decision: 'aprobar' })).status, 403);
  await ok('dir', { accion: 'incidencia_resolver', id, decision: 'aprobar' });
  const reg = db.col('mc_registros').get('2026-12-14_EMP-003_entrada');
  assert.deepEqual([reg.metodo, reg.resultado, reg.manual.aprobador, reg.manual.solicitante], ['manual', 'puntual', 'Omar Dirección', 'Elena Encargada']);
  await ok('dir', { accion: 'incidencia_crear', tipo: 'anular', emp: 'EMP-003', fecha: '2026-12-14', registro: '2026-12-14_EMP-003_entrada', motivo: 'Capturado por error' });
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-003_entrada').estado, 'anulado');
  assert.ok([...db.col('mc_bitacora').values()].some(b => /Aprobó Anular registro de Carla Díaz/.test(b.que)));
});

test('Cierre y seguridad: permisos por rol, sueldo solo para Dirección y conciliación', async () => {
  assert.equal((await pedir('ven', { accion: 'tablero' })).status, 403);
  assert.equal((await pedir('enc', { accion: 'tablero' })).status, 200);
  assert.equal((await pedir('enc', { accion: 'config_guardar', tolerancia: 30 })).status, 403);
  assert.equal((await pedir('enc', { accion: 'empleado_guardar', nombre: 'X', telefono: '5500000009' })).status, 403);
  assert.equal((await pedir(null, { accion: 'tablero' })).status, 401);
  const emps = await ok('enc', { accion: 'empleados' });
  assert.equal(emps.empleados[0].sueldoDiario, undefined);
  aLas('12:00');
  const rep = await ok('enc', { accion: 'reporte', desde: '2026-12-14', hasta: '2026-12-14' });
  assert.ok(rep.personas.length);
  assert.equal(rep.personas[0].sueldoDiario, undefined);
  assert.equal(rep.personas[0].bonoSugerido, undefined);
  // El colaborador ve lo suyo (cuenta del gestor ligada por su WhatsApp)
  db.col('usuarios').set('u9', { uid: 'ana', nombre: 'Ana López', rol: 'checador', whatsapp10: '5511111111' });
  await registrar('5511111111', 'ENTRADA', '07:50');
  const mio = await ok('ana', { accion: 'mio' });
  assert.equal(mio.empleado.nombre, 'Ana López');
  assert.equal(mio.registros.length, 1);
  assert.equal(mio.direccion, false);
  assert.equal((await pedir('dir', { accion: 'purgar_anterior', confirmar: 'si' })).status, 400);
  db.col('checador_dias').set('2026-12-01', { registros: [] });
  assert.equal((await ok('dir', { accion: 'purgar_anterior', confirmar: 'BORRAR' })).borrados.checador_dias, 1);
});

test('Bono mensual: regla sin aprobar no sugiere monto; aprobada, 1 día de sueldo si cumple; cierre del mes', async () => {
  // Ana puntual todo noviembre (lunes a sábado), Beto con un retardo, Carla sin registros (sin conciliar)
  let f = '2026-11-01';
  for (; f <= '2026-11-30'; f = new Date(Date.parse(f + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)) {
    if (new Date(f + 'T12:00:00Z').getUTCDay() === 0) continue;
    await registrar('5511111111', 'ENTRADA', '07:55', f);
    await registrar('5522222222', 'ENTRADA', f === '2026-11-10' ? '08:20' : '08:05', f);
  }
  aLas('10:00', '2026-12-02');
  let rep = await ok('dir', { accion: 'reporte', desde: '2026-11-01', hasta: '2026-11-30' });
  const p = n => rep.personas.find(x => x.nombre === n);
  assert.equal(p('Ana López').bono, 'cumple');
  assert.equal(p('Ana López').puntualidad, 100);
  assert.equal(p('Beto Ruiz').bono, 'no');
  assert.equal(p('Carla Díaz').bono, 'pendiente');
  assert.equal((await pedir('dir', { accion: 'cerrar_mes', mes: '2026-11' })).c.motivo, 'bono', 'ninguna regla salarial sin aprobación');
  await ok('dir', { accion: 'config_guardar', bono: { diasSueldo: 1, aprobada: true } });
  rep = await ok('dir', { accion: 'reporte', desde: '2026-11-01', hasta: '2026-11-30' });
  assert.equal(p('Ana López').bonoSugerido, 400);
  assert.equal((await pedir('dir', { accion: 'cerrar_mes', mes: '2026-11' })).c.motivo, 'pendientes', 'primero se concilia lo sin registro');
  await ok('dir', { accion: 'incidencia_crear', tipo: 'vacaciones', emp: 'EMP-003', fecha: '2026-11-01', hasta: '2026-11-30', motivo: 'Vacaciones' });
  const c = await ok('dir', { accion: 'cerrar_mes', mes: '2026-11' });
  assert.equal(c.cierre.mes, '2026-11');
  assert.equal((await pedir('dir', { accion: 'cerrar_mes', mes: '2026-11' })).c.motivo, 'cerrado');
  const t = await mc.textoMensual({ uid: 'dir', nombre: 'Omar', rol: 'admin' }, { desde: '2026-11-01', hasta: '2026-11-30' });
  assert.match(t.texto, /Ana López: 100 % puntualidad .* bono: cumple \(\$400\)/);
});

test('Alertas a Dirección: 08:01, 08:16 y 08:41 una sola vez, por horario, y resumen del sábado', async () => {
  await ok('dir', { accion: 'config_guardar', alertas: { a1: true, a16: true, a41: true, semanal: true, faltan: false } }); // la lista de las 8:40 tiene su propia prueba
  await registrar('5511111111', 'ENTRADA', '07:58');
  aLas('08:01');
  let a = await mc.alertas(ahora);
  assert.equal(a.length, 1);
  assert.match(a[0].texto, /Aún sin registro de entrada: Beto Ruiz\./);
  assert.doesNotMatch(a[0].texto, /Carla/, 'Carla entra a las 09:00');
  assert.deepEqual(await mc.alertas(ahora + 5 * 60000), [], 'no se repite');
  await registrar('5522222222', 'ENTRADA', '08:20');
  aLas('08:41');
  a = await mc.alertas(ahora);
  assert.equal(a.length, 1);
  assert.match(a[0].texto, /Llegaron tarde: Beto Ruiz 8:20 am \(retardo\)/);
  aLas('09:01');
  assert.match((await mc.alertas(ahora))[0].texto, /entrada 9:00 am\)\nAún sin registro de entrada: Carla Díaz/);
  assert.deepEqual((await mc.destinatarios()).map(u => u.uid).sort(), ['dir', 'enc']);
  aLas('14:10', '2026-12-19');
  a = await mc.alertas(ahora);
  const sem = a.find(x => x.clave === 'semanal');
  assert.match(sem.texto, /Beto Ruiz: 1\/6 asistencias · 1 retardo\(s\), 20 min/);
});

test('Ubicación: margen por la precisión (máx. 30 m), lectura vieja, señales de ubicación simulada y "Probar desde aquí"', async () => {
  await ok('dir', { accion: 'config_guardar', margenGps: 30 }); // con el margen al máximo; el de por omisión (10 m) se prueba aparte
  const conDist = (m, precision, extra) => Object.assign({ lat: SEDE.lat + m / 111195, lng: SEDE.lng, precision }, extra || {});
  // 70 m con ±25: el círculo toca la geocerca de 50 m → se acepta
  let r = await registrar('5511111111', 'ENTRADA', '07:50', '2026-12-14', conDist(70, 25));
  assert.equal(r.status, 200, JSON.stringify(r.c));
  // 90 m con ±80: el margen se topa en 30 m (90 − 30 = 60 > 50) → no, aunque el círculo sí tocaría
  r = await registrar('5522222222', 'ENTRADA', '07:50', '2026-12-14', conDist(90, 80));
  assert.equal(r.c.motivo, 'fuera');
  // Lectura de hace 2 minutos: se pide una nueva
  r = await registrar('5522222222', 'ENTRADA', '07:51', '2026-12-14', conDist(5, 10, { edad: 120000 }));
  assert.equal(r.c.motivo, 'vieja');
  // Coordenadas idénticas a las de la sede y precisión de ±1 m: entra, pero queda marcado para revisar
  r = await registrar('5522222222', 'ENTRADA', '07:52', '2026-12-14', { lat: SEDE.lat, lng: SEDE.lng, precision: 1 });
  assert.equal(r.status, 200);
  const reg = db.col('mc_registros').get('2026-12-14_EMP-002_entrada');
  assert.equal(reg.senales.length, 2, JSON.stringify(reg.senales));
  assert.equal(reg.estado, 'revision', 'ubicación sospechosa: no cuenta sola, va a revisión');
  assert.equal(r.c.recibo.estado, 'revision');
  assert.ok([...db.col('mc_incidencias').values()].some(i => i.tipo === 'revision' && /Ubicación sospechosa/.test(i.motivo)));
  const t = await ok('dir', { accion: 'tablero' });
  assert.equal(t.filas.find(x => x.nombre === 'Beto Ruiz').entrada.senales.length, 2);
  // Mismo punto exacto que otra persona hoy
  const igual = { lat: reg.lat, lng: reg.lng, precision: 12 };
  await registrar('5533333333', 'ENTRADA', '08:55', '2026-12-14', igual);
  assert.match(db.col('mc_registros').get('2026-12-14_EMP-003_entrada').senales.join(' '), /mismas coordenadas que Beto Ruiz/);
  // Probar desde aquí (no registra nada)
  const antes = db.col('mc_registros').size;
  const p = await ok('enc', { accion: 'probar_ubicacion', ubicacion: conDist(40, 8) });
  assert.deepEqual([p.sedes[0].nombre, p.sedes[0].dist, p.sedes[0].pasa], ['Bodega Centro', 40, true]);
  assert.equal((await ok('enc', { accion: 'probar_ubicacion', ubicacion: conDist(200, 8) })).sedes[0].pasa, false);
  assert.equal(db.col('mc_registros').size, antes);
  assert.equal((await pedir('ven', { accion: 'probar_ubicacion', ubicacion: conDist(5, 5) })).status, 403);
});

// ── App en el teléfono (sin Meta): código de alta, llave del teléfono y reto firmado ──
const nodeCrypto = require('crypto');
function telefonoApp() {
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, firmar: m => nodeCrypto.sign('sha256', Buffer.from(m), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64') };
}
async function checarApp(tel, dev, tipo, ubic, extra) {
  const r = await pedir(null, { accion: 'app_reto', dispositivo: dev });
  if (r.status !== 200) return r;
  const d = Object.assign({ accion: 'app_checar', dispositivo: dev, reto: r.c.reto, tipo, ubicacion: ubic === undefined ? Object.assign(enSede(), { edad: 500 }) : ubic }, extra || {});
  d.firma = tel.firmar(mc.mensajeApp(d));
  if (extra && extra.cambiar) extra.cambiar(d);
  return pedir(null, d, extra && extra.ip);
}

test('App: código de alta de un solo uso, teléfono ligado, registro firmado y sin usuario del gestor', async () => {
  aLas('07:40');
  assert.equal((await pedir('enc', { accion: 'alta_crear', emp: 'EMP-001' })).status, 403, 'solo Dirección genera códigos');
  const alta = await ok('dir', { accion: 'alta_crear', emp: 'EMP-001' });
  assert.match(alta.codigo, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const tel = telefonoApp();
  let r = await pedir(null, { accion: 'app_ligar', codigo: 'ZZZZ-ZZZZ', jwk: tel.jwk });
  assert.equal(r.status, 410);
  r = await pedir(null, { accion: 'app_ligar', codigo: alta.codigo.toLowerCase(), jwk: tel.jwk, equipo: 'iPhone' });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  const dev = r.c.dispositivo;
  assert.equal(r.c.nombre, 'Ana López');
  assert.equal((await pedir(null, { accion: 'app_ligar', codigo: alta.codigo, jwk: telefonoApp().jwk })).status, 410, 'el código sirve una sola vez');
  const emps = await ok('dir', { accion: 'empleados' });
  assert.deepEqual(emps.empleados.find(e => e.id === 'EMP-001').dispositivo.equipo, 'iPhone');
  assert.equal(JSON.stringify(emps).includes(tel.jwk.x), false, 'la llave no sale en la lista');
  // Estado y registro firmado (hora del servidor)
  let est = await ok(null, { accion: 'app_estado', dispositivo: dev });
  assert.deepEqual([est.nombre, est.hoyEntrada, est.laborable], ['Ana López', null, true]);
  r = await checarApp(tel, dev, 'entrada');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(r.c.recibo.resultado, 'puntual');
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-001_entrada').origen, 'app');
  est = await ok(null, { accion: 'app_estado', dispositivo: dev });
  assert.equal(est.hoyEntrada.hora, '07:40');
  // Otro teléfono (otra llave) no puede firmar por ella; un reto no se reutiliza; una ubicación cambiada invalida la firma
  aLas('18:00');
  r = await checarApp(telefonoApp(), dev, 'salida');
  assert.equal(r.c.motivo, 'firma');
  r = await checarApp(tel, dev, 'salida', undefined, { cambiar: d => { d.ubicacion = Object.assign({}, d.ubicacion, { lat: d.ubicacion.lat + 0.001 }); } });
  assert.equal(r.c.motivo, 'firma');
  const reto = (await ok(null, { accion: 'app_reto', dispositivo: dev })).reto;
  const d = { accion: 'app_checar', dispositivo: dev, reto, tipo: 'salida', ubicacion: Object.assign(enSede(), { edad: 300 }) };
  d.firma = tel.firmar(mc.mensajeApp(d));
  assert.equal((await pedir(null, d)).status, 200);
  assert.equal((await pedir(null, d)).c.motivo, 'reto', 'el reto sirve una vez');
  // Fuera de la sede: error con causa y revisión (queda pendiente para Dirección)
  aLas('08:10', '2026-12-15');
  r = await checarApp(tel, dev, 'entrada', Object.assign(lejos(), { edad: 400 }));
  assert.deepEqual([r.status, r.c.motivo, r.c.puedeRevision], [422, 'fuera', true]);
  r = await checarApp(tel, dev, 'entrada', Object.assign(lejos(), { edad: 400 }), { revision: true, motivo: 'Fui a recoger una pieza al proveedor' });
  assert.equal(r.c.recibo.estado, 'revision');
  // Cambiar o quitar el teléfono deja sin servir al anterior
  await ok('dir', { accion: 'quitar_telefono', emp: 'EMP-001' });
  assert.equal((await pedir(null, { accion: 'app_estado', dispositivo: dev })).c.motivo, 'sin_ligar');
  // Editar los datos del colaborador no le quita el teléfono
  const a2 = await ok('dir', { accion: 'alta_crear', emp: 'EMP-002' });
  const t2 = telefonoApp();
  const dev2 = (await ok(null, { accion: 'app_ligar', codigo: a2.codigo, jwk: t2.jwk })).dispositivo;
  await ok('dir', { accion: 'empleado_guardar', id: 'EMP-002', nombre: 'Beto Ruiz Pérez', telefono: '5522222222', dias: [1, 2, 3, 4, 5, 6] });
  assert.equal((await ok(null, { accion: 'app_estado', dispositivo: dev2 })).nombre, 'Beto Ruiz Pérez');
});

test('Anular un registro de prueba desde el tablero (por id) o escribiendo su folio; deja de contar sin borrarse', async () => {
  const r = await registrar('5511111111', 'ENTRADA', '16:36');
  const folio = r.c.recibo.folio;
  aLas('16:40');
  let t = await ok('dir', { accion: 'tablero' });
  const fila = t.filas.find(x => x.nombre === 'Ana López');
  assert.equal(fila.entrada.id, '2026-12-14_EMP-001_entrada');
  await ok('dir', { accion: 'incidencia_crear', tipo: 'anular', emp: 'EMP-001', fecha: '2026-12-14', registro: fila.entrada.id, motivo: 'Registro de prueba' });
  t = await ok('dir', { accion: 'tablero' });
  assert.equal(t.filas.find(x => x.nombre === 'Ana López').entrada, null, 'ya no cuenta');
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-001_entrada').estado, 'anulado', 'no se borra');
  assert.equal((await pedir('dir', { accion: 'incidencia_crear', tipo: 'anular', emp: 'EMP-001', fecha: '2026-12-14', registro: fila.entrada.id, motivo: 'otra vez' })).status, 409);
  // Por folio escrito a mano
  const r2 = await registrar('5522222222', 'ENTRADA', '16:50');
  await ok('dir', { accion: 'incidencia_crear', tipo: 'anular', emp: 'EMP-002', fecha: '2026-12-14', registro: r2.c.recibo.folio.toLowerCase(), motivo: 'Prueba' });
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-002_entrada').estado, 'anulado');
  assert.equal((await pedir('dir', { accion: 'incidencia_crear', tipo: 'anular', emp: 'EMP-002', fecha: '2026-12-14', registro: 'MC-NOEXISTE', motivo: 'x y z' })).status, 400);
  assert.ok(folio);
  // Tras anular, puede volver a registrar ese día
  const r3 = await registrar('5511111111', 'ENTRADA', '17:00');
  assert.equal(r3.status, 200, JSON.stringify(r3.c));
});

test('Cada registro nuevo también les llega a todos los de Dirección (no a encargados, sin repetirlo)', async () => {
  db.col('usuarios').set('u5', { uid: 'dir2', nombre: 'Laura Dirección', rol: 'admin', whatsapp10: '5500000005' });
  enviados.length = 0;
  await registrar('5511111111', 'ENTRADA', '07:55');
  const aDir = enviados.filter(x => x.tel === '5500000000' || x.tel === '5500000005');
  assert.equal(aDir.length, 2, JSON.stringify(enviados));
  assert.ok(aDir.every(x => /^✅ \*Ana López\*\nEntrada registrada 7:55 am \| Puntual/.test(x.t)));
  assert.ok(!enviados.some(x => x.tel === '5500000001'), 'la encargada no lo recibe');
  assert.equal(enviados.filter(x => x.tel === '5511111111').length, 1, 'al colaborador, una vez');
  // Un registro repetido no vuelve a avisar
  enviados.length = 0;
  aLas('08:10');
  await mc.atenderWhatsApp('5215511111111', 'ENTRADA', ahora, 'https://gestor');
  assert.equal(enviados.length, 0);
});

test('Empezar de cero: Dirección borra registros e incidencias de prueba sin tocar empleados, teléfonos ni ajustes', async () => {
  await registrar('5511111111', 'ENTRADA', '07:55');
  await registrar('5522222222', 'ENTRADA', '07:56', undefined, lejos());
  assert.ok(db.col('mc_registros').size >= 1);
  assert.equal((await pedir('enc', { accion: 'borrar_registros', confirmar: 'BORRAR' })).status, 403);
  assert.equal((await pedir('dir', { accion: 'borrar_registros', confirmar: 'borrar' })).status, 400);
  const r = await ok('dir', { accion: 'borrar_registros', confirmar: 'BORRAR' });
  assert.ok(r.total >= 1);
  assert.equal(db.col('mc_registros').size, 0);
  assert.equal(db.col('mc_incidencias').size, 0);
  assert.equal(db.col('mc_empleados').size, 3, 'los colaboradores se quedan');
  assert.equal((await ok('dir', { accion: 'config' })).config.sedes.length, 1, 'los ajustes se quedan');
  assert.ok([...db.col('mc_bitacora').values()].some(b => /Empezó de cero/.test(b.que)));
  // Se puede volver a registrar normal
  assert.equal((await registrar('5511111111', 'ENTRADA', '07:58')).status, 200);
});

test('Botones Borrar: registro suelto, incidencia (deshace lo aprobado) y colaborador, solo Dirección y con bitácora', async () => {
  // Registro
  await registrar('5511111111', 'ENTRADA', '07:55');
  const rid = '2026-12-14_EMP-001_entrada';
  assert.equal((await pedir('enc', { accion: 'borrar_registro', id: rid })).status, 403);
  await ok('dir', { accion: 'borrar_registro', id: rid });
  assert.equal(db.col('mc_registros').has(rid), false);
  assert.equal((await pedir('dir', { accion: 'borrar_registro', id: rid })).status, 404);
  // Revisión pendiente: al borrar el registro se va su incidencia
  await registrar('5522222222', 'ENTRADA', '07:56', undefined, lejos()).then(r => pedir(null, { accion: 'validar', token: r.token, revision: true, motivo: 'El GPS falla' }));
  assert.equal([...db.col('mc_incidencias').values()].filter(i => i.tipo === 'revision').length, 1);
  await ok('dir', { accion: 'borrar_registro', id: '2026-12-14_EMP-002_entrada' });
  assert.equal([...db.col('mc_incidencias').values()].filter(i => i.tipo === 'revision').length, 0);
  // Incidencia de anulación aprobada: al borrarla, el registro vuelve a contar
  await registrar('5533333333', 'ENTRADA', '08:55');
  const anul = await ok('dir', { accion: 'incidencia_crear', tipo: 'anular', emp: 'EMP-003', fecha: '2026-12-14', registro: '2026-12-14_EMP-003_entrada', motivo: 'Prueba' });
  const incId = [...db.col('mc_incidencias')].find(([, i]) => i.tipo === 'anular')[0];
  assert.ok(anul.ok);
  await ok('dir', { accion: 'borrar_incidencia', id: incId });
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-003_entrada').estado, 'valido');
  // Registro manual aprobado: al borrar la incidencia se quita el registro manual
  await ok('dir', { accion: 'incidencia_crear', tipo: 'registro_manual', emp: 'EMP-001', fecha: '2026-12-14', tipoRegistro: 'entrada', hora: '08:00', motivo: 'Sin internet' });
  const manual = [...db.col('mc_incidencias')].find(([, i]) => i.tipo === 'registro_manual')[0];
  assert.equal(db.col('mc_registros').get(rid).metodo, 'manual');
  await ok('dir', { accion: 'borrar_incidencia', id: manual });
  assert.equal(db.col('mc_registros').has(rid), false);
  // Colaborador
  await ok('dir', { accion: 'alta_crear', emp: 'EMP-002' });
  assert.equal((await pedir('enc', { accion: 'borrar_empleado', id: 'EMP-002' })).status, 403);
  await ok('dir', { accion: 'borrar_empleado', id: 'EMP-002' });
  assert.equal(db.col('mc_empleados').has('EMP-002'), false);
  assert.equal(db.col('mc_altas').size, 0, 'su código pendiente también se va');
  assert.match((await mc.atenderWhatsApp('5215522222222', 'ENTRADA', ahora, 'https://gestor')).texto, /no está registrado/);
  const bit = [...db.col('mc_bitacora').values()].map(b => b.que).join(' | ');
  assert.match(bit, /Borró la entrada de Ana López/);
  assert.match(bit, /Borró la incidencia Anular registro de Carla Díaz/);
  assert.match(bit, /Borró del catálogo a Beto Ruiz/);
});

test('A las 8:40 am llega a Dirección la lista de quién falta de checar (una vez; sin los que entran más tarde ni los de permiso)', async () => {
  await registrar('5511111111', 'ENTRADA', '07:58');
  aLas('08:39');
  assert.equal((await mc.alertas(ahora)).filter(x => x.clave === 'faltan').length, 0, 'antes de la hora no');
  aLas('08:42');
  let a = (await mc.alertas(ahora)).find(x => x.clave === 'faltan');
  assert.ok(a, 'a las 8:40 (con el tick de cada 5 min) sí');
  assert.equal(a.soloDireccion, true);
  assert.match(a.texto, /^\*Maya Check · 8:40 am\*\nFaltan de checar entrada \(1 de 2\):\n• Beto Ruiz \(entra 8:00 am\)/);
  assert.doesNotMatch(a.texto, /Ana López|Carla/, 'Ana ya checó; Carla entra a las 9:00');
  aLas('08:47');
  assert.equal((await mc.alertas(ahora)).filter(x => x.clave === 'faltan').length, 0, 'no se repite');
  // Otro día: con permiso aprobado no cuenta, y si todos checaron lo dice
  aLas('07:30', '2026-12-15');
  await ok('dir', { accion: 'incidencia_crear', tipo: 'permiso', emp: 'EMP-002', fecha: '2026-12-15', motivo: 'Cita médica' });
  await registrar('5511111111', 'ENTRADA', '07:59', '2026-12-15');
  aLas('08:40', '2026-12-15');
  a = (await mc.alertas(ahora)).find(x => x.clave === 'faltan');
  assert.match(a.texto, /✅ Ya checaron todos \(2\)\.\nCon permiso o vacaciones: Beto Ruiz\./);
  // La hora y el aviso se cambian en Ajustes
  await ok('dir', { accion: 'config_guardar', horaFaltan: '09:15', alertas: { a1: true, a16: true, a41: true, semanal: true, faltan: false } });
  assert.equal((await ok('dir', { accion: 'config' })).config.horaFaltan, '09:15');
});

test('WiFi de la oficina: sin ubicación entra por el WiFi (IPv4 exacta o IPv6 de la misma red); con ubicación entra aunque no esté en el WiFi', async () => {
  const sede = (await ok('dir', { accion: 'config' })).config.sedes[0];
  await ok('dir', { accion: 'config_guardar', sedes: [Object.assign({}, sede, { ip: '200.10.10.10, 2806:2f0:9c41:7a10:1111:2222:3333:4444' })] });
  assert.ok(mc.mismaRed({ ip: '2806:2f0:9c41:7a10:1111:2222:3333:4444' }, '2806:2f0:9c41:7a10:aaaa::1'), 'otro teléfono en la misma red IPv6');
  assert.ok(!mc.mismaRed({ ip: '2806:2f0:9c41:7a10::1' }, '2806:2f0:9c41:7b10::1'), 'otra red IPv6');
  assert.ok(!mc.mismaRed({ ip: '' }, '200.10.10.10'), 'sin IP guardada no hay WiFi');
  // Sin ubicación, en el WiFi (IPv6 de otro teléfono de la oficina)
  let r = await registrar('5511111111', 'ENTRADA', '07:55', undefined, null, '2806:2f0:9c41:7a10:9999:8888:7777:6666');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-001_entrada').metodo, 'wifi');
  // Con datos (otra IP) pero la ubicación sí coincide
  r = await registrar('5522222222', 'ENTRADA', '07:56', undefined, undefined, '187.20.30.40');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-002_entrada').metodo, 'gps');
  // Ni ubicación ni WiFi: no entra
  r = await registrar('5533333333', 'ENTRADA', '08:55', undefined, null, '187.20.30.40');
  assert.equal(r.c.motivo, 'sin_ubicacion');
});


test('Distinguir lugares muy cercanos: margen del GPS en Ajustes (por omisión 10 m, 0 = solo el radio) y modo estricto ubicación Y WiFi', async () => {
  const conDist = (m, precision) => ({ lat: SEDE.lat + m / 111195, lng: SEDE.lng, precision, edad: 100 });
  const sede = (await ok('dir', { accion: 'config' })).config.sedes[0];
  // Radio 15 m: a 22 m con ±12 entra con el margen de 10 m, pero no con margen 0
  await ok('dir', { accion: 'config_guardar', sedes: [Object.assign({}, sede, { radio: 15, ip: '' })] });
  let p = await ok('dir', { accion: 'probar_ubicacion', ubicacion: conDist(22, 12) });
  assert.deepEqual([p.sedes[0].margen, p.sedes[0].pasa], [10, true]);
  await ok('dir', { accion: 'config_guardar', margenGps: 0 });
  p = await ok('dir', { accion: 'probar_ubicacion', ubicacion: conDist(22, 12) });
  assert.deepEqual([p.sedes[0].margen, p.sedes[0].pasa], [0, false]);
  assert.equal((await pedir('dir', { accion: 'config_guardar', margenGps: 31 })).status, 400);
  // Estricto sin WiFi registrado: no se puede guardar
  assert.equal((await pedir('dir', { accion: 'config_guardar', sedes: [Object.assign({}, sede, { radio: 15, ip: '', modo: 'ambos' })] })).status, 400);
  await ok('dir', { accion: 'config_guardar', sedes: [Object.assign({}, sede, { radio: 15, ip: '200.10.10.10', modo: 'ambos' })] });
  // En la tienda de al lado (ubicación dentro, pero con datos u otro WiFi): no entra
  let r = await registrar('5511111111', 'ENTRADA', '07:55', undefined, conDist(5, 8), '187.1.1.1');
  assert.equal(r.c.motivo, 'red');
  // En el WiFi de la bodega pero sin ubicación: tampoco
  r = await registrar('5522222222', 'ENTRADA', '07:56', undefined, null, '200.10.10.10');
  assert.equal(r.c.motivo, 'sin_ubicacion');
  // Ubicación y WiFi: entra
  r = await registrar('5533333333', 'ENTRADA', '08:55', undefined, conDist(4, 8), '200.10.10.10');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-003_entrada').metodo, 'gps+wifi');
});

test('Modo "Solo su WiFi": entra solo conectado al WiFi de la sede, sin importar el GPS', async () => {
  const sede = (await ok('dir', { accion: 'config' })).config.sedes[0];
  assert.equal((await pedir('dir', { accion: 'config_guardar', sedes: [Object.assign({}, sede, { ip: '', modo: 'wifi' })] })).status, 400, 'sin IP registrada no se puede');
  await ok('dir', { accion: 'config_guardar', sedes: [Object.assign({}, sede, { ip: '200.10.10.10', modo: 'wifi' })] });
  // Dentro del radio pero con datos: no entra
  let r = await registrar('5511111111', 'ENTRADA', '07:55', undefined, undefined, '187.1.1.1');
  assert.equal(r.c.motivo, 'red');
  assert.match(r.c.error, /tienes que estar conectado a su WiFi/);
  // En el WiFi aunque el GPS no ayude: entra
  r = await registrar('5522222222', 'ENTRADA', '07:56', undefined, null, '200.10.10.10');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-002_entrada').metodo, 'wifi');
  const p = await ok('dir', { accion: 'probar_ubicacion', ubicacion: { lat: SEDE.lat, lng: SEDE.lng + 0.001, precision: 10 } });
  assert.equal(p.sedes[0].pasa, false, 'Probar desde aquí sin estar en su WiFi');
});

test('Ubicación apagada (por omisión): solo cuenta el WiFi registrado y la app no la pide', async () => {
  await ok('dir', { accion: 'config_guardar', usarUbicacion: false });
  // Dentro de la sede por GPS pero con datos: no entra (el GPS ya no cuenta)
  let r = await registrar('5511111111', 'ENTRADA', '07:55', undefined, enSede(), '187.1.1.1');
  assert.equal(r.c.motivo, 'red');
  assert.equal(r.info.pideUbicacion, false, 'la página no pide la ubicación');
  // En el WiFi, sin mandar ubicación: entra
  r = await registrar('5522222222', 'ENTRADA', '07:56', undefined, null, '200.10.10.10');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(db.col('mc_registros').get('2026-12-14_EMP-002_entrada').metodo, 'wifi');
  // La app también lo sabe, y Probar desde aquí funciona sin GPS
  const p = await ok('dir', { accion: 'probar_ubicacion' });
  assert.equal(p.usarUbicacion, false);
  assert.equal(p.sedes[0].modo, 'wifi');
  // Se vuelve a prender en Ajustes
  await ok('dir', { accion: 'config_guardar', usarUbicacion: true });
  r = await registrar('5533333333', 'ENTRADA', '08:55', undefined, enSede(), '187.1.1.1');
  assert.equal(r.status, 200, JSON.stringify(r.c));
});

test('Intentos rechazados por WiFi: Dirección ve la red (IPv6 de otro teléfono) y la agrega a la sede con un botón', async () => {
  await ok('dir', { accion: 'config_guardar', usarUbicacion: false });
  // Un teléfono en el mismo WiFi pero que sale por IPv6: lo rechaza y queda anotado
  let r = await registrar('5511111111', 'ENTRADA', '07:55', undefined, null, '2806:2f0:9c41:7a10:1234:5678:9abc:def0');
  assert.equal(r.c.motivo, 'red');
  let cfg = await ok('dir', { accion: 'config' });
  assert.equal(cfg.redesVistas.length, 1);
  assert.deepEqual([cfg.redesVistas[0].nombre, cfg.redesVistas[0].tipo, cfg.redesVistas[0].red], ['Ana López', 'IPv6', '2806:2f0:9c41:7a10::/64']);
  assert.equal((await ok('enc', { accion: 'config' })).redesVistas.length, 0, 'solo Dirección la ve');
  assert.equal((await pedir('enc', { accion: 'agregar_red', sede: cfg.config.sedes[0].id, ip: cfg.redesVistas[0].ip })).status, 403);
  await ok('dir', { accion: 'agregar_red', sede: cfg.config.sedes[0].id, ip: cfg.redesVistas[0].ip });
  cfg = await ok('dir', { accion: 'config' });
  assert.equal(cfg.redesVistas.length, 0, 'ya agregada, ya no sale');
  // Ahora otro teléfono de la misma red IPv6 entra
  r = await registrar('5522222222', 'ENTRADA', '07:56', undefined, null, '2806:2f0:9c41:7a10:aaaa::7');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.match(cfg.config.sedes[0].ip, /200\.10\.10\.10, 2806:2f0:9c41:7a10:1234/);
});
