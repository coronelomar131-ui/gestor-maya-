// Ficha pública de una pieza: lo que ve quien escanea el QR de la etiqueta y NO ha iniciado sesión.
// Los datos salen de /api/pieza (solo lo público); aquí no se toca Firebase. index.html llama a sinSesion() cuando
// sabe que no hay sesión. Con sesión no se hace nada: recibir.js abre la ficha de siempre.
// Se carga como script normal (no módulo) para estar listo antes de que Firebase conteste.
// Todo se pinta con textContent: ningún dato de la pieza entra como HTML.
(function () {
  const SKU = /^[A-Z]{3}-\d{5,8}$/; // MAY-00000487 y los anteriores (PUE-00001)
  let raiz = null, cuerpo = null, visor = null;
  let entro = false; // ya pidió iniciar sesión: no se le vuelve a tapar el inicio
  let tituloAntes = '';

  function el(etiqueta, clase, texto) {
    const e = document.createElement(etiqueta);
    if (clase) e.className = clase;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }
  function boton(clase, texto, alTocar) {
    const b = el('button', clase, texto);
    b.type = 'button';
    b.addEventListener('click', alTocar);
    return b;
  }

  function sinSesion() {
    if (entro || window.miPerfil) return false; // quien ya estaba dentro y salió ve el inicio de siempre
    const q = new URLSearchParams(location.search);
    if (!q.has('pieza')) return false;
    if (!raiz) mostrar(q.get('pieza') || '', q.get('k') || '');
    return true;
  }

  function mostrar(sku, id) {
    const meta = el('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    meta.id = 'fp-robots';
    document.head.appendChild(meta);
    tituloAntes = document.title;
    document.title = (SKU.test(sku) ? sku + ' · ' : '') + 'Maya Autopartes';

    raiz = el('main', 'fp');
    raiz.id = 'ficha-publica';
    const cab = el('header', 'fp-marca');
    const logo = el('img');
    logo.src = '/diseno/logo-maya.png';
    logo.alt = '';
    cab.append(logo, el('span', '', 'Maya Autopartes'));
    cuerpo = el('div', 'fp-cuerpo');
    cuerpo.setAttribute('aria-live', 'polite');
    const pie = el('footer', 'fp-pie');
    pie.appendChild(boton('fp-entrar', 'Soy del equipo: iniciar sesión', entrar));
    raiz.append(cab, cuerpo, pie);
    document.body.appendChild(raiz);

    // Si inicia sesión en otra pestaña, la app aparece: esta pantalla se quita sola
    const app = document.getElementById('app');
    if (app) {
      const ojo = new MutationObserver(() => {
        if (app.style.display && app.style.display !== 'none') { ojo.disconnect(); entro = true; quitar(); }
      });
      ojo.observe(app, { attributes: true, attributeFilter: ['style'] });
    }

    if (!id) return etiquetaAnterior(sku);
    cargar(sku, id);
  }

  function quitar() {
    cerrarVisor(false);
    if (raiz) raiz.remove();
    raiz = cuerpo = null;
    const meta = document.getElementById('fp-robots');
    if (meta) meta.remove();
    if (tituloAntes) document.title = tituloAntes;
  }

  function entrar() {
    entro = true;
    quitar();
    const login = document.getElementById('login-screen');
    if (login) login.style.display = 'flex';
    window.scrollTo(0, 0);
    const correo = document.getElementById('login-email');
    if (correo) correo.focus();
  }

  function mensaje(titulo, detalle, extra) {
    const caja = el('div', 'fp-mensaje');
    caja.append(el('h1', '', titulo), el('p', '', detalle));
    if (extra) caja.appendChild(extra);
    cuerpo.replaceChildren(caja);
  }

  // Las etiquetas de antes traen solo el SKU: con eso no se muestra nada sin sesión
  function etiquetaAnterior(sku) {
    mensaje(SKU.test(sku) ? sku : 'Etiqueta de una pieza',
      'Esta etiqueta es de las anteriores. Para ver la pieza inicia sesión, o pide que te vuelvan a imprimir la etiqueta.');
  }

  async function cargar(sku, id) {
    mensaje('Buscando la pieza…', 'Un momento.');
    const url = '/api/pieza?pieza=' + encodeURIComponent(sku) + '&k=' + encodeURIComponent(id);
    const corte = new AbortController();
    const reloj = setTimeout(() => corte.abort(), 20000);
    let estado = 0, datos = null;
    try {
      const r = await fetch(url, { signal: corte.signal, credentials: 'omit' });
      estado = r.status;
      datos = await r.json();
    } catch (e) { datos = null; }
    clearTimeout(reloj);
    if (!cuerpo) return; // ya pasó al inicio de sesión
    if (estado === 200 && datos && datos.ok && datos.pieza) return pintar(datos.pieza, url);
    if (estado === 404) return mensaje('No encontramos esta pieza', 'Revisa que hayas escaneado bien la etiqueta. Si sigue igual, pregunta en Maya Autopartes.');
    mensaje('No se pudo cargar la pieza', 'Revisa tu internet e inténtalo otra vez.', boton('fp-otra', 'Intentar otra vez', () => cargar(sku, id)));
  }

  function pintar(p, url) {
    const partes = [el('h1', 'fp-sku', p.sku)];
    if (p.descripcion) partes.push(el('p', 'fp-desc', p.descripcion));
    partes.push(el('p', 'fp-disponible ' + (p.disponible ? 'si' : 'no'), p.disponible ? 'Disponible' : 'Esta pieza ya no está disponible'));
    partes.push(galeria(p, url));

    const lista = el('dl', 'fp-datos');
    const dato = (nombre, valores) => {
      const v = [].concat(valores).filter(Boolean);
      if (!v.length) return;
      const fila = el('div');
      fila.appendChild(el('dt', '', nombre));
      v.forEach(x => fila.appendChild(el('dd', '', x)));
      lista.appendChild(fila);
    };
    dato('Pieza', p.tipo);
    const autos = (p.autos || []).map(a => [a.marca, a.modelo, a.anios].filter(Boolean).join(' '));
    dato('Le queda a', autos.length ? autos : p.compatibilidad);
    dato('Lado', p.lado);
    dato('Color', p.color);
    dato('Ubicación', p.ubicacion);
    dato('Daños o notas', p.detalle);
    if (p.estado) dato('Estado', [p.estado.nombre, p.estado.significado]);
    partes.push(lista);
    cuerpo.replaceChildren(...partes);
  }

  // ── Fotos: se deslizan con el dedo; al tocar una se ve en grande ──
  function carrusel(clase, urls, descripcion, alTocar) {
    const caja = el('div', clase);
    const pista = el('div', 'fp-pista');
    const cuenta = el('span', 'fp-cuenta');
    urls.forEach((u, i) => {
      const img = el('img');
      img.alt = 'Foto ' + (i + 1) + ' de ' + descripcion;
      if (i) img.loading = 'lazy'; // las demás se piden cuando se van a ver
      img.decoding = 'async';
      img.src = u;
      let marco;
      if (alTocar) {
        marco = boton('fp-foto', undefined, () => alTocar(i));
        marco.setAttribute('aria-label', 'Ver en grande la foto ' + (i + 1));
      } else marco = el('div', 'fp-foto');
      img.addEventListener('error', () => { marco.replaceChildren(el('span', 'fp-falla', 'No se pudo cargar esta foto')); });
      marco.appendChild(img);
      pista.appendChild(marco);
    });
    const actual = () => Math.max(0, Math.min(urls.length - 1, Math.round(pista.scrollLeft / (pista.clientWidth || 1))));
    const contar = () => { cuenta.textContent = (actual() + 1) + ' de ' + urls.length; };
    const ir = i => pista.scrollTo({ left: Math.max(0, Math.min(urls.length - 1, i)) * pista.clientWidth, behavior: 'smooth' });
    pista.addEventListener('scroll', contar, { passive: true });
    contar();
    caja.appendChild(pista);
    if (urls.length > 1) {
      const antes = boton('fp-flecha antes', '‹', () => ir(actual() - 1));
      const despues = boton('fp-flecha despues', '›', () => ir(actual() + 1));
      antes.setAttribute('aria-label', 'Foto anterior');
      despues.setAttribute('aria-label', 'Foto siguiente');
      caja.append(antes, despues, cuenta);
    }
    return { caja, pista };
  }

  function galeria(p, url) {
    const n = Math.max(0, Math.min(6, Number(p.fotos) || 0));
    if (!n) return el('p', 'fp-sin-foto', 'Esta pieza todavía no tiene fotos.');
    const urls = Array.from({ length: n }, (x, i) => url + '&foto=' + i);
    return carrusel('fp-galeria', urls, p.descripcion || p.sku, i => abrirVisor(urls, i, p)).caja;
  }

  const conTecla = e => { if (e.key === 'Escape') cerrarVisor(true); };
  const conAtras = () => cerrarVisor(false);
  function abrirVisor(urls, i, p) {
    if (visor) return;
    const c = carrusel('fp-visor', urls, p.descripcion || p.sku);
    visor = c.caja;
    visor.setAttribute('role', 'dialog');
    visor.setAttribute('aria-modal', 'true');
    visor.setAttribute('aria-label', 'Foto en grande');
    const cerrar = boton('fp-cerrar', 'Cerrar', () => cerrarVisor(true));
    visor.appendChild(cerrar);
    raiz.inert = true;
    document.body.appendChild(visor);
    c.pista.scrollLeft = i * c.pista.clientWidth;
    cerrar.focus();
    // El botón Atrás del teléfono cierra la foto, no se sale de la página
    history.pushState({ fpVisor: true }, '');
    window.addEventListener('popstate', conAtras);
    document.addEventListener('keydown', conTecla);
  }
  function cerrarVisor(regresar) {
    if (!visor) return;
    visor.remove();
    visor = null;
    if (raiz) raiz.inert = false;
    window.removeEventListener('popstate', conAtras);
    document.removeEventListener('keydown', conTecla);
    if (regresar && history.state && history.state.fpVisor) history.back();
  }

  window.mayaFichaPublica = { sinSesion };
})();
