// Buscador de publicaciones de Mercado Libre.
// Solo filtra en pantalla las publicaciones que el módulo YA tiene cargadas (las del listener en tiempo real); no lee ni escribe nada en Firebase
// ni toca la conexión con Mercado Libre. Envuelve renderProductosMLGrid: cada vez que el listener o la sincronización repintan la rejilla,
// se aplican de nuevo el texto, los filtros y el orden que ya tenía puestos la persona. La barra vive FUERA de la rejilla, así que no pierde foco ni texto.
(function () {
  'use strict';
  if (window.mlBuscador) return;

  var PASO = 50;
  var st = { q: '', est: '', exi: '', orden: '', max: PASO, items: null, indice: [], conteo: null, syncInfo: '' };
  var original = null, barra = null, cont = null, esperaInput = 0, nf = null;

  function norm(s) {
    s = String(s == null ? '' : s).toLowerCase();
    try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* navegador sin normalize */ }
    return s.replace(/\s+/g, ' ').trim();
  }
  function num(n) { try { return (nf = nf || new Intl.NumberFormat('es-MX')).format(n); } catch (e) { return String(n); } }
  function pesoOrig(p) { return p.status === 'active' ? (p.available_quantity > 0 ? 0 : 1) : (p.status === 'paused' ? 2 : 3); }
  function existencia(p) { return Number(p.available_quantity) || 0; }
  function precio(p) { return Number(p.price) || 0; }

  // Índice de texto normalizado: se construye una sola vez por cada juego de datos nuevo
  function indexar(items) {
    var c = { total: items.length, active: 0, paused: 0, cero: 0, uno: 0 };
    st.indice = items.map(function (p) {
      var q = existencia(p);
      if (p.status === 'active') c.active++; else if (p.status === 'paused') c.paused++;
      if (q <= 0) c.cero++; else if (q === 1) c.uno++;
      var pr = precio(p);
      return { p: p, t: norm(p.title), id: String(p.id || '').toLowerCase(), prn: pr, q: q, w: pesoOrig(p), tit: norm(p.title) };
    });
    st.conteo = c;
    st.items = items;
  }

  function coincide(e, toks) {
    for (var i = 0; i < toks.length; i++) {
      var k = toks[i];
      if (e.t.indexOf(k) !== -1) continue;
      // ID: solo con "MLM…" o con un número largo (6+ dígitos); así un año como 2018 no coincide con un ID que lo trae por casualidad
      if (((k.indexOf('mlm') === 0 && k.length >= 4) || /^\d{6,}$/.test(k)) && e.id.indexOf(k) !== -1) continue;
      // Precio: solo exacto ($107 o 107), nunca por el principio de la cifra
      if (/^\d+(\.\d+)?$/.test(k) && Number(k) === e.prn) continue;
      return false;
    }
    return true;
  }

  function filtrar() {
    var q = norm(st.q).replace(/[$,]/g, '');
    var toks = q ? q.split(' ') : [];
    var r = st.indice.filter(function (e) {
      if (st.est === 'active' && e.p.status !== 'active') return false;
      if (st.est === 'paused' && e.p.status !== 'paused') return false;
      if (st.exi === 'cero' && e.q > 0) return false;
      if (st.exi === 'uno' && e.q !== 1) return false;
      return !toks.length || coincide(e, toks);
    });
    var o = st.orden;
    var cmp = o === 'titulo' ? function (a, b) { return a.tit < b.tit ? -1 : a.tit > b.tit ? 1 : 0; }
      : o === 'precio-asc' ? function (a, b) { return precio(a.p) - precio(b.p); }
      : o === 'precio-desc' ? function (a, b) { return precio(b.p) - precio(a.p); }
      : o === 'stock-asc' ? function (a, b) { return a.q - b.q; }
      : o === 'stock-desc' ? function (a, b) { return b.q - a.q; }
      : function (a, b) { return a.w - b.w; };
    return r.sort(cmp); // el sort es estable: lo igual conserva el orden en que llegó
  }

  // ── Barra de búsqueda (se crea una sola vez, al llegar las primeras publicaciones) ──
  function crearBarra() {
    cont = document.getElementById('ml-productos-container');
    if (!cont || !cont.parentNode) return false;
    if (barra && barra.parentNode) return true;
    barra = document.createElement('div');
    barra.className = 'mlb';
    barra.hidden = true;
    barra.setAttribute('role', 'search');
    barra.innerHTML =
      '<div class="mlb-caja">' +
        '<input type="search" class="mlb-q" id="mlb-q" placeholder="Buscar: faro versa 2018, MLM123, precio…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="Buscar publicaciones por título, ID o precio">' +
        '<button type="button" class="mlb-x" aria-label="Borrar búsqueda" hidden>×</button>' +
      '</div>' +
      '<div class="mlb-filtros">' +
        '<div class="mlb-grupo" role="group" aria-label="Estado">' +
          '<button type="button" class="mlb-chip" data-g="est" data-v="active" aria-pressed="false">Activas <b></b></button>' +
          '<button type="button" class="mlb-chip" data-g="est" data-v="paused" aria-pressed="false">Pausadas <b></b></button>' +
        '</div>' +
        '<div class="mlb-grupo" role="group" aria-label="Existencia">' +
          '<button type="button" class="mlb-chip" data-g="exi" data-v="cero" aria-pressed="false">Sin stock <b></b></button>' +
          '<button type="button" class="mlb-chip" data-g="exi" data-v="uno" aria-pressed="false">1 pieza <b></b></button>' +
        '</div>' +
        '<label class="mlb-orden"><span>Ordenar</span><select class="mlb-sel" aria-label="Ordenar publicaciones">' +
          '<option value="">Como vienen</option><option value="titulo">Título (A a Z)</option>' +
          '<option value="precio-asc">Precio: menor a mayor</option><option value="precio-desc">Precio: mayor a menor</option>' +
          '<option value="stock-asc">Existencia: menor a mayor</option><option value="stock-desc">Existencia: mayor a menor</option>' +
        '</select></label>' +
      '</div>' +
      '<div class="mlb-fila"><span class="mlb-cuenta" role="status" aria-live="polite"></span>' +
      '<button type="button" class="mlb-limpiar" hidden>Limpiar</button></div>';
    cont.parentNode.insertBefore(barra, cont);

    var q = barra.querySelector('.mlb-q'), x = barra.querySelector('.mlb-x');
    q.value = st.q;
    q.addEventListener('input', function () {
      x.hidden = !q.value;
      clearTimeout(esperaInput);
      esperaInput = setTimeout(function () { st.q = q.value; st.max = PASO; pintar(); }, 180);
    });
    q.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      clearTimeout(esperaInput);
      st.q = q.value; st.max = PASO; pintar();
      q.blur(); // cierra el teclado del teléfono
    });
    x.addEventListener('click', function () { q.value = ''; x.hidden = true; clearTimeout(esperaInput); st.q = ''; st.max = PASO; pintar(); q.focus(); });
    barra.addEventListener('click', function (ev) {
      var chip = ev.target.closest && ev.target.closest('.mlb-chip');
      if (chip) {
        var g = chip.getAttribute('data-g'), v = chip.getAttribute('data-v');
        st[g] = st[g] === v ? '' : v; st.max = PASO; pintar();
      } else if (ev.target.closest && ev.target.closest('.mlb-limpiar')) {
        clearTimeout(esperaInput);
        st.q = ''; st.est = ''; st.exi = ''; st.orden = ''; st.max = PASO;
        q.value = ''; x.hidden = true; pintar();
      }
    });
    barra.querySelector('.mlb-sel').addEventListener('change', function (ev) { st.orden = ev.target.value; st.max = PASO; pintar(); });

    // Si otra parte de la pantalla reemplaza la rejilla (cargando, error, "conecta ML"), la barra se esconde hasta que vuelva a haber publicaciones
    if (typeof MutationObserver === 'function') {
      new MutationObserver(function () { if (barra && !cont.querySelector('.mlb-pie')) barra.hidden = true; }).observe(cont, { childList: true });
    }
    return true;
  }

  function sincronizarBarra(visibles, total) {
    var q = barra.querySelector('.mlb-q');
    if (document.activeElement !== q && q.value !== st.q) q.value = st.q;
    barra.querySelector('.mlb-x').hidden = !q.value;
    barra.querySelectorAll('.mlb-chip').forEach(function (c) {
      var g = c.getAttribute('data-g'), v = c.getAttribute('data-v');
      c.setAttribute('aria-pressed', st[g] === v ? 'true' : 'false');
      var n = st.conteo[v === 'cero' ? 'cero' : v === 'uno' ? 'uno' : v];
      c.querySelector('b').textContent = num(n || 0);
    });
    barra.querySelector('.mlb-sel').value = st.orden;
    barra.querySelector('.mlb-cuenta').textContent = num(visibles) + ' de ' + num(total) + ' publicaciones';
    barra.querySelector('.mlb-limpiar').hidden = !(st.q || st.est || st.exi || st.orden);
    barra.hidden = false;
  }

  // ── Pintar: filtra, ordena, y deja que el render original dibuje solo las primeras N tarjetas ──
  function pintar() {
    if (!st.items || !crearBarra()) return;
    var todos = filtrar();
    var total = st.items.length;
    var cuantas = Math.min(st.max, todos.length);
    sincronizarBarra(todos.length, total);
        if (!todos.length) {
      cont.innerHTML = (st.syncInfo || '') +
        '<div class="mlb-vacio mlb-pie" role="status"><b>No encontramos publicaciones con esa búsqueda.</b>' +
        '<span>Revisa que esté bien escrito, prueba con menos palabras o quita algún filtro.</span>' +
        '<button type="button" class="btn btn-secondary btn-sm mlb-limpiar2">Limpiar búsqueda</button></div>';
      cont.querySelector('.mlb-limpiar2').addEventListener('click', function () { barra.querySelector('.mlb-limpiar').click(); });
      window._mlProductosVistos = st.items;
      return;
    }
    window._mlOrdenPropio = true; // el orden ya viene puesto; el render original no lo vuelve a mover
    try { original(todos.slice(0, cuantas).map(function (e) { return e.p; }), st.syncInfo); }
    finally { window._mlOrdenPropio = false; }
    window._mlProductosVistos = st.items; // abrirSyncML busca por ID entre todas, no solo entre las visibles
    var pie = document.createElement('div');
    pie.className = 'mlb-pie';
    var t = document.createElement('span');
    t.textContent = 'Mostrando ' + num(cuantas) + ' de ' + num(todos.length);
    pie.appendChild(t);
    if (cuantas < todos.length) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-secondary mlb-mas';
      b.textContent = 'Ver ' + num(Math.min(PASO, todos.length - cuantas)) + ' más';
      b.addEventListener('click', function () { st.max += PASO; pintar(); });
      pie.appendChild(b);
    }
    cont.appendChild(pie);
  }

  function envolver() {
    var orig = window.renderProductosMLGrid;
    if (typeof orig !== 'function') return false;
    if (orig._orig) { original = orig._orig; return true; }
    original = orig;
    var nuevo = function (items, syncInfo) {
      if (!items || !items.length) { // sin publicaciones: se deja el mensaje original y se esconde la barra
        st.items = null; st.indice = [];
        if (barra) barra.hidden = true;
        return orig(items, syncInfo);
      }
      st.syncInfo = syncInfo || st.syncInfo || '';
      if (items !== st.items) indexar(items);
      pintar();
    };
    nuevo._orig = orig;
    window.renderProductosMLGrid = nuevo;
    return true;
  }

  window.mlBuscador = { estado: st, normalizar: norm };
  var intentos = 0;
  (function intentar() { if (!envolver() && intentos++ < 40) setTimeout(intentar, 500); })();
})();
