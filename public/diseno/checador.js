// Maya Check en el gestor. Aquí no se decide nada: todo lo calcula /api/checador (mcp/checador.js).
//   Colaborador:        "Mi asistencia" (sus registros) y cómo registrar por WhatsApp
//   Encargado:          Hoy (tablero), Reportes e Incidencias (las crea; Dirección autoriza)
//   Dirección (admin):  además aprueba incidencias, Empleados (catálogo), Ajustes (sedes, reglas, bono, alertas) y cierre mensual
import { icono } from './iconos.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const aviso = (m, t) => window.toast && window.toast(String(m).replace(/</g, '‹').replace(/>/g, '›'), t);
const ZONA = 'America/Mexico_City';
const hoyMx = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const masDias = (f, n) => new Date(Date.parse(f + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const fechaLarga = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-MX', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fechaCorta = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-MX', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
// Las horas se enseñan en 12 horas ("4:36 pm"; con segundos si los trae: "4:36:12 pm")
const h12 = h => { const m = /^(\d{1,2}):(\d{2})(:\d{2})?/.exec(String(h || '')); if (!m) return String(h || ''); const H = Number(m[1]); return (H % 12 || 12) + ':' + m[2] + (m[3] || '') + (H < 12 ? ' am' : ' pm'); };
const pesos = n => '$' + (Number(n) || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DIAS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [0, 'Dom']];
const SITUACION = {
  puntual: ['Puntual', 'bien'], tolerancia: ['Tolerancia', 'bien'], retardo: ['Retardo', 'ojo'], grave: ['Retardo grave', 'mal'], no_laboral: ['Día no laboral', ''],
  revision: ['En revisión', 'ojo'], justificado: ['Justificado', ''], falta: ['Falta confirmada', 'mal'], por_llegar: ['Por llegar', ''], sin_registro: ['Sin registro', 'mal'], descanso: ['Descanso', ''], salida: ['Salida', 'bien']
};
const METODO = { gps: 'GPS', wifi: 'WiFi de oficina', 'gps+wifi': 'GPS + WiFi', manual: 'Manual autorizado', revision: 'Revisión' };
const etq = (k, extra) => { const [t, c] = SITUACION[k] || [k, '']; return `<em class="mc-etq ${c}">${esc(t)}${extra ? ' ' + esc(extra) : ''}</em>`; };

let mod = $('#mod-checador');
if (!mod) { mod = document.createElement('div'); mod.className = 'module-view'; mod.id = 'mod-checador'; ($('.content') || document.body).appendChild(mod); }
const activo = () => mod.classList.contains('active');

let yo = null, pestana = 'hoy', datos = {}, cargando = false, error = '';
const filtros = { fecha: '', area: '', persona: '', repTipo: 'semanal', repFecha: '', repMes: '' };

async function api(d) {
  const u = window.auth && window.auth.currentUser;
  if (!u) throw new Error('Inicia sesión de nuevo');
  const r = await fetch('/api/checador', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await u.getIdToken() }, body: JSON.stringify(d), cache: 'no-store' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Maya Check no respondió'), { status: r.status, motivo: j.motivo });
  return j;
}
async function pedir(clave, d) {
  cargando = true; error = ''; pintar();
  try { datos[clave] = await api(d); } catch (e) { error = e.message; }
  cargando = false; pintar();
  return datos[clave];
}

// ── Arranque ──
async function alAbrir() {
  if (!window.auth || !window.auth.currentUser) return;
  try { yo = await api({ accion: 'mio' }); } catch (e) { error = e.message; pintar(); return; }
  if (yo.encargado || yo.direccion) irA(pestana); else pintar();
}
function irA(p) {
  pestana = p;
  if (p === 'hoy') pedir('hoy', { accion: 'tablero', fecha: filtros.fecha || undefined });
  else if (p === 'reportes') { pintar(); }
  else if (p === 'incidencias') Promise.all([pedir('inc', { accion: 'incidencias' }), datos.emps ? null : api({ accion: 'empleados' }).then(r => { datos.emps = r; pintar(); }).catch(() => {})]);
  else if (p === 'empleados') Promise.all([pedir('emps', { accion: 'empleados' }), api({ accion: 'config' }).then(r => { datos.cfg = r; pintar(); }).catch(() => {})]);
  else if (p === 'ajustes') pedir('cfg', { accion: 'config' });
  else pintar();
}

// ── Pintar ──
function pintar() {
  if (!yo) { mod.innerHTML = `<section class="table-card mc-caja">${error ? `<p class="mc-alerta">${esc(error)}</p><button class="btn btn-secondary" data-mc="reabrir">Reintentar</button>` : (window.mayaCarga ? window.mayaCarga.html('checador') : '<p>Cargando…</p>')}</section>`; return; }
  if (!yo.encargado && !yo.direccion) { mod.innerHTML = htmlMio(); return; }
  const tabs = [['hoy', 'Hoy', 'clock'], ['reportes', 'Reportes', 'chart-column'], ['incidencias', 'Incidencias', 'clipboard-list']]
    .concat(yo.direccion ? [['empleados', 'Empleados', 'users'], ['ajustes', 'Ajustes', 'settings']] : []);
  const cuerpo = { hoy: htmlHoy, reportes: htmlReportes, incidencias: htmlIncidencias, empleados: htmlEmpleados, ajustes: htmlAjustes }[pestana] || htmlHoy;
  const abiertos = new Set($$('details[open][data-clave]', mod).map(d => d.dataset.clave));
  mod.innerHTML = `<div class="mc">
    <header class="mc-cab"><div><h2>Maya Check</h2><p>Asistencia desde WhatsApp: el colaborador escribe <b>ENTRADA</b> o <b>SALIDA</b> al número de Pepito.</p></div></header>
    <nav class="mc-tabs" role="tablist">${tabs.map(([k, t, i]) => `<button type="button" role="tab" aria-selected="${pestana === k}" class="${pestana === k ? 'activa' : ''}" data-tab="${k}">${icono(i, 16)} ${t}${k === 'incidencias' && datos.hoy && datos.hoy.pendientes ? ` <span class="mc-num">${datos.hoy.pendientes}</span>` : ''}</button>`).join('')}</nav>
    ${error ? `<p class="mc-alerta" role="alert">${esc(error)}</p>` : ''}
    ${cuerpo()}
  </div>`;
  $$('details[data-clave]', mod).forEach(d => { if (abiertos.has(d.dataset.clave)) d.open = true; });
}

function htmlMio() {
  const e = yo.empleado;
  if (!e) return `<section class="table-card mc-caja"><h3>Maya Check</h3><p>Tu asistencia se registra por WhatsApp: escribe <b>ENTRADA</b> o <b>SALIDA</b> al número de Pepito y abre el enlace que te llega.</p><p class="mc-suave">Todavía no estás en el catálogo de Maya Check con tu teléfono. Pide a Dirección que te dé de alta.</p></section>`;
  return `<section class="table-card mc-caja"><h3>Mi asistencia</h3>
    <p>${esc(e.nombre)} · entrada ${esc(h12(e.entrada))}${e.sede ? ' · ' + esc(e.sede) : ''}</p>
    <p class="mc-suave">Para registrar escribe <b>ENTRADA</b> o <b>SALIDA</b> por WhatsApp. <b>MI ASISTENCIA</b> te manda este resumen.</p>
    <ul class="mc-lista">${(yo.registros || []).map(r => `<li><span><b>${esc(fechaCorta(r.fecha))}</b> · ${r.tipo === 'entrada' ? 'Entrada' : 'Salida'} ${esc(h12(r.hora))}</span><span>${r.estado === 'revision' ? etq('revision') : r.estado === 'anulado' ? '<em class="mc-etq">anulado</em>' : r.tipo === 'entrada' ? etq(r.resultado) : ''} <small>${esc(r.folio)}</small></span></li>`).join('') || '<li class="mc-suave">Sin registros en las últimas 2 semanas.</li>'}</ul></section>`;
}

// Hoy: tablero en tiempo real (se actualiza cada minuto mientras está a la vista)
function htmlHoy() {
  const t = datos.hoy;
  const f = filtros.fecha || (t && t.fecha) || hoyMx();
  const barra = `<div class="mc-filtros"><label>Fecha<input type="date" data-filtro="fecha" value="${esc(f)}" max="${esc(hoyMx())}"></label>
    <label>Área<select data-filtro="area"><option value="">Todas</option>${((t && t.areas) || []).map(a => `<option${filtros.area === a ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
    <label>Persona<input type="search" data-filtro="persona" value="${esc(filtros.persona)}" placeholder="Nombre"></label>
    <button class="btn btn-secondary" data-mc="actualizar"${cargando ? ' disabled' : ''}>${icono('refresh-cw', 15)} Actualizar</button></div>`;
  if (!t) return `<section class="table-card mc-caja">${barra}<p class="mc-suave">${cargando ? 'Cargando…' : ''}</p></section>`;
  const n = t.conteo;
  const filas = t.filas.filter(x => (!filtros.area || x.area === filtros.area) && (!filtros.persona || x.nombre.toLowerCase().includes(filtros.persona.toLowerCase())));
  const orden = { sin_registro: 0, grave: 1, retardo: 2, revision: 3, falta: 4, por_llegar: 5, tolerancia: 6, puntual: 7, justificado: 8, no_laboral: 9, descanso: 10 };
  return `<section class="table-card mc-caja">${barra}
    <h3>${esc(fechaLarga(t.fecha))}</h3>
    <div class="mc-cuentas">
      <span><b>${n.programados}</b>programados</span><span class="bien"><b>${n.puntual}</b>puntuales</span><span class="bien"><b>${n.tolerancia}</b>tolerancias</span>
      <span class="ojo"><b>${n.retardo}</b>retardos</span><span class="mal"><b>${n.grave}</b>graves</span><span class="mal"><b>${n.sin_registro}</b>sin registro</span>
      ${n.revision ? `<span class="ojo"><b>${n.revision}</b>en revisión</span>` : ''}${n.por_llegar ? `<span><b>${n.por_llegar}</b>por llegar</span>` : ''}${n.justificado ? `<span><b>${n.justificado}</b>justificados</span>` : ''}</div>
    <p class="mc-suave">Sin registro no es falta: concíliala con permisos, comisiones, vacaciones o fallas antes de confirmar (Incidencias).</p>
    <div class="mc-tabla"><table><thead><tr><th>Colaborador</th><th>Área</th><th>Horario</th><th>Entrada</th><th>Situación</th><th>Salida</th><th>Validación</th><th>Folio</th></tr></thead><tbody>
    ${filas.sort((a, b) => orden[a.situacion] - orden[b.situacion] || a.nombre.localeCompare(b.nombre)).map(x => `<tr>
      <td><b>${esc(x.nombre)}</b>${x.incidencias.length ? `<br><small>${x.incidencias.map(i => esc((datos.tipos || {})[i.tipo] || i.tipo) + ' (' + esc(i.estado) + ')').join(', ')}</small>` : ''}</td>
      <td>${esc(x.area)}</td><td>${esc(h12(x.horario))}</td><td>${x.entrada ? esc(h12(x.entrada.hora)) : '—'}</td>
      <td>${etq(x.situacion, x.entrada && x.entrada.tarde && ['retardo', 'grave', 'tolerancia'].includes(x.situacion) ? '+' + x.entrada.tarde + ' min' : '')}${x.entrada && x.entrada.motivoRevision ? `<br><small>${esc(x.entrada.motivoRevision)}</small>` : ''}${x.entrada && (x.entrada.senales || []).length ? `<br><em class="mc-etq ojo">revisar</em>${x.entrada.senales.map(t => `<br><small>${esc(t)}</small>`).join('')}` : ''}</td>
      <td>${x.salida ? esc(h12(x.salida.hora)) : x.sinSalida ? '<em class="mc-etq ojo">sin salida</em>' : '—'}</td>
      <td>${x.entrada ? esc(METODO[x.entrada.metodo] || x.entrada.metodo) + (x.entrada.dist != null ? ' · ' + x.entrada.dist + ' m' : '') + (x.entrada.precision != null ? ' ±' + x.entrada.precision : '') : ''}</td>
      <td><small>${x.entrada ? esc(x.entrada.folio) : ''}</small>${yo.direccion ? [x.entrada, x.salida].filter(Boolean).map((g, k) => `<br><button type="button" class="btn btn-sm btn-secondary" data-anular="${esc(g.id)}" data-emp="${esc(x.emp)}" data-fecha="${esc(x.fecha)}" data-que="${k === 0 && x.entrada ? 'entrada' : 'salida'} ${esc(h12(g.hora))} de ${esc(x.nombre)}">Anular ${k === 0 && x.entrada ? 'entrada' : 'salida'}</button> <button type="button" class="btn btn-sm btn-danger" data-borrar-reg="${esc(g.id)}" data-que="${k === 0 && x.entrada ? 'entrada' : 'salida'} ${esc(h12(g.hora))} de ${esc(x.nombre)}">${icono('trash-2', 13)} Borrar</button>`).join('') : ''}</td></tr>`).join('') || '<tr><td colspan="8">Nadie programado.</td></tr>'}
    </tbody></table></div></section>`;
}

// Reportes: semanal (cada sábado) y mensual (cierre autorizado), con CSV
function rangoReporte() {
  const hoy = hoyMx();
  if (filtros.repTipo === 'mensual') {
    const mes = filtros.repMes || hoy.slice(0, 7);
    const desde = mes + '-01', fin = masDias(masDias(desde, 32).slice(0, 8) + '01', -1);
    return { desde, hasta: fin > hoy ? hoy : fin, mes };
  }
  const f = filtros.repFecha || hoy, dia = new Date(f + 'T12:00:00Z').getUTCDay();
  const lunes = masDias(f, -((dia + 6) % 7)), sabado = masDias(lunes, 5);
  return { desde: lunes, hasta: sabado > hoy ? hoy : sabado };
}
function htmlReportes() {
  const r = datos.rep, q = rangoReporte();
  const mensual = filtros.repTipo === 'mensual';
  const barra = `<div class="mc-filtros"><label>Tipo<select data-filtro="repTipo"><option value="semanal"${!mensual ? ' selected' : ''}>Semanal (lunes a sábado)</option><option value="mensual"${mensual ? ' selected' : ''}>Mensual</option></select></label>
    ${mensual ? `<label>Mes<input type="month" data-filtro="repMes" value="${esc(q.mes)}" max="${esc(hoyMx().slice(0, 7))}"></label>` : `<label>Semana del día<input type="date" data-filtro="repFecha" value="${esc(filtros.repFecha || hoyMx())}" max="${esc(hoyMx())}"></label>`}
    <button class="btn btn-primary" data-mc="reporte"${cargando ? ' disabled' : ''}>Ver</button>
    ${r ? `<button class="btn btn-secondary" data-mc="csv">${icono('download', 15)} CSV</button>` : ''}
    ${r && mensual && yo.direccion ? `<button class="btn btn-secondary" data-mc="resumen">${icono('send', 15)} Enviar resumen a Dirección</button><button class="btn btn-secondary" data-mc="cerrar">${icono('lock', 15)} Cerrar mes</button>` : ''}</div>`;
  if (!r) return `<section class="table-card mc-caja">${barra}<p class="mc-suave">${cargando ? 'Cargando…' : 'Elige el periodo y toca Ver.'}</p></section>`;
  const d = r.direccion;
  const cab = mensual
    ? ['Colaborador', 'Días elegibles', 'Asistencias', '% puntualidad', 'Retardos', 'Graves', 'Faltas conf.', 'Sin registro', 'Incidencias'].concat(d ? ['Salario diario', 'Bono sugerido'] : [])
    : ['Colaborador', 'Días programados', 'Asistencias', 'Retardos', 'Graves', 'Min. de retraso', 'Permisos', 'Faltas conf.', 'Sin registro', 'Sin salida'];
  const fila = p => mensual
    ? [esc(p.nombre), p.elegibles, p.asistencias, p.puntualidad == null ? '—' : p.puntualidad + ' %', p.retardo, p.grave, p.faltas, p.sinRegistro + (p.revision ? ' (+' + p.revision + ' rev.)' : ''), p.incidencias]
      .concat(d ? [pesos(p.sueldoDiario), !r.bono.aprobada ? '<small>regla sin aprobar</small>' : p.bono === 'cumple' ? '<em class="mc-etq bien">' + pesos(p.bonoSugerido) + '</em>' : p.bono === 'pendiente' ? '<em class="mc-etq ojo">pendiente de conciliar</em>' : '<em class="mc-etq">no cumple</em>'] : [])
    : [esc(p.nombre) + (p.acumula ? ' <em class="mc-etq ojo">acumula retardos</em>' : ''), p.programados, p.asistencias, p.retardo, p.grave, p.minutosRetraso, p.justificados, p.faltas, p.sinRegistro + (p.revision ? ' (+' + p.revision + ' rev.)' : ''), p.sinSalida];
  return `<section class="table-card mc-caja">${barra}
    <h3>${mensual ? 'Mensual' : 'Semanal'} · ${esc(fechaCorta(r.desde))} al ${esc(fechaCorta(r.hasta))}</h3>
    ${r.cierre ? `<p class="mc-aviso">${icono('lock', 15)} Mes cerrado por ${esc(r.cierre.por)} el ${esc(new Date(r.cierre.en).toLocaleDateString('es-MX'))}.</p>` : ''}
    <div class="mc-tabla"><table><thead><tr>${cab.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${r.personas.map(p => `<tr>${fila(p).map(v => `<td>${v}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cab.length}">Sin datos.</td></tr>`}</tbody></table></div>
    ${mensual && d ? `<p class="mc-suave">Bono (regla ${r.bono.aprobada ? 'aprobada por ' + esc(r.bono.por) : '<b>sin aprobar</b>'}): ${r.bono.diasSueldo} día(s) de sueldo si cumple puntualidad en todas las jornadas elegibles, sin retardos ni faltas injustificadas. Es una sugerencia: no se multa ni se descuenta automáticamente; revisa legalidad y autoriza antes de cualquier ajuste de nómina.</p>` : ''}
    ${!mensual ? '<p class="mc-suave">Acumulaciones: es solo un aviso, sin sanción automática.</p>' : ''}
    ${r.personas.map(p => `<details class="mc-dia" data-clave="${esc(p.emp)}"><summary>${esc(p.nombre)} · detalle por día</summary><ul class="mc-lista">${p.dias.map(x => `<li><span>${esc(fechaCorta(x.fecha))}</span><span>${etq(x.situacion, x.tarde ? '+' + x.tarde + ' min' : '')} ${x.entrada ? esc(h12(x.entrada)) : ''}${x.salida ? ' – ' + esc(h12(x.salida)) : ''} <small>${esc(x.folio)}</small></span></li>`).join('')}</ul></details>`).join('')}
  </section>`;
}
function csv() {
  const r = datos.rep;
  if (!r) return;
  const mensual = filtros.repTipo === 'mensual';
  const cols = ['ID', 'Colaborador', 'Área', 'Puesto', 'Días programados', 'Días elegibles', 'Asistencias', 'Puntual', 'Tolerancia', 'Retardos', 'Retardos graves', 'Minutos de retraso', 'Permisos/justificados', 'Faltas confirmadas', 'Sin registro', 'En revisión', 'Sin salida', '% puntualidad', 'Incidencias']
    .concat(r.direccion && mensual ? ['Salario diario', 'Bono', 'Bono sugerido'] : []);
  const filas = r.personas.map(p => [p.emp, p.nombre, p.area, p.puesto, p.programados, p.elegibles, p.asistencias, p.puntual, p.tolerancia, p.retardo, p.grave, p.minutosRetraso, p.justificados, p.faltas, p.sinRegistro, p.revision, p.sinSalida, p.puntualidad == null ? '' : p.puntualidad, p.incidencias]
    .concat(r.direccion && mensual ? [p.sueldoDiario, r.bono.aprobada ? p.bono : 'regla sin aprobar', r.bono.aprobada ? p.bonoSugerido : ''] : []));
  const detalle = [[], ['Detalle por día'], ['ID', 'Colaborador', 'Fecha', 'Situación', 'Entrada', 'Salida', 'Minutos tarde', 'Método', 'Folio']];
  r.personas.forEach(p => p.dias.forEach(x => detalle.push([p.emp, p.nombre, x.fecha, (SITUACION[x.situacion] || [x.situacion])[0], x.entrada, x.salida, x.tarde, METODO[x.metodo] || x.metodo, x.folio])));
  const celda = v => { const s = String(v == null ? '' : v); return /[",\n;]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"' : s; };
  const texto = '﻿' + [cols].concat(filas, detalle).map(f => f.map(celda).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
  a.download = 'maya-check_' + (mensual ? 'mensual' : 'semanal') + '_' + r.desde + '_a_' + r.hasta + '.csv';
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// Incidencias: tipo, motivo, evidencia, solicitante, aprobador, fecha y cambio auditado
function htmlIncidencias() {
  const r = datos.inc, emps = (datos.emps && datos.emps.empleados) || [];
  const tipos = (r && r.tipos) || {};
  datos.tipos = tipos;
  const opcionesTipo = Object.entries(tipos).filter(([k]) => k !== 'revision').map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('');
  const form = `<details class="mc-nueva" data-clave="nueva-inc"><summary class="btn btn-primary">${icono('plus', 15)} Nueva incidencia</summary>
    <form class="mc-form" data-form="incidencia">
      <label>Colaborador<select name="emp" required><option value="">Elige…</option>${emps.filter(e => e.activo !== false).map(e => `<option value="${esc(e.id)}">${esc(e.nombre)}</option>`).join('')}</select></label>
      <label>Tipo<select name="tipo" required>${opcionesTipo}</select></label>
      <label>Fecha<input type="date" name="fecha" required value="${esc(hoyMx())}"></label>
      <label>Hasta (permisos y vacaciones)<input type="date" name="hasta"></label>
      <label>Entrada o salida (registro manual)<select name="tipoRegistro"><option value="entrada">Entrada</option><option value="salida">Salida</option></select></label>
      <label>Hora real (registro manual)<input type="time" name="hora"></label>
      <label>Folio del registro (para anular)<input type="text" name="registro" placeholder="MC-20261215-001E198 (o usa Anular en Hoy)"></label>
      <label class="mc-ancho">Motivo<textarea name="motivo" required maxlength="300"></textarea></label>
      <label class="mc-ancho">Evidencia (enlace o descripción)<input type="text" name="evidencia" maxlength="300"></label>
      <button class="btn btn-primary" type="submit">${yo.direccion ? 'Guardar y aprobar' : 'Mandar a Dirección'}</button>
      <p class="mc-suave mc-ancho">${yo.direccion ? 'Como Dirección, queda aprobada con tu nombre.' : 'Queda pendiente hasta que Dirección la autorice.'} Registro manual (contingencia): cuando no hay internet, GPS, permiso o teléfono; con hora real, motivo y evidencia.</p>
    </form></details>`;
  if (!r) return `<section class="table-card mc-caja">${form}<p class="mc-suave">${cargando ? 'Cargando…' : ''}</p></section>`;
  const fila = i => `<li class="mc-inc ${i.estado}"><div><b>${esc(tipos[i.tipo] || i.tipo)}</b> · ${esc(i.nombre)} · ${esc(fechaCorta(i.fecha))}${i.hasta && i.hasta !== i.fecha ? ' al ' + esc(fechaCorta(i.hasta)) : ''}${i.hora ? ' · ' + esc(i.tipoRegistro || '') + ' ' + esc(h12(i.hora)) : ''}
      <small>Motivo: ${esc(i.motivo)}${i.evidencia ? ' · Evidencia: ' + esc(i.evidencia) : ''}</small>
      <small>Solicitó ${esc((i.solicitante || {}).nombre || '')}${i.aprobador ? ' · ' + (i.estado === 'aprobada' ? 'Aprobó ' : 'Rechazó ') + esc(i.aprobador.nombre) : ''}</small>
      ${(i.historial || []).length > 1 ? `<details><summary>Historial</summary><ul>${i.historial.map(h => `<li><small>${esc(new Date(h.t).toLocaleString('es-MX', { timeZone: ZONA }))} · ${esc(h.nombre)}: ${esc(h.que)}</small></li>`).join('')}</ul></details>` : ''}</div>
    <div class="mc-acciones">${i.estado === 'pendiente' ? (yo.direccion ? `<button class="btn btn-sm btn-primary" data-resolver="${esc(i.id)}" data-decision="aprobar">Aprobar</button><button class="btn btn-sm btn-secondary" data-resolver="${esc(i.id)}" data-decision="rechazar">Rechazar</button>` : '<em class="mc-etq ojo">pendiente</em>') : `<em class="mc-etq ${i.estado === 'aprobada' ? 'bien' : ''}">${esc(i.estado)}</em>`}${yo.direccion ? `<button class="btn btn-sm btn-danger" data-borrar-inc="${esc(i.id)}" data-que="${esc((tipos[i.tipo] || i.tipo) + ' de ' + i.nombre)}">${icono('trash-2', 13)} Borrar</button>` : ''}</div></li>`;
  const pend = r.lista.filter(i => i.estado === 'pendiente'), resto = r.lista.filter(i => i.estado !== 'pendiente');
  return `<section class="table-card mc-caja">${form}
    <h3>Pendientes (${pend.length})</h3><ul class="mc-lista">${pend.map(fila).join('') || '<li class="mc-suave">Nada pendiente.</li>'}</ul>
    <h3>Últimos 60 días</h3><ul class="mc-lista">${resto.map(fila).join('') || '<li class="mc-suave">Sin incidencias.</li>'}</ul></section>`;
}

// Empleados: catálogo (ID, nombre, teléfono autorizado, área, puesto, sede, horario, días, sueldo diario, vigencia)
let editando = null;
function htmlEmpleados() {
  const l = (datos.emps && datos.emps.empleados) || [];
  const sedes = (datos.cfg && datos.cfg.config && datos.cfg.config.sedes) || [];
  const usuarios = ((window.data && window.data.usuarios) || []).filter(u => u.uid);
  const e = editando || { dias: [1, 2, 3, 4, 5, 6], entrada: '08:00', activo: true };
  const form = `<details class="mc-nueva" data-clave="emp-form"${editando ? ' open' : ''}><summary class="btn btn-primary">${icono('user', 15)} ${editando && editando.id ? 'Editar ' + esc(editando.nombre) : 'Agregar colaborador'}</summary>
    <form class="mc-form" data-form="empleado">
      <input type="hidden" name="id" value="${esc(e.id || '')}">
      <label>Nombre<input name="nombre" required value="${esc(e.nombre || '')}"></label>
      <label>Teléfono autorizado (WhatsApp, 10 dígitos)<input name="telefono" inputmode="tel" required value="${esc(e.telefono10 || '')}"></label>
      <label>Área<input name="area" value="${esc(e.area || '')}"></label>
      <label>Puesto<input name="puesto" value="${esc(e.puesto || '')}"></label>
      <label>Sede<select name="sede"><option value="">—</option>${sedes.map(s => `<option value="${esc(s.id)}"${e.sede === s.id ? ' selected' : ''}>${esc(s.nombre)}</option>`).join('')}</select></label>
      <label>Hora de entrada<input type="time" name="entrada" value="${esc(e.entrada || '08:00')}"></label>
      <label>Hora de salida<input type="time" name="salida" value="${esc(e.salida || '')}"></label>
      <label>Sueldo diario<input type="number" name="sueldoDiario" min="0" step="0.01" value="${esc(e.sueldoDiario || '')}"></label>
      <label>Vigente desde<input type="date" name="desde" value="${esc(e.desde || '')}"></label>
      <label>Vigente hasta<input type="date" name="hasta" value="${esc(e.hasta || '')}"></label>
      <label>Cuenta del gestor (opcional)<select name="uid"><option value="">—</option>${usuarios.map(u => `<option value="${esc(u.uid)}"${e.uid === u.uid ? ' selected' : ''}>${esc(u.nombre || u.email)}</option>`).join('')}</select></label>
      <fieldset class="mc-ancho"><legend>Días laborales</legend>${DIAS.map(([n, t]) => `<label class="mc-chk"><input type="checkbox" name="dia" value="${n}"${(e.dias || []).includes(n) ? ' checked' : ''}> ${t}</label>`).join('')}</fieldset>
      <label class="mc-chk mc-ancho"><input type="checkbox" name="activo"${e.activo !== false ? ' checked' : ''}> Activo</label>
      <button class="btn btn-primary" type="submit">Guardar</button>${editando ? '<button class="btn btn-secondary" type="button" data-mc="cancelar-emp">Cancelar</button>' : ''}
    </form></details>`;
  return `<section class="table-card mc-caja">${form}
    ${datos.alta ? `<div class="mc-codigo" role="status"><p>Código de alta de <b>${esc(datos.alta.nombre)}</b> (sirve una vez, vence en 72 horas):</p><p class="mc-codigo-num">${esc(datos.alta.codigo)}</p>
      <ol class="mc-pasos"><li>En su teléfono abre <b>${esc(location.origin)}/checar.html</b> (Safari en iPhone, Chrome en Android).</li><li><b>iPhone:</b> Compartir → <b>Agregar a inicio</b>, y ábrela desde el ícono. <b>Android:</b> menú ⋮ → <b>Instalar app</b>.</li><li>Escribe el código. Desde ahí solo toca <b>Validar entrada</b> o <b>Validar salida</b>.</li></ol>
      <div class="mc-acciones"><button class="btn btn-sm btn-secondary" data-mc="copiar-alta">${icono('link', 14)} Copiar mensaje para mandárselo</button><button class="btn btn-sm btn-secondary" data-mc="cerrar-alta">Cerrar</button></div></div>` : ''}
    <p class="mc-suave">App en el teléfono: no necesitan usuario del gestor. Genera su código de alta; el teléfono que lo use queda ligado (si cambian de teléfono, genera otro código). Siguen pudiendo usar WhatsApp cuando el número de Pepito esté en producción.</p>
    <div class="mc-tabla"><table><thead><tr><th>ID</th><th>Nombre</th><th>Teléfono</th><th>Área / puesto</th><th>Sede</th><th>Horario</th><th>Días</th><th>Sueldo diario</th><th>Vigencia</th><th>App en su teléfono</th><th></th></tr></thead><tbody>
    ${l.map(x => `<tr class="${x.activo === false ? 'mc-inactivo' : ''}"><td>${esc(x.id)}</td><td><b>${esc(x.nombre)}</b>${x.activo === false ? ' <em class="mc-etq">inactivo</em>' : ''}</td><td>${esc(x.telefono10 || '')}</td><td>${esc([x.area, x.puesto].filter(Boolean).join(' / '))}</td>
      <td>${esc((sedes.find(s => s.id === x.sede) || {}).nombre || '')}</td><td>${esc(h12(x.entrada || ''))}${x.salida ? ' – ' + esc(h12(x.salida)) : ''}</td><td>${DIAS.filter(([n]) => (x.dias || []).includes(n)).map(d => d[1]).join(' ')}</td>
      <td>${x.sueldoDiario ? pesos(x.sueldoDiario) : ''}</td><td><small>${esc(x.desde || '')}${x.hasta ? ' a ' + esc(x.hasta) : ''}</small></td>
      <td class="mc-app">${x.dispositivo ? `<em class="mc-etq bien">ligada</em><br><small>${esc(x.dispositivo.equipo || 'Teléfono')} · ${esc(new Date(x.dispositivo.desde).toLocaleDateString('es-MX'))}</small>` : x.altaCodigo ? `<em class="mc-etq ojo">código ${esc(x.altaCodigo)}</em><br><small>sin usar</small>` : '<small>sin activar</small>'}
        ${x.activo !== false ? `<br><button class="btn btn-sm btn-secondary" data-alta="${esc(x.id)}">${x.dispositivo ? 'Cambiar teléfono' : 'Código de alta'}</button>${x.dispositivo ? `<button class="btn btn-sm btn-secondary" data-quitar-tel="${esc(x.id)}">Quitar</button>` : ''}` : ''}</td>
      <td><button class="btn btn-sm btn-secondary" data-editar="${esc(x.id)}">Editar</button> <button class="btn btn-sm btn-danger" data-borrar-emp="${esc(x.id)}" data-que="${esc(x.nombre)}">${icono('trash-2', 13)} Borrar</button></td></tr>`).join('') || '<tr><td colspan="11">Agrega a tus colaboradores con su teléfono autorizado.</td></tr>'}
    </tbody></table></div></section>`;
}

function htmlSede(s, i, miIp) {
  return `<fieldset class="mc-sede" data-sede="${i}"><legend>Sede ${i + 1}</legend><input type="hidden" name="s-id" value="${esc(s.id || '')}">
    <label>Nombre<input name="s-nombre" value="${esc(s.nombre || '')}"></label>
    <label>Latitud, longitud<input name="s-coord" value="${s.lat != null ? esc(s.lat + ', ' + s.lng) : ''}" placeholder="19.4326, -99.1332 (pégalo de Google Maps)"></label>
    <label>Radio (m)<input type="number" name="s-radio" min="10" max="300" value="${esc(s.radio || 50)}"></label>
    <label>Para checar aquí se necesita<select name="s-modo"><option value="cualquiera"${!['ambos', 'wifi'].includes(s.modo) ? ' selected' : ''}>Ubicación o su WiFi (basta uno)</option><option value="ambos"${s.modo === 'ambos' ? ' selected' : ''}>Ubicación Y su WiFi (estricto)</option><option value="wifi"${s.modo === 'wifi' ? ' selected' : ''}>Solo su WiFi (sin GPS)</option></select></label>
    <label>WiFi de la oficina: su IP (opcional)<input name="s-ip" value="${esc(s.ip || '')}" placeholder="vacío = solo ubicación"></label>
    <input type="hidden" name="s-medida" value="${esc(s.medida ? JSON.stringify(s.medida) : '')}">
    <p class="mc-suave mc-ancho mc-medida">${s.medida ? 'Medida con ' + s.medida.muestras + ' lecturas, precisión ±' + s.medida.precision + ' m, el ' + esc(new Date(s.medida.en).toLocaleDateString('es-MX')) + '.' : s.lat != null ? 'Ubicación puesta a mano: revísala en el mapa.' : 'Sin ubicación todavía.'}</p>
    <div class="mc-calibrar mc-ancho" hidden></div>
    <div class="mc-mapa mc-ancho" hidden></div>
    <div class="mc-acciones mc-ancho"><button type="button" class="btn btn-sm btn-primary" data-calibrar="${i}">${icono('locate', 14)} Calibrar paso a paso</button><button type="button" class="btn btn-sm btn-secondary" data-aqui="${i}">${icono('map-pin', 14)} Medir aquí (20 s)</button><button type="button" class="btn btn-sm btn-secondary" data-mapa="${i}">${icono('map-pin', 14)} Ver y ajustar en el mapa</button><button type="button" class="btn btn-sm btn-secondary" data-ip="${i}">${icono('radio', 14)} Usar la IP de esta conexión (${esc(miIp || '—')})</button><button type="button" class="btn btn-sm btn-secondary" data-quitar-sede="${i}">Quitar</button></div></fieldset>`;
}
// Ajustes: sedes y geocerca, WiFi (IP fija), reglas, feriados, alertas, bono, encargados y bitácora
function htmlAjustes() {
  const r = datos.cfg;
  if (!r) return `<section class="table-card mc-caja"><p class="mc-suave">${cargando ? 'Cargando…' : ''}</p></section>`;
  const c = r.config, usuarios = ((window.data && window.data.usuarios) || []).filter(u => u.uid);
  return `<form class="mc-ajustes" data-form="ajustes">
    <section class="table-card mc-caja"><h3>Sedes y geocerca</h3>
      <p class="mc-suave">Mide las coordenadas estando en la sede y prueba un radio inicial de 30–50 m. GPS impreciso o ubicación dudosa: reintento o revisión, nunca rechazo automático. WhatsApp y el navegador no dan el nombre del WiFi: solo sirve una IP pública fija y exclusiva de la oficina.</p>
      <p class="mc-suave"><b>Lo fácil:</b> abre el gestor en tu teléfono, ve a la sede y toca <b>Calibrar paso a paso</b>. Te pide pararte en 3 lugares (centro, el punto más lejano de adentro y un lugar de afuera donde no debe dejar checar) y él calcula todo.</p>
      <label class="mc-chk"><input type="checkbox" name="usarUbicacion"${c.usarUbicacion ? ' checked' : ''}> Usar también la ubicación (GPS)</label>
      <p class="mc-suave">Apagado: solo se valida con el WiFi registrado de cada sede y la app no pide la ubicación. Préndelo cuando la ubicación funcione bien; entonces cuenta el modo de cada sede.</p>
      <div id="mc-sedes">${(c.sedes.length ? c.sedes : [{}]).map((x, i) => htmlSede(x, i, r.miIp)).join('')}</div>
      <div class="mc-acciones"><button type="button" class="btn btn-secondary" data-mc="probar">${icono('locate', 15)} Probar desde aquí</button></div>
      <div id="mc-prueba"></div>
      ${(r.redesVistas || []).length ? `<div class="mc-redes"><h3>Intentos rechazados por WiFi</h3>
        <p class="mc-suave">Si alguien estaba en la bodega y no lo dejó checar, su teléfono salió por otra dirección del mismo internet (pasa mucho con IPv6). Agrégala solo si sabes que estaba conectado al WiFi de la sede.</p>
        <ul class="mc-lista">${r.redesVistas.map(x => `<li><span><b>${esc(x.nombre)}</b> · ${esc(new Date(x.t).toLocaleString('es-MX', { timeZone: ZONA, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}<small>${esc(x.tipo)} ${esc(x.red)}${x.sedeNombre ? ' · ' + esc(x.sedeNombre) : ''}</small></span><button type="button" class="btn btn-sm btn-primary" data-agregar-red="${esc(x.ip)}" data-sede="${esc(x.sede)}">Agregar a ${esc(x.sedeNombre || 'la sede')}</button></li>`).join('')}</ul></div>` : ''}
      <button type="button" class="btn btn-secondary" data-mc="agregar-sede">${icono('plus', 15)} Agregar sede</button></section>
    <section class="table-card mc-caja"><h3>Reglas de entrada</h3>
      <div class="mc-form"><label>Tolerancia (min)<input type="number" name="tolerancia" min="0" max="60" value="${c.tolerancia}"></label>
      <label>Retardo hasta (min); después, grave<input type="number" name="limiteRetardo" min="1" max="240" value="${c.limiteRetardo}"></label>
      <label>Precisión máxima del GPS (m)<input type="number" name="precisionMax" min="10" max="500" value="${c.precisionMax}"></label>
      <label>Margen por GPS impreciso (m, 0 = solo el radio)<input type="number" name="margenGps" min="0" max="30" value="${c.margenGps ?? 10}"></label>
      <label>El enlace de WhatsApp vence en (min)<input type="number" name="minutosEnlace" min="1" max="10" value="${c.minutosEnlace}"></label></div>
      <p class="mc-suave">Con entrada a las 8:00 am: hasta 8:00 am puntual; 8:01–8:${String(c.tolerancia).padStart(2, '0')} am tolerancia; hasta 8:${String(c.limiteRetardo).padStart(2, '0')} am retardo; después retardo grave. El horario de cada quien está en Empleados.</p>
      <label class="mc-ancho">Feriados (uno por línea, AAAA-MM-DD)<textarea name="feriados">${esc(c.feriados.join('\n'))}</textarea></label></section>
    <section class="table-card mc-caja"><h3>Alertas a Dirección y encargados (WhatsApp)</h3>
      ${[['a1', 'Al minuto 1 (08:01): aún sin registro'], ['a16', 'Al acabar la tolerancia (08:16)'], ['a41', 'En retardo grave (08:41)'], ['semanal', 'Resumen semanal cada sábado']].map(([k, t]) => `<label class="mc-chk"><input type="checkbox" name="al-${k}"${c.alertas[k] ? ' checked' : ''}> ${t}</label>`).join('')}
      <div class="mc-form"><label class="mc-chk"><input type="checkbox" name="al-faltan"${c.alertas.faltan !== false ? ' checked' : ''}> Lista de quién falta de checar (solo a Dirección)</label>
      <label>A esta hora<input type="time" name="horaFaltan" value="${esc(c.horaFaltan || '08:40')}"></label></div>
      <p class="mc-suave">Sale con la revisión de cada 5 minutos: llega entre la hora puesta y 5 minutos después.</p></section>
    <section class="table-card mc-caja"><h3>Bono y prenómina</h3>
      <label>Días de sueldo de bono si cumple<input type="number" name="bonoDias" min="0.5" max="5" step="0.5" value="${c.bono.diasSueldo}"></label>
      <label class="mc-chk"><input type="checkbox" name="bonoAprobada"${c.bono.aprobada ? ' checked' : ''}> Regla aprobada por Dirección${c.bono.aprobada ? ' (' + esc(c.bono.por) + ', ' + esc(new Date(c.bono.en).toLocaleDateString('es-MX')) + ')' : ''}</label>
      <p class="mc-suave">Cumple quien es puntual en todas las jornadas elegibles, sin retardos ni faltas injustificadas. Define tolerancias y permisos antes de activarla. No se multa ni se descuenta automáticamente; revisa legalidad y autoriza cualquier ajuste de nómina.</p></section>
    <section class="table-card mc-caja"><h3>Encargados (gestionan incidencias; Dirección autoriza)</h3>
      <div class="mc-gente">${usuarios.filter(u => u.rol !== 'admin').map(u => `<label class="mc-chk"><input type="checkbox" name="encargado" value="${esc(u.uid)}"${c.encargados.includes(u.uid) ? ' checked' : ''}> ${esc(u.nombre || u.email)}</label>`).join('') || '<p class="mc-suave">No hay usuarios que no sean de Dirección.</p>'}</div></section>
    <div class="mc-guardar"><button class="btn btn-primary" type="submit">Guardar ajustes</button></div>
  </form>
  <section class="table-card mc-caja"><h3>Bitácora</h3><ul class="mc-lista">${(r.bitacora || []).map(b => `<li><small>${esc(new Date(b.t).toLocaleString('es-MX', { timeZone: ZONA }))} · ${esc(b.nombre)}: ${esc(b.que)}</small></li>`).join('') || '<li class="mc-suave">Sin cambios todavía.</li>'}</ul></section>
  <section class="table-card mc-caja mc-peligro"><h3>Empezar de cero (borrar registros de prueba)</h3>
    <p>Borra <b>todos</b> los registros de entrada y salida, incidencias, revisiones, alertas y cierres de Maya Check. <b>No</b> toca a tus colaboradores, sus teléfonos ligados, las sedes ni las reglas. Úsalo antes de arrancar en serio; no se puede deshacer.</p>
    <label>Escribe BORRAR para confirmar<input id="mc-cero" autocomplete="off"></label><button type="button" class="btn btn-danger" data-mc="cero">${icono('trash-2', 15)} Borrar todos los registros</button></section>
  <section class="table-card mc-caja mc-peligro"><h3>Checador anterior</h3><p>Borra para siempre los registros, fotos y ajustes del checador que había antes de Maya Check.</p>
    <label>Escribe BORRAR para confirmar<input id="mc-purga" autocomplete="off"></label><button type="button" class="btn btn-danger" data-mc="purgar">Borrar datos del checador anterior</button></section>`;
}

// ── Ubicación de la sede: medir, ver en el mapa y probar ──
// Junta lecturas del GPS durante ms milisegundos (nunca guardadas en caché). Regresa la lista de lecturas frescas
function lecturas(ms, alAvanzar) {
  return new Promise((ok, mal) => {
    if (!navigator.geolocation) return mal(new Error('Este navegador no da la ubicación'));
    const l = [];
    const id = navigator.geolocation.watchPosition(p => {
      if (Date.now() - p.timestamp > 30000) return;
      l.push({ lat: p.coords.latitude, lng: p.coords.longitude, precision: p.coords.accuracy, t: p.timestamp });
      if (alAvanzar) alAvanzar(l);
    }, e => { if (e.code === 1) { navigator.geolocation.clearWatch(id); mal(new Error('No diste permiso de ubicación a este sitio')); } }, { enableHighAccuracy: true, timeout: ms, maximumAge: 0 });
    setTimeout(() => { navigator.geolocation.clearWatch(id); ok(l); }, ms);
  });
}
// Promedio ponderado (1/precisión²) de las lecturas buenas: las de ±30 m o mejor; si no hay, las mejores que haya
function promedio(l) {
  const buenas = l.filter(x => x.precision <= 30);
  const usar = buenas.length ? buenas : l.slice().sort((a, b) => a.precision - b.precision).slice(0, 3);
  let w = 0, lat = 0, lng = 0;
  usar.forEach(x => { const k = 1 / Math.max(x.precision, 3) ** 2; w += k; lat += x.lat * k; lng += x.lng * k; });
  return { lat: lat / w, lng: lng / w, precision: Math.round(Math.min(...usar.map(x => x.precision))), muestras: usar.length, buenas: buenas.length };
}
async function medirSede(i, b) {
  const caja = $$('.mc-sede', mod)[i];
  if (!caja) return;
  const nota = $('.mc-medida', caja);
  b.disabled = true;
  try {
    const l = await lecturas(20000, x => { nota.textContent = 'Midiendo… ' + x.length + ' lecturas, la mejor ±' + Math.round(Math.min(...x.map(y => y.precision))) + ' m. No te muevas.'; });
    if (!l.length) throw new Error('No llegó ninguna lectura del GPS. Activa la ubicación precisa y reintenta.');
    const m = promedio(l);
    $('[name="s-coord"]', caja).value = m.lat.toFixed(7) + ', ' + m.lng.toFixed(7);
    $('[name="s-medida"]', caja).value = JSON.stringify({ precision: m.precision, muestras: m.muestras, en: Date.now() });
    nota.textContent = (m.buenas ? 'Listo: promedio de ' + m.muestras + ' lecturas buenas, precisión ±' + m.precision + ' m.' : 'Ojo: la señal está débil (mejor lectura ±' + m.precision + ' m). Sal a un lugar abierto y vuelve a medir, o ajusta el punto en el mapa.') + ' Guarda los ajustes.';
    aviso(m.buenas ? 'Ubicación medida. Revísala en el mapa y guarda.' : 'Señal débil: revisa el punto en el mapa', m.buenas ? 'success' : 'warning');
    abrirMapa(i);
  } catch (e) { nota.textContent = e.message; aviso(e.message, 'error'); }
  b.disabled = false;
}
let leaflet = null;
function cargarMapa() {
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (leaflet) return leaflet;
  leaflet = new Promise((ok, mal) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(css);
    const js = document.createElement('script'); js.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js';
    js.onload = () => ok(window.L); js.onerror = () => { leaflet = null; mal(new Error('No se pudo cargar el mapa. Revisa tu internet.')); };
    document.head.appendChild(js);
  });
  return leaflet;
}
async function abrirMapa(i) {
  const caja = $$('.mc-sede', mod)[i];
  if (!caja) return;
  const div = $('.mc-mapa', caja), coord = $('[name="s-coord"]', caja), radio = $('[name="s-radio"]', caja);
  let L;
  try { L = await cargarMapa(); } catch (e) { return aviso(e.message, 'error'); }
  div.hidden = false;
  const [lat0, lng0] = String(coord.value).split(/[,\s]+/).filter(Boolean).map(Number);
  const hay = Number.isFinite(lat0) && Number.isFinite(lng0);
  const centro = hay ? [lat0, lng0] : [19.4326, -99.1332];
  if (div._mapa) { div._mapa.remove(); div._mapa = null; }
  const mapa = L.map(div, { center: centro, zoom: hay ? 19 : 11 });
  div._mapa = mapa;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19, attribution: '© OpenStreetMap' }).addTo(mapa);
  const pin = L.marker(centro, { draggable: true }).addTo(mapa);
  const circulo = L.circle(centro, { radius: Number(radio.value) || 50, color: '#0f8a6c', fillOpacity: 0.15 }).addTo(mapa);
  const poner = ll => {
    pin.setLatLng(ll); circulo.setLatLng(ll);
    coord.value = ll.lat.toFixed(7) + ', ' + ll.lng.toFixed(7);
    $('[name="s-medida"]', caja).value = '';
    $('.mc-medida', caja).textContent = 'Punto ajustado en el mapa. Guarda los ajustes.';
  };
  pin.on('dragend', () => poner(pin.getLatLng()));
  mapa.on('click', ev => poner(ev.latlng));
  radio.oninput = () => circulo.setRadius(Number(radio.value) || 50);
  coord.onchange = () => { const [a, o] = String(coord.value).split(/[,\s]+/).filter(Boolean).map(Number); if (Number.isFinite(a) && Number.isFinite(o)) { pin.setLatLng([a, o]); circulo.setLatLng([a, o]); mapa.setView([a, o], 19); } };
  setTimeout(() => mapa.invalidateSize(), 50);
}
// ── Calibrar paso a paso: centro, lo más lejano de adentro y un lugar de afuera. Calcula radio, precisión y modo ──
const cal = {};
function metrosEntre(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const PASOS = [
  { k: 'centro', t: 'Paso 1 de 3 · El centro', d: 'Párate en el <b>centro de la bodega</b> con la ubicación precisa prendida. Toca el botón y no te muevas 15 segundos.', ms: 15000 },
  { k: 'lejos', t: 'Paso 2 de 3 · Lo más lejano de adentro', d: 'Camina al <b>punto más lejano de adentro</b> donde alguien checaría (el fondo, la esquina o la oficina). Toca el botón y no te muevas 10 segundos.', ms: 10000 },
  { k: 'fuera', t: 'Paso 3 de 3 · Un lugar de afuera', d: 'Ve a un lugar cercano donde <b>NO</b> debe dejar checar (por ejemplo, la tienda de la esquina). Toca el botón y no te muevas 10 segundos.', ms: 10000 }
];
function pintarCal(i) {
  const caja = $$('.mc-sede', mod)[i], div = caja && $('.mc-calibrar', caja), c = cal[i];
  if (!div || !c) return;
  div.hidden = false;
  if (c.paso < PASOS.length) {
    const p = PASOS[c.paso];
    div.innerHTML = `<h4>${p.t}</h4><p>${p.d}</p>${c.nota ? `<p class="mc-suave">${c.nota}</p>` : ''}
      <div class="mc-acciones"><button type="button" class="btn btn-primary" data-cal-medir="${i}"${c.midiendo ? ' disabled' : ''}>${c.midiendo ? esc(c.midiendo) : 'Ya estoy aquí, medir'}</button>${c.paso === 2 ? `<button type="button" class="btn btn-secondary" data-cal-saltar="${i}">Saltar este paso</button>` : ''}<button type="button" class="btn btn-secondary" data-cal-cancelar="${i}">Cancelar</button></div>`;
    return;
  }
  const r = resultadoCal(c, caja);
  div.innerHTML = `<h4>${r.sirve ? '✅ La ubicación sí distingue tu bodega' : '⚠️ La ubicación no alcanza a distinguir tu bodega'}</h4>
    <ul class="mc-lista"><li>Centro medido con precisión ±${c.centro.precision} m</li><li>Lo más lejano de adentro: a ${Math.round(c.lejos.dist)} m del centro (±${c.lejos.precision} m)</li>${c.fuera ? `<li>El lugar de afuera: a ${Math.round(c.fuera.dist)} m del centro (±${c.fuera.precision} m)</li>` : '<li>Sin medir un lugar de afuera</li>'}</ul>
    <p>${r.texto}</p>
    <p class="mc-suave">${r.sirve ? `Quedaría: radio <b>${r.radio} m</b>, margen <b>${r.margen} m</b>, precisión máxima <b>±${r.precisionMax} m</b>, modo <b>${r.modoTexto}</b>.` : 'No se cambia nada: la asistencia sigue validándose con su WiFi.'}</p>
    <div class="mc-acciones">${r.sirve ? `<button type="button" class="btn btn-primary" data-cal-guardar="${i}">Guardar y prender la ubicación</button><button type="button" class="btn btn-secondary" data-cal-cancelar="${i}">Dejar solo WiFi</button>` : `<button type="button" class="btn btn-primary" data-cal-cancelar="${i}">Dejar solo WiFi (recomendado)</button><button type="button" class="btn btn-secondary" data-cal-repetir="${i}">Repetir la calibración</button>`}</div>`;
}
function resultadoCal(c, caja) {
  const conWifi = !!$('[name="s-ip"]', caja).value.trim();
  const margen = 5;
  const radio = Math.min(300, Math.max(10, Math.ceil(c.lejos.dist + 5)));
  const precisionMax = Math.min(100, Math.max(25, Math.ceil(Math.max(c.centro.precision, c.lejos.precision) * 2)));
  // ¿El lugar de afuera quedaría dentro? Con su error de GPS, cuenta lo que le podría tocar de margen
  const holgura = c.fuera ? c.fuera.dist - radio - margen - Math.min(c.fuera.precision, 20) : null;
  const imprecisa = Math.max(c.centro.precision, c.lejos.precision) > 30;
  let sirve = true, texto, modo;
  if (imprecisa) { sirve = false; texto = 'Adentro de la bodega el GPS es muy impreciso (±' + Math.max(c.centro.precision, c.lejos.precision) + ' m): pasa mucho bajo techo de lámina o concreto. Con eso podría rechazar a gente que sí está o aceptar a quien está afuera. Lo seguro es seguir solo con el WiFi.'; }
  else if (holgura !== null && holgura < 0) { sirve = false; texto = 'El lugar de afuera está demasiado cerca (' + Math.round(c.fuera.dist) + ' m): con el error normal del GPS lo aceptaría como si fuera la bodega. Lo seguro es seguir solo con el WiFi.'; }
  else {
    modo = conWifi ? 'ambos' : 'cualquiera';
    texto = (c.fuera ? 'El lugar de afuera queda ' + Math.round(holgura) + ' m fuera del círculo aunque el GPS se equivoque. ' : 'Te recomiendo medir también un lugar de afuera para confirmar. ') +
      (conWifi ? 'Va en modo estricto: tiene que estar en su WiFi <b>y</b> dentro del círculo.' : 'Esta sede no tiene WiFi registrado, así que basta con la ubicación.');
  }
  return { sirve, texto, radio, margen, precisionMax, modo, modoTexto: modo === 'ambos' ? 'Ubicación Y su WiFi' : modo === 'cualquiera' ? 'Solo ubicación' : 'Solo su WiFi' };
}
async function calMedir(i, b) {
  const c = cal[i], p = PASOS[c.paso];
  c.midiendo = 'Midiendo… no te muevas'; c.nota = ''; pintarCal(i);
  try {
    const l = await lecturas(p.ms, x => { const t = Math.round(Math.min(...x.map(y => y.precision))); const btn = $('[data-cal-medir]', $$('.mc-sede', mod)[i]); if (btn) btn.textContent = 'Midiendo… ' + x.length + ' lecturas (±' + t + ' m)'; });
    if (!l.length) throw new Error('No llegó ninguna lectura del GPS. Prende la ubicación precisa del teléfono y dale permiso a esta página.');
    const m = promedio(l);
    if (p.k !== 'centro') m.dist = metrosEntre(c.centro, m);
    c[p.k] = m; c.paso++;
  } catch (e) { c.nota = esc(e.message); }
  c.midiendo = '';
  pintarCal(i);
}
function calGuardar(i) {
  const caja = $$('.mc-sede', mod)[i], c = cal[i], r = resultadoCal(c, caja), f = caja.closest('form');
  $('[name="s-coord"]', caja).value = c.centro.lat.toFixed(7) + ', ' + c.centro.lng.toFixed(7);
  $('[name="s-medida"]', caja).value = JSON.stringify({ precision: c.centro.precision, muestras: c.centro.muestras, en: Date.now() });
  $('[name="s-radio"]', caja).value = r.radio;
  $('[name="s-modo"]', caja).value = r.modo;
  f.elements.precisionMax.value = r.precisionMax;
  f.elements.margenGps.value = r.margen;
  f.elements.usarUbicacion.checked = true;
  delete cal[i];
  $('.mc-calibrar', caja).hidden = true;
  f.requestSubmit();
}
async function probarAqui(b) {
  const caja = $('#mc-prueba', mod);
  b.disabled = true;
  const conGps = !!(datos.cfg && datos.cfg.config && datos.cfg.config.usarUbicacion);
  caja.innerHTML = '<p class="mc-suave">' + (conGps ? 'Tomando lecturas (8 s)…' : 'Revisando el WiFi…') + '</p>';
  try {
    let ubicacion;
    if (conGps) {
      const l = await lecturas(8000);
      if (!l.length) throw new Error('No llegó ninguna lectura del GPS.');
      const mejor = l.slice().sort((a, x) => a.precision - x.precision)[0];
      ubicacion = { lat: mejor.lat, lng: mejor.lng, precision: mejor.precision, edad: Date.now() - mejor.t };
    }
    const r = await api({ accion: 'probar_ubicacion', ubicacion });
    caja.innerHTML = `<ul class="mc-lista">${r.sedes.map(s => `<li><span><b>${esc(s.nombre)}</b>: ${s.dist == null ? 'solo WiFi' : 'a ' + s.dist + ' m'} (radio ${s.radio} m, margen por GPS ${s.margen} m${s.modo === 'ambos' ? ', exige su WiFi' : s.modo === 'wifi' ? ', solo su WiFi' : ''})</span><span>${s.pasa ? '<em class="mc-etq bien">sí se aceptaría</em>' : '<em class="mc-etq mal">no se aceptaría</em>'}${s.wifi ? ' <em class="mc-etq bien">en su WiFi</em>' : ['ambos', 'wifi'].includes(s.modo) ? ' <em class="mc-etq mal">no está en su WiFi</em>' : ''}</span></li>`).join('') || '<li>Primero guarda una sede.</li>'}</ul><p class="mc-suave">${r.precision == null ? 'La ubicación está apagada: solo cuenta el WiFi.' : 'Precisión de esta lectura ±' + r.precision + ' m (se acepta hasta ±' + r.precisionMax + ' m).'} Prueba en la puerta y en el fondo del local; si el fondo no pasa, sube el radio.</p>`;
  } catch (e) { caja.innerHTML = `<p class="mc-alerta">${esc(e.message)}</p>`; }
  b.disabled = false;
}

// ── Acciones ──
function leerAjustes(f) {
  const v = n => f.elements[n];
  const sedes = $$('.mc-sede', f).map(b => {
    const [lat, lng] = String($('[name="s-coord"]', b).value).split(/[,\s]+/).filter(Boolean).map(Number);
    let medida = null;
    try { medida = JSON.parse($('[name="s-medida"]', b).value || 'null'); } catch (e) { medida = null; }
    return Object.assign({ id: $('[name="s-id"]', b).value, nombre: $('[name="s-nombre"]', b).value, lat, lng, radio: Number($('[name="s-radio"]', b).value), ip: $('[name="s-ip"]', b).value, modo: $('[name="s-modo"]', b).value }, medida ? { medida } : {});
  }).filter(s => s.nombre || Number.isFinite(s.lat));
  return {
    accion: 'config_guardar', sedes, usarUbicacion: f.elements.usarUbicacion.checked, tolerancia: Number(v('tolerancia').value), limiteRetardo: Number(v('limiteRetardo').value), precisionMax: Number(v('precisionMax').value), margenGps: Number(v('margenGps').value), minutosEnlace: Number(v('minutosEnlace').value),
    feriados: v('feriados').value.split(/\s+/).filter(Boolean),
    alertas: { a1: v('al-a1').checked, a16: v('al-a16').checked, a41: v('al-a41').checked, semanal: v('al-semanal').checked, faltan: v('al-faltan').checked }, horaFaltan: v('horaFaltan').value || '08:40',
    bono: { diasSueldo: Number(v('bonoDias').value), aprobada: v('bonoAprobada').checked },
    encargados: $$('[name="encargado"]', f).filter(x => x.checked).map(x => x.value)
  };
}
async function hacer(d, ok, despues) {
  try { const r = await api(d); if (ok) aviso(typeof ok === 'function' ? ok(r) : ok, 'success'); if (despues) despues(r); return r; } catch (e) { aviso(e.message, 'error'); return null; }
}

mod.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  const b = $('button[type="submit"]', f);
  if (b) b.disabled = true;
  const g = n => (f.elements[n] ? f.elements[n].value : '');
  if (f.dataset.form === 'incidencia') {
    await hacer({ accion: 'incidencia_crear', emp: g('emp'), tipo: g('tipo'), fecha: g('fecha'), hasta: g('hasta'), tipoRegistro: g('tipoRegistro'), hora: g('hora'), registro: g('registro'), motivo: g('motivo'), evidencia: g('evidencia') },
      yo.direccion ? 'Incidencia guardada y aprobada' : 'Incidencia enviada a Dirección', () => irA('incidencias'));
  } else if (f.dataset.form === 'empleado') {
    await hacer({ accion: 'empleado_guardar', id: g('id'), nombre: g('nombre'), telefono: g('telefono'), area: g('area'), puesto: g('puesto'), sede: g('sede'), entrada: g('entrada'), salida: g('salida'),
      sueldoDiario: Number(g('sueldoDiario')) || 0, desde: g('desde'), hasta: g('hasta'), uid: g('uid'), activo: f.elements.activo.checked, dias: $$('[name="dia"]', f).filter(x => x.checked).map(x => Number(x.value)) },
      r => 'Guardado (' + r.id + ')', () => { editando = null; irA('empleados'); });
  } else if (f.dataset.form === 'ajustes') {
    await hacer(leerAjustes(f), r => (r.sinCambios ? 'No había cambios' : 'Ajustes guardados'), r => { datos.cfg.config = r.config; irA('ajustes'); });
  }
  if (b) b.disabled = false;
});

mod.addEventListener('change', e => {
  const k = e.target.dataset && e.target.dataset.filtro;
  if (!k) return;
  filtros[k] = e.target.value;
  if (k === 'fecha') irA('hoy');
  else if (k === 'area') pintar();
  else if (k.startsWith('rep')) { datos.rep = null; pintar(); }
});
mod.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.filtro === 'persona') { filtros.persona = e.target.value; const pos = e.target.selectionStart; pintar(); const i = $('[data-filtro="persona"]', mod); if (i) { i.focus(); try { i.setSelectionRange(pos, pos); } catch (x) {} } } });

mod.addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b || !mod.contains(b) || b.disabled || (b.type === 'submit' && b.form)) return;
  const d = b.dataset;
  if (d.tab) return irA(d.tab);
  if (d.resolver) { b.disabled = true; return hacer({ accion: 'incidencia_resolver', id: d.resolver, decision: d.decision }, d.decision === 'aprobar' ? 'Aprobada' : 'Rechazada', () => irA('incidencias')); }
  if (d.alta) {
    const emp = ((datos.emps && datos.emps.empleados) || []).find(x => x.id === d.alta);
    if (emp && emp.dispositivo && !window.confirm('Al usar el código nuevo, el teléfono actual de ' + emp.nombre + ' deja de servir. ¿Generar código?')) return;
    b.disabled = true;
    return hacer({ accion: 'alta_crear', emp: d.alta }, null, r => { datos.alta = { nombre: emp ? emp.nombre : '', codigo: r.codigo }; irA('empleados'); }).then(() => { b.disabled = false; });
  }
  if (d.borrarReg) {
    if (!window.confirm('¿Borrar la ' + d.que + '? Se quita para siempre (queda anotado en la bitácora).')) return;
    b.disabled = true;
    return hacer({ accion: 'borrar_registro', id: d.borrarReg }, 'Registro borrado', () => irA('hoy')).then(() => { b.disabled = false; });
  }
  if (d.borrarInc) {
    if (!window.confirm('¿Borrar la incidencia ' + d.que + '? Si ya estaba aprobada, se deshace lo que hizo.')) return;
    b.disabled = true;
    return hacer({ accion: 'borrar_incidencia', id: d.borrarInc }, 'Incidencia borrada', () => irA('incidencias')).then(() => { b.disabled = false; });
  }
  if (d.borrarEmp) {
    if (!window.confirm('¿Borrar a ' + d.que + ' de Maya Check? Su teléfono deja de servir y ya no aparece en el tablero. Si solo dejó de trabajar, mejor edítalo y quita "Activo".')) return;
    b.disabled = true;
    return hacer({ accion: 'borrar_empleado', id: d.borrarEmp }, 'Colaborador borrado', () => { editando = null; irA('empleados'); }).then(() => { b.disabled = false; });
  }
  if (d.agregarRed) {
    b.disabled = true;
    return hacer({ accion: 'agregar_red', sede: d.sede, ip: d.agregarRed }, 'Red agregada: ya puede checar con ese WiFi', () => irA('ajustes')).then(() => { b.disabled = false; });
  }
  if (d.anular) {
    const motivo = window.prompt('¿Por qué se anula la ' + d.que + '? (queda en la bitácora; el registro no se borra, deja de contar)', 'Registro de prueba');
    if (motivo === null) return;
    if (motivo.trim().length < 3) return aviso('Escribe el motivo', 'error');
    b.disabled = true;
    return hacer({ accion: 'incidencia_crear', tipo: 'anular', emp: d.emp, fecha: d.fecha, registro: d.anular, motivo }, 'Registro anulado: ya no cuenta', () => irA('hoy')).then(() => { b.disabled = false; });
  }
  if (d.quitarTel) {
    if (!window.confirm('¿Quitar el teléfono ligado? Esa persona tendrá que activar la app con un código nuevo.')) return;
    return hacer({ accion: 'quitar_telefono', emp: d.quitarTel }, 'Teléfono quitado', () => irA('empleados'));
  }
  if (d.editar) { editando = ((datos.emps && datos.emps.empleados) || []).find(x => x.id === d.editar) || null; return pintar(); }
  if (d.calibrar !== undefined) { cal[d.calibrar] = { paso: 0 }; return pintarCal(Number(d.calibrar)); }
  if (d.calRepetir !== undefined) { cal[d.calRepetir] = { paso: 0 }; return pintarCal(Number(d.calRepetir)); }
  if (d.calMedir !== undefined) return calMedir(Number(d.calMedir), b);
  if (d.calSaltar !== undefined) { cal[d.calSaltar].paso = 3; return pintarCal(Number(d.calSaltar)); }
  if (d.calGuardar !== undefined) return calGuardar(Number(d.calGuardar));
  if (d.calCancelar !== undefined) { delete cal[d.calCancelar]; const x = $$('.mc-sede', mod)[Number(d.calCancelar)]; if (x) $('.mc-calibrar', x).hidden = true; return aviso('Listo: sigue solo con el WiFi', 'info'); }
  if (d.aqui !== undefined) return medirSede(Number(d.aqui), b);
  if (d.mapa !== undefined) return abrirMapa(Number(d.mapa));
  if (d.ip !== undefined) {
    const s = $$('.mc-sede', mod)[Number(d.ip)], campo = $('[name="s-ip"]', s), mia = (datos.cfg && datos.cfg.miIp) || '';
    if (!mia) return aviso('No se pudo saber la IP de esta conexión', 'error');
    const l = campo.value.split(/[\s,;]+/).filter(Boolean);
    if (!l.includes(mia)) l.push(mia);
    campo.value = l.join(', ');
    return aviso('IP agregada. Hazlo estando conectado al WiFi de la oficina (no con datos) y guarda los ajustes.', 'info');
  }
  if (d.quitarSede !== undefined) { const s = $$('.mc-sede', mod)[Number(d.quitarSede)]; if (s) s.remove(); return; }
  switch (d.mc) {
    case 'reabrir': error = ''; yo = null; pintar(); return alAbrir();
    case 'actualizar': return irA('hoy');
    case 'reporte': { const q = rangoReporte(); return pedir('rep', { accion: 'reporte', desde: q.desde, hasta: q.hasta }); }
    case 'csv': return csv();
    case 'resumen': { const q = rangoReporte(); b.disabled = true; return hacer({ accion: 'enviar_resumen', desde: q.desde, hasta: q.hasta }, 'Resumen enviado a Dirección', () => { b.disabled = false; }); }
    case 'cerrar': { const q = rangoReporte(); b.disabled = true; return hacer({ accion: 'cerrar_mes', mes: q.mes }, 'Mes cerrado', () => pedir('rep', { accion: 'reporte', desde: q.desde, hasta: q.hasta })).then(() => { b.disabled = false; }); }
    case 'cerrar-alta': datos.alta = null; return pintar();
    case 'copiar-alta': {
      const t = 'Hola ' + String(datos.alta.nombre).split(' ')[0] + ', para registrar tu asistencia instala Maya Check: abre ' + location.origin + '/checar.html en tu teléfono (Safari en iPhone o Chrome en Android), agrégala a tu pantalla de inicio, ábrela desde el ícono y escribe este código: ' + datos.alta.codigo + ' (sirve una vez, vence en 72 horas).';
      return (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => aviso('Mensaje copiado', 'success'), () => window.prompt('Copia este mensaje:', t));
    }
    case 'cancelar-emp': editando = null; return pintar();
    case 'agregar-sede': { const c = $('#mc-sedes', mod); const tmp = document.createElement('div'); tmp.innerHTML = htmlSede({ radio: 50 }, $$('.mc-sede', c).length, datos.cfg && datos.cfg.miIp); c.appendChild(tmp.firstElementChild); return; }
    case 'probar': return probarAqui(b);
    case 'cero': {
      const v = ($('#mc-cero', mod) || {}).value;
      if (v !== 'BORRAR') return aviso('Escribe BORRAR (en mayúsculas) para confirmar', 'error');
      b.disabled = true;
      return hacer({ accion: 'borrar_registros', confirmar: v }, r => 'Listo: se borraron ' + r.total + ' registros de prueba. Maya Check empieza de cero.', () => { datos.hoy = null; datos.rep = null; datos.inc = null; irA('ajustes'); }).then(() => { b.disabled = false; });
    }
    case 'purgar': { const v = ($('#mc-purga', mod) || {}).value; b.disabled = true; return hacer({ accion: 'purgar_anterior', confirmar: v }, r => 'Datos del checador anterior borrados: ' + Object.values(r.borrados).reduce((a, n) => a + n, 0) + ' documentos', () => {}).then(() => { b.disabled = false; }); }
    default: return undefined;
  }
});

// Tiempo real: el tablero de hoy se refresca cada minuto mientras está a la vista
setInterval(() => { if (activo() && !document.hidden && pestana === 'hoy' && yo && (yo.encargado || yo.direccion) && !cargando && (!filtros.fecha || filtros.fecha === hoyMx())) api({ accion: 'tablero' }).then(r => { datos.hoy = r; pintar(); }).catch(() => {}); }, 60000);

let estaba = false;
new MutationObserver(() => { const a = activo(); if (a && !estaba) alAbrir(); estaba = a; }).observe(mod, { attributes: true, attributeFilter: ['class'] });
if (activo()) { estaba = true; alAbrir(); }
