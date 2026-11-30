// Lectura de las publicaciones propias (activas y pausadas).
// Documentación oficial "Ítems y Búsquedas" (act. 10/09/2026): el detalle por lotes es /items/bulk?ids= (hasta 20;
// "code" pasa a "status_code" y cada elemento trae "id"), y para más de 1,000 se usa search_type=scan sin offset.
// Se aceptan las dos formas de respuesta y, si el nuevo falla, se intenta el anterior. Si algo no llega completo se
// avisa con incompleta = true y la pantalla no borra nada.
const ml = require('./mltoken');

const PARALELO = 5;
const PLAZO = 45000; // la función de Vercel tiene 60 s

async function enParalelo(lista, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(PARALELO, lista.length) }, async () => {
    while (i < lista.length) await fn(lista[i++]);
  }));
}

// Respuesta de cualquiera de los dos formatos -> Map id -> publicación (solo las que llegaron bien)
function leerLote(respuesta) {
  const lista = Array.isArray(respuesta) ? respuesta : (respuesta && (respuesta.results || respuesta.items)) || [];
  const bien = new Map();
  for (const e of lista) {
    if (!e) continue;
    const cuerpo = e.body || (e.title !== undefined ? e : null);
    const codigo = e.status_code !== undefined ? e.status_code : e.code;
    if (!cuerpo || (codigo !== undefined && Number(codigo) !== 200)) continue;
    const id = cuerpo.id || e.id;
    // Sin existencia no sirve: la pantalla la guardaría en cero
    if (id && cuerpo.title !== undefined && cuerpo.available_quantity !== undefined) bien.set(String(id), Object.assign({}, cuerpo, { id: String(id) }));
  }
  return bien;
}

// Detalle de hasta 20 publicaciones; lo que no llega queda como faltante. La lista ya se leyó con este token, así que
// un 401 aquí es de la consulta: no se renueva (serían decenas de renovaciones) y se intenta la forma anterior.
async function detalle(ids, sesion, limite) {
  const bien = new Map();
  for (const ruta of ['/items/bulk?ids=', '/items?ids=']) {
    const faltan = ids.filter(id => !bien.has(id));
    if (!faltan.length) break;
    try {
      leerLote(await ml.pedir(ruta + faltan.map(encodeURIComponent).join(','), sesion, { limite, renovar: false })).forEach((v, k) => bien.set(k, v));
    } catch (e) {
      console.error('ML detalle:', e.message);
    }
  }
  return bien;
}

// Los IDs de un estado. Regresa false si no se pudo leer la lista entera.
async function listar(estado, sesion, limite, ids, motivos) {
  const base = '/users/' + sesion.mlUserId + '/items/search?status=' + estado + '&limit=100';
  const mios = new Set();
  const sumar = r => (r.results || []).forEach(id => { mios.add(id); ids.add(id); });
  const falla = (e, que) => { if (e.reconectar) throw e; console.error('ML ' + que + ':', e.message); motivos.push(que + ' (' + estado + ')'); };
  // Si falla la primera consulta no hay nada que entregar: sube el error
  const primera = await ml.pedir(base + '&offset=0', sesion, { limite });
  const total = Number(primera.paging && primera.paging.total) || 0;
  sumar(primera);
  if (!primera.paging || primera.paging.total === undefined) motivos.push('Mercado Libre no dijo cuántas son (' + estado + ')');
  if (total > 1000) {
    try {
      // Se recorre hasta que ML diga que ya no hay más (si ignorara el filtro de estado, vendrían más que "total")
      let scroll = '', fin = false;
      for (let i = 0; i < 500 && !fin; i++) {
        const r = await ml.pedir(base + '&search_type=scan' + (scroll ? '&scroll_id=' + encodeURIComponent(scroll) : ''), sesion, { limite });
        sumar(r);
        scroll = r.scroll_id;
        fin = !scroll || !r.results || !r.results.length;
      }
      if (!fin) motivos.push('la lista larga no terminó (' + estado + ')');
    } catch (e) {
      falla(e, 'no se pudo recorrer la lista larga');
      // Respaldo: por lo menos las primeras 1,000
      await enParalelo([100, 200, 300, 400, 500, 600, 700, 800, 900], async o => {
        try { sumar(await ml.pedir(base + '&offset=' + o, sesion, { limite })); } catch (x) { falla(x, 'faltó una página'); }
      });
    }
  } else {
    const resto = [];
    for (let o = 100; o < total; o += 100) resto.push(o);
    await enParalelo(resto, async o => {
      try { sumar(await ml.pedir(base + '&offset=' + o, sesion, { limite })); } catch (e) { falla(e, 'faltó una página'); }
    });
  }
  if (mios.size < total) motivos.push('llegaron ' + mios.size + ' de ' + total + ' (' + estado + ')');
}

async function leerInventario(sesion, { plazo = PLAZO } = {}) {
  const limite = Date.now() + plazo;
  const ids = new Set(), motivos = [], porId = new Map();
  for (const estado of ['active', 'paused']) {
    try {
      await listar(estado, sesion, limite, ids, motivos);
    } catch (e) {
      if (e.reconectar || !ids.size) throw e;
      console.error('ML lista ' + estado + ':', e.message);
      motivos.push('no llegó la lista de ' + estado);
    }
  }
  const lotes = [], todos = [...ids];
  for (let i = 0; i < todos.length; i += 20) lotes.push(todos.slice(i, i + 20));
  await enParalelo(lotes, async lote => {
    if (Date.now() >= limite - 200) return;
    (await detalle(lote, sesion, limite)).forEach((v, k) => porId.set(k, v));
  });
  const sinDetalle = todos.filter(id => !porId.has(id)).length;
  if (sinDetalle) motivos.push(sinDetalle + ' publicaciones sin detalle');
  const items = todos.map(id => porId.get(id)).filter(Boolean);
  return { crudos: items, esperados: todos.length, incompleta: motivos.length > 0, motivos };
}

const resumir = item => ({
  id: item.id,
  title: item.title,
  price: item.price,
  available_quantity: item.available_quantity,
  status: item.status,
  thumbnail: item.thumbnail,
  permalink: item.permalink,
  category_id: item.category_id,
  category: item.category_id || 'Sin categoría',
  condition: item.condition,
  sold_quantity: item.sold_quantity
});

module.exports = { leerInventario, leerLote, detalle, resumir };
