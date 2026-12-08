// Cargando: esqueletos, botones ocupados y avisos de trabajo. Se carga sin frenar el arranque (defer) y casi no hace nada hasta que hay algo por cargar.
// Regla de oro: "cargando" y "vacío" son cosas distintas. Una lista solo dice "no hay nada" cuando su colección ya mandó su primera respuesta.
(function () {
  'use strict';
  if (window.mayaCarga) return;

  // ── 1. ¿Ya llegó la primera respuesta de cada colección? ──
  var esperando = {};
  ['ventas', 'productos', 'clientes', 'cotizaciones', 'proveedores', 'notasEntrega', 'entregas', 'visitasTalleres', 'usuarios']
    .forEach(function (c) { esperando[c] = true; });
  function pendiente() {
    for (var i = 0; i < arguments.length; i++) if (esperando[arguments[i]]) return true;
    return false;
  }
  function marcar(col) {
    if (!esperando[col]) return;
    delete esperando[col];
    try { document.dispatchEvent(new CustomEvent('maya:carga', { detail: col })); } catch (e) { /* sin eventos personalizados */ }
  }

  // ── 2. Esqueletos (HTML con la forma de lo que viene) ──
  var SR = '<span class="mk-sr">Cargando…</span>';
  function barras(n) { var s = ''; for (var i = 0; i < n; i++) s += '<i></i>'; return s; }
  function repetir(n, f) { var s = ''; for (var i = 0; i < n; i++) s += f(i); return s; }
  function html(tipo, n) {
    n = n || 4;
    switch (tipo) {
      case 'filas': return repetir(n, function (i) { return '<div class="mk-sk mk-item" aria-hidden="true">' + barras(2) + '</div>'; }) + SR;
      case 'lista': return '<div class="mk-lista">' + repetir(n, function () { return '<div class="mk-sk mk-item" aria-hidden="true">' + barras(2) + '</div>'; }) + '</div>' + SR;
      case 'tarjetas': return '<div class="mk-tarjetas">' + repetir(n, function () { return '<div class="mk-sk mk-tarjeta" aria-hidden="true"><div class="mk-foto"></div>' + barras(2) + '</div>'; }) + '</div>' + SR;
      case 'checador': return '<div class="mk-sk mk-checa" aria-hidden="true"><i></i><i class="mk-reloj"></i><i class="mk-gran"></i><i></i></div>' + SR;
      case 'texto': return '<div class="mk-sk" aria-hidden="true" style="display:grid;gap:10px;padding:6px 0">' + barras(3) + '</div>' + SR;
      default: return '<div class="mk-sk mk-item" aria-hidden="true">' + barras(3) + '</div>' + SR;
    }
  }
  function filasTabla(cols, n) {
    cols = Math.max(1, cols | 0); n = n || 5;
    return repetir(n, function (i) {
      return '<tr class="m-esq mk-sk mk-fila"><td colspan="' + cols + '">' + (i === 0 ? SR : '') + '<div class="mk-cols" style="--n:' + cols + '" aria-hidden="true">' + barras(cols) + '</div></td></tr>';
    });
  }

  // ── 3. Poner / quitar esqueletos y detectar cuándo llega lo real ──
  var vigilados = typeof WeakMap === 'function' ? new WeakMap() : null;
  var visor = null;
  function mirar(el) {
    if (typeof IntersectionObserver !== 'function') return;
    if (!visor) visor = new IntersectionObserver(function (lista) {
      lista.forEach(function (e) {
        if (!e.isIntersecting) return;
        var v = vigilados && vigilados.get(e.target);
        visor.unobserve(e.target);
        if (v && !v.reloj) v.reloj = setTimeout(function () { lento(e.target); }, 25000);
      });
    });
    visor.observe(el);
  }
  function hayEsqueleto(el) { return !!el.querySelector('.mk-sk, .mk-lento'); }
  function terminar(el, v) {
    if (v.obs) v.obs.disconnect();
    clearTimeout(v.reloj);
    if (vigilados) vigilados.delete(el);
    if (visor) visor.unobserve(el);
    el.removeAttribute('aria-busy');
    if (el.classList.contains('mk-pend')) el.classList.remove('mk-pend');
    else if (!window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.classList.add('mk-entra');
      var quitar = function () { el.classList.remove('mk-entra'); };
      el.addEventListener('animationend', quitar, { once: true });
      setTimeout(quitar, 400);
    }
  }
  function vigilar(el, texto) {
    if (!vigilados) return;
    var viejo = vigilados.get(el);
    if (viejo) { if (viejo.obs) viejo.obs.disconnect(); clearTimeout(viejo.reloj); }
    var v = { obs: null, reloj: 0 };
    vigilados.set(el, v);
    el.setAttribute('aria-busy', 'true');
    if (typeof MutationObserver === 'function') {
      v.obs = new MutationObserver(function () {
        if (texto ? true : !hayEsqueleto(el)) terminar(el, v);
      });
      v.obs.observe(el, texto ? { childList: true, characterData: true, subtree: true } : { childList: true });
    }
    mirar(el);
  }
  // Tarda demasiado: se deja de animar y se dice la verdad (sin inventar que no hay datos)
  function lento(el) {
    var v = vigilados && vigilados.get(el);
    if (!v) return;
    if (el.classList.contains('mk-pend')) { if (v.obs) v.obs.disconnect(); el.textContent = '—'; terminar(el, v); return; }
    if (!hayEsqueleto(el)) return;
    var msg = 'Está tardando más de lo normal. Revisa tu internet; se llenará solo cuando llegue.';
    if (v.obs) v.obs.disconnect();
    if (el.tagName === 'TBODY') {
      var cols = (el.querySelector('td[colspan]') || { colSpan: 1 }).colSpan;
      el.innerHTML = '<tr class="m-esq mk-lento"><td colspan="' + cols + '" role="status">' + msg + '</td></tr>';
    } else {
      el.innerHTML = '<p class="mk-aviso mk-lento" role="status">' + msg + '</p>';
    }
    if (v.obs) v.obs.observe(el, { childList: true });
  }
  function poner(el, tipo, n) {
    if (!el) return el;
    if (!hayEsqueleto(el) && el.innerHTML.trim()) el._mkVacio = el.innerHTML;
    el.innerHTML = html(tipo, n);
    vigilar(el, false);
    return el;
  }
  function ponerTabla(tb, cols, n) {
    if (!tb) return tb;
    if (!hayEsqueleto(tb) && tb.innerHTML.trim() && !tb._mkVacio) tb._mkVacio = tb.innerHTML;
    tb.innerHTML = filasTabla(cols || (tb.closest('table') ? tb.closest('table').querySelectorAll('thead th').length : 5), n);
    vigilar(tb, false);
    return tb;
  }
  // Una cifra de resumen que todavía no llegó (en vez de un "0" falso)
  function pendienteTexto(el) {
    if (!el || el.classList.contains('mk-pend')) return;
    el.classList.add('mk-pend');
    vigilar(el, true);
  }

  // Terminó y de verdad no hay nada: se vuelve al aviso de "vacío" que la pantalla traía (o uno genérico)
  function sinDatos(el, htmlVacio) {
    if (!el) return;
    var v = vigilados && vigilados.get(el);
    if (!hayEsqueleto(el) && !v) return;
    if (v && v.obs) v.obs.disconnect();
    el.innerHTML = htmlVacio || el._mkVacio || vacio('Todavía no hay nada aquí');
    if (v) terminar(el, v);
  }
  // No se pudo cargar: se dice (en vez de dejar el esqueleto girando o un "vacío" falso)
  function fallo(el, msg) {
    if (!el) return;
    var v = vigilados && vigilados.get(el);
    if (v && v.obs) v.obs.disconnect();
    msg = msg || 'No se pudo cargar. Revisa tu internet e inténtalo otra vez.';
    if (el.tagName === 'TBODY') {
      var td = el.querySelector('td[colspan]');
      el.innerHTML = '<tr class="m-esq mk-lento"><td colspan="' + (td ? td.colSpan : (el.closest('table') ? el.closest('table').querySelectorAll('thead th').length : 1) || 1) + '" role="alert">' + msg + '</td></tr>';
    } else el.innerHTML = '<p class="mk-aviso mk-lento" role="alert">' + msg + '</p>';
    if (v) terminar(el, v);
  }
  // Quita la animación de una cifra sin escribirle nada (cuando la carga falló)
  function liberar(el) {
    if (!el) return;
    var v = vigilados && vigilados.get(el);
    if (v) { if (v.obs) v.obs.disconnect(); terminar(el, v); }
    el.classList.remove('mk-pend');
  }

  // ── 4. Vacío claro ──
  function vacio(titulo, detalle, icono) {
    return '<div class="mk-vacio empty-state">' + (icono ? '<div class="empty-icon">' + icono + '</div>' : '') + '<b class="empty-title">' + titulo + '</b>' + (detalle ? '<span class="empty-desc">' + detalle + '</span>' : '') + '</div>';
  }

  // ── 5. Botones ocupados y aviso discreto de trabajos largos ──
  function ocupar(btn) {
    if (!btn || btn.classList.contains('mk-ocupado')) return function () {};
    btn.classList.add('mk-ocupado');
    btn.setAttribute('aria-busy', 'true');
    return function () { btn.classList.remove('mk-ocupado'); btn.removeAttribute('aria-busy'); };
  }
  // Un toque más sobre un botón que ya está trabajando no hace nada (ni con el teclado)
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('.mk-ocupado');
    if (b) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // Mantiene un botón girando mientras dura una promesa (para cosas que no pasan por las funciones envueltas)
  function con(btn, promesa) {
    var libre = ocupar(btn);
    var listo = function () { libre(); };
    if (promesa && typeof promesa.then === 'function') promesa.then(listo, listo); else listo();
    return promesa;
  }

  var activos = [], aviso = null, vivo = null, espera = 0;
  function pintarAviso() {
    if (!aviso) {
      aviso = document.createElement('div'); aviso.id = 'mk-trabajo'; aviso.setAttribute('aria-hidden', 'true');
      vivo = document.createElement('div'); vivo.className = 'mk-sr'; vivo.setAttribute('role', 'status'); vivo.setAttribute('aria-live', 'polite');
      document.body.appendChild(aviso); document.body.appendChild(vivo);
    }
    var t = activos.length ? activos[activos.length - 1].texto : '';
    aviso.textContent = t;
    aviso.classList.toggle('ver', !!t);
    vivo.textContent = t;
  }
  // Se muestra solo si tarda más de 0.3 s (lo rápido no parpadea). Devuelve la función que lo quita.
  function trabajando(texto) {
    var item = { texto: texto || 'Trabajando…' };
    activos.push(item);
    var pronto = setTimeout(pintarAviso, 300);
    return function () {
      clearTimeout(pronto);
      var i = activos.indexOf(item);
      if (i >= 0) activos.splice(i, 1);
      if (aviso) pintarAviso();
    };
  }
  // Envuelve una función global que devuelve promesa (PDF, Excel, subidas): botón girando y aviso mientras dura
  function envolver(nombre, texto) {
    var o = window[nombre];
    if (typeof o !== 'function' || o.mkEnvuelta) return false;
    var w = function () {
      var ev = window.event, btn = ev && ev.target && ev.target.closest ? ev.target.closest('button') : null;
      var fin = trabajando(texto), libre = ocupar(btn), hecho = false;
      var listo = function () { if (!hecho) { hecho = true; fin(); libre(); } };
      var r;
      try { r = o.apply(this, arguments); } catch (e) { listo(); throw e; }
      if (r && typeof r.then === 'function') r.then(listo, listo); else listo();
      return r;
    };
    w.mkEnvuelta = true;
    window[nombre] = w;
    return true;
  }

  // Respuestas que llegaron antes de que este archivo cargara
  if (window.__mkYa) Object.keys(window.__mkYa).forEach(function (c) { delete esperando[c]; });

  window.mayaCarga = { pendiente: pendiente, marcar: marcar, html: html, poner: poner, ponerTabla: ponerTabla, pendienteTexto: pendienteTexto,
    vacio: vacio, sinDatos: sinDatos, fallo: fallo, liberar: liberar, con: con, ocupar: ocupar, trabajando: trabajando, envolver: envolver };

  // ── 6. Lo que ya está en la página al abrir ──
  function arrancar() {
    // Si ya llegó alguna respuesta, esas pantallas ya se pintaron de verdad: no se les pone esqueleto encima
    if (window.__mkYa && Object.keys(window.__mkYa).length) return;
    // Tablas que llegan solas: el renglón fijo de "sin datos" se cambia por esqueletos con las mismas columnas
    ['ventas-body', 'notasfacturas-body', 'inv-body', 'compras-body', 'cli-body', 'cot-body', 'notas-cot-body', 'prov-body', 'ne-body',
      'vt-body', 'ent-body', 'users-body', 'prestamos-body', 'pagos-body', 'envios-tabla'].forEach(function (id) {
      var tb = document.getElementById(id);
      if (!tb || tb.querySelector('.mk-sk')) return;
      var celdas = tb.querySelectorAll(':scope > tr');
      var td = celdas.length === 1 ? celdas[0].querySelector('td[colspan]') : null;
      if (!td) return;
      ponerTabla(tb, td.colSpan, 5);
    });
    ['dash-ventas-list', 'dash-entregas-list'].forEach(function (id) {
      var d = document.getElementById(id);
      if (d && (d.querySelector('.empty-state') || d.querySelector('.m-esq'))) poner(d, 'lista', 3);
    });
    ['dash-ventas', 'dash-productos', 'dash-clientes', 'dash-entregas'].forEach(function (id) { pendienteTexto(document.getElementById(id)); });
    var ml = document.getElementById('ml-productos-container');
    if (ml && /Cargando productos/.test(ml.textContent) && !ml.querySelector('.mk-sk')) poner(ml, 'tarjetas', 4);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arrancar); else arrancar();

  // PDF, Excel y subidas que ya existen y devuelven promesa: botón girando y aviso discreto
  var ENVOLVER = {
    exportarVisitasTalleresExcel: 'Preparando el Excel…', exportarVendedorExcel: 'Preparando el Excel…', exportClientesExcel: 'Preparando el Excel…',
    descargarHistorialNE: 'Preparando el Excel…', descargarNotaPorId: 'Preparando el PDF…', descargarNota: 'Preparando el PDF…', subirFactura: 'Subiendo la factura…'
  };
  function envolverTodas(intentos) {
    var faltan = 0;
    Object.keys(ENVOLVER).forEach(function (n) { if (typeof window[n] !== 'function') faltan++; else envolver(n, ENVOLVER[n]); });
    if (faltan && intentos < 20) setTimeout(function () { envolverTodas(intentos + 1); }, 1500);
  }
  window.addEventListener('load', function () { setTimeout(function () { envolverTodas(0); }, 2500); });
})();
