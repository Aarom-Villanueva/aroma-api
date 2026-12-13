// API de perfumes para Aroma. Datos en memoria (JSON) -> sin base de datos que configurar.
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const perfumes = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/perfumes.json'), 'utf8'));
const contenido = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/contenido.json'), 'utf8'));
const museos = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/museos.json'), 'utf8'));
const resenasPorPerfume = {};   // id -> [{...}]
const pedidos = [];             // en memoria (se reinicia al dormir el servidor)
let contadorPedidos = 21000;

const app = express();
app.use(cors());
app.use(express.json());
app.use('/img', express.static(path.join(__dirname, '../public/img'), { maxAge: '7d' }));

// ---------- utilidades ----------
const norm = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const precioFinal = (p, precio) => p.descuento > 0 ? Math.round(precio * (100 - p.descuento) / 100) : precio;
const baseUrl = (req) => `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;

function vista(p, req) {
  const principal = p.presentaciones.find((x) => x.ml === p.mlPrincipal) || p.presentaciones[0];
  const existeFoto = p.imagen && fs.existsSync(path.join(__dirname, '../public/img', `${p.imagen}.jpg`));
  return {
    ...p,
    presentaciones: p.presentaciones.map((x) => ({ ...x, precioFinal: precioFinal(p, x.precio) })),
    precio: precioFinal(p, principal.precio),
    precioLista: principal.precio,
    tieneDescuento: p.descuento > 0,
    imagenUrl: existeFoto ? `${baseUrl(req)}/img/${p.imagen}.jpg` : null
  };
}
const buscar = (id) => perfumes.find((p) => p.id === id);
const error = (res, code, msg) => res.status(code).json({ error: msg });

// ---------- raíz y salud ----------
app.get('/', (req, res) => res.json({
  api: 'Aroma API', version: '1.0.0', perfumes: perfumes.length,
  endpoints: [
    'GET  /api/salud', 'GET  /api/perfumes?q=&familia=&genero=&marca=&nicho=&oferta=&disponible=&ml=&min=&max=&orden=&pagina=&limite=',
    'GET  /api/perfumes/:id', 'GET  /api/perfumes/:id/similares', 'GET  /api/perfumes/:id/resenas', 'POST /api/perfumes/:id/resenas',
    'GET  /api/destacados', 'GET  /api/marcas', 'GET  /api/familias', 'GET  /api/banners', 'GET  /api/avisos', 'GET  /api/sugerencias',
    'GET  /api/museos?categoria=&q=', 'GET  /api/museos/:id',
    'POST /api/cupones/validar', 'POST /api/pedidos', 'GET  /api/pedidos?correo=', 'GET  /api/pedidos/:id'
  ]
}));
app.get('/api/salud', (req, res) => res.json({ ok: true, hora: new Date().toISOString() }));

// ---------- catálogo ----------
const ORDENES = {
  relevancia: (a, b) => b.calificacion * Math.log(b.resenas + 1) - a.calificacion * Math.log(a.resenas + 1),
  novedades: (a, b) => Number(b.esNovedad) - Number(a.esNovedad) || b.ventas - a.ventas,
  'precio-menor': (a, b) => precioDe(a) - precioDe(b),
  'precio-mayor': (a, b) => precioDe(b) - precioDe(a),
  'mas-vendidos': (a, b) => b.ventas - a.ventas,
  calificacion: (a, b) => b.calificacion - a.calificacion
};
function precioDe(p) {
  const pr = p.presentaciones.find((x) => x.ml === p.mlPrincipal) || p.presentaciones[0];
  return precioFinal(p, pr.precio);
}

app.get('/api/perfumes', (req, res) => {
  const { q, familia, genero, marca, nicho, oferta, disponible, ml, min, max, orden = 'relevancia' } = req.query;
  if (!ORDENES[orden]) return error(res, 400, `orden inválido. Usa: ${Object.keys(ORDENES).join(', ')}`);
  const pagina = Math.max(parseInt(req.query.pagina) || 1, 1);
  const limite = Math.min(Math.max(parseInt(req.query.limite) || 20, 1), 50);

  let lista = perfumes.filter((p) => {
    if (q) {
      const texto = norm(`${p.marca} ${p.nombre} ${p.acorde} ${p.familia} ${p.genero} ${p.notaSalida} ${p.notaCorazon} ${p.notaFondo}`);
      if (!norm(q).split(/\s+/).every((t) => texto.includes(t))) return false;
    }
    if (familia && !String(familia).split(',').map(norm).includes(norm(p.familia))) return false;
    if (genero && norm(genero) !== norm(p.genero)) return false;
    if (marca && norm(marca) !== norm(p.marca)) return false;
    if (nicho !== undefined && (nicho === 'true') !== p.esNicho) return false;
    if (oferta === 'true' && p.descuento === 0) return false;
    if (disponible !== undefined && (disponible === 'true') !== p.disponible) return false;
    if (ml && !p.presentaciones.some((x) => x.ml === Number(ml))) return false;
    const precio = precioDe(p);
    if (min && precio < Number(min)) return false;
    if (max && precio > Number(max)) return false;
    return true;
  });
  lista = lista.sort(ORDENES[orden]);
  const total = lista.length;
  const items = lista.slice((pagina - 1) * limite, pagina * limite).map((p) => vista(p, req));
  res.json({ total, pagina, limite, paginas: Math.max(Math.ceil(total / limite), 1), perfumes: items });
});

app.get('/api/perfumes/:id', (req, res) => {
  const p = buscar(req.params.id);
  return p ? res.json(vista(p, req)) : error(res, 404, 'Perfume no encontrado');
});

// Recomendaciones: misma familia / marca / género, ordenadas por afinidad.
app.get('/api/perfumes/:id/similares', (req, res) => {
  const base = buscar(req.params.id);
  if (!base) return error(res, 404, 'Perfume no encontrado');
  const puntaje = (p) => (p.familia === base.familia ? 3 : 0) + (p.genero === base.genero ? 2 : 0) + (p.marca === base.marca ? 1 : 0) + (p.esNicho === base.esNicho ? 1 : 0);
  const similares = perfumes.filter((p) => p.id !== base.id).map((p) => ({ p, s: puntaje(p) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s || b.p.ventas - a.p.ventas).slice(0, 4).map((x) => vista(x.p, req));
  res.json({ perfumeId: base.id, total: similares.length, perfumes: similares });
});

// ---------- reseñas ----------
app.get('/api/perfumes/:id/resenas', (req, res) => {
  const p = buscar(req.params.id);
  if (!p) return error(res, 404, 'Perfume no encontrado');
  const lista = resenasPorPerfume[p.id] || [];
  res.json({ perfumeId: p.id, calificacion: p.calificacion, total: p.resenas, resenas: lista });
});
app.post('/api/perfumes/:id/resenas', (req, res) => {
  const p = buscar(req.params.id);
  if (!p) return error(res, 404, 'Perfume no encontrado');
  const { nombre, calificacion, comentario } = req.body || {};
  const nota = Number(calificacion);
  if (!nombre || !Number.isInteger(nota) || nota < 1 || nota > 5) return error(res, 400, 'Envía nombre y calificacion (entero de 1 a 5)');
  const resena = { id: Date.now().toString(36), nombre: String(nombre).slice(0, 40), calificacion: nota, comentario: String(comentario || '').slice(0, 300), fecha: new Date().toISOString() };
  (resenasPorPerfume[p.id] ||= []).unshift(resena);
  p.calificacion = Math.round(((p.calificacion * p.resenas + nota) / (p.resenas + 1)) * 10) / 10;
  p.resenas += 1;
  res.status(201).json({ resena, calificacion: p.calificacion, total: p.resenas });
});

// ---------- contenido de la tienda ----------
app.get('/api/destacados', (req, res) => {
  const top = (arr) => arr.slice(0, 6).map((p) => vista(p, req));
  res.json({
    novedades: top(perfumes.filter((p) => p.esNovedad)),
    masVendidos: top([...perfumes].sort(ORDENES['mas-vendidos'])),
    ofertas: top(perfumes.filter((p) => p.descuento > 0).sort((a, b) => b.descuento - a.descuento)),
    mejorCalificados: top([...perfumes].sort(ORDENES.calificacion))
  });
});
app.get('/api/marcas', (req, res) => {
  const mapa = {};
  perfumes.forEach((p) => { (mapa[p.marca] ||= { nombre: p.marca, cantidad: 0, imagen: p.imagen, ventas: 0 }); mapa[p.marca].cantidad++; mapa[p.marca].ventas += p.ventas; if (!mapa[p.marca].imagen) mapa[p.marca].imagen = p.imagen; });
  res.json(Object.values(mapa).sort((a, b) => b.ventas - a.ventas).map(({ ventas, ...m }) => ({ ...m, imagenUrl: m.imagen ? `${baseUrl(req)}/img/${m.imagen}.jpg` : null })));
});
app.get('/api/familias', (req, res) => {
  const mapa = {};
  perfumes.forEach((p) => { mapa[p.familia] = (mapa[p.familia] || 0) + 1; });
  res.json(Object.entries(mapa).map(([nombre, cantidad]) => ({ nombre, cantidad })));
});
app.get('/api/banners', (req, res) => res.json(contenido.banners.map((b) => ({ ...b, imagenUrl: `${baseUrl(req)}/img/${b.imagen}.jpg` }))));
app.get('/api/avisos', (req, res) => res.json(contenido.avisos));
app.get('/api/sugerencias', (req, res) => res.json(contenido.sugerencias));

// ---------- cupones y pedidos ----------
function aplicarCupon(codigo, subtotal) {
  if (!codigo) return { descuento: 0, cupon: null };
  const c = contenido.cupones[String(codigo).toUpperCase()];
  if (!c) return { error: 'Cupón inválido' };
  const descuento = c.tipo === 'porcentaje' ? Math.round(subtotal * c.valor / 100) : Math.min(c.valor, subtotal);
  return { descuento, cupon: { codigo: String(codigo).toUpperCase(), descripcion: c.descripcion } };
}
app.post('/api/cupones/validar', (req, res) => {
  const { codigo, subtotal = 0 } = req.body || {};
  const r = aplicarCupon(codigo, Number(subtotal));
  if (r.error || !r.cupon) return error(res, 404, 'Cupón inválido');
  res.json({ valido: true, ...r });
});

const ENVIOS = { estandar: { nombre: 'Estándar', costo: 99, gratisDesde: 2500, dias: 3 }, express: { nombre: 'Express', costo: 199, gratisDesde: null, dias: 1 } };
const hitosIniciales = () => ([
  { titulo: 'Pedido confirmado', nota: 'Pago pendiente de verificación', estado: 'actual' },
  { titulo: 'Preparado en atelier', nota: 'Empaque de regalo Aroma', estado: 'pendiente' },
  { titulo: 'Enviado', nota: 'Centro de distribución', estado: 'pendiente' },
  { titulo: 'En reparto', nota: 'Mensajería Aroma', estado: 'pendiente' },
  { titulo: 'Entregado', nota: '—', estado: 'pendiente' }
]);

app.post('/api/pedidos', (req, res) => {
  const { items, cupon, correo, metodoEntrega = 'estandar' } = req.body || {};
  if (!correo || !/^\S+@\S+\.\S+$/.test(correo)) return error(res, 400, 'Envía un correo válido');
  if (!Array.isArray(items) || items.length === 0) return error(res, 400, 'items debe ser un arreglo con al menos un producto');
  const envio = ENVIOS[metodoEntrega];
  if (!envio) return error(res, 400, `metodoEntrega inválido. Usa: ${Object.keys(ENVIOS).join(', ')}`);

  const lineas = [];
  for (const it of items) {
    const p = buscar(it.perfumeId);
    const cantidad = Number(it.cantidad);
    if (!p) return error(res, 404, `Perfume no encontrado: ${it.perfumeId}`);
    if (!Number.isInteger(cantidad) || cantidad < 1) return error(res, 400, 'cantidad debe ser un entero mayor a 0');
    const pres = p.presentaciones.find((x) => x.ml === Number(it.ml));
    if (!pres) return error(res, 400, `${p.nombre} no existe en ${it.ml} ml`);
    if (!p.disponible || p.stock < cantidad) return error(res, 409, `Sin stock suficiente de ${p.nombre} (quedan ${p.stock})`);
    const unitario = precioFinal(p, pres.precio);
    lineas.push({ p, perfumeId: p.id, nombre: `${p.marca} ${p.nombre}`, ml: pres.ml, cantidad, precioUnitario: unitario, importe: unitario * cantidad });
  }
  const subtotal = lineas.reduce((s, l) => s + l.importe, 0);
  const c = aplicarCupon(cupon, subtotal);
  if (c.error) return error(res, 400, c.error);
  const costoEnvio = envio.gratisDesde && subtotal - c.descuento >= envio.gratisDesde ? 0 : envio.costo;
  const total = subtotal - c.descuento + costoEnvio;

  lineas.forEach((l) => { l.p.stock -= l.cantidad; l.p.ventas += l.cantidad; if (l.p.stock === 0) l.p.disponible = false; });
  const entrega = new Date(Date.now() + envio.dias * 86400000);
  const pedido = {
    id: `AR-${++contadorPedidos}`, correo, fecha: new Date().toISOString(), estado: 'En curso',
    items: lineas.map(({ p, ...l }) => l), subtotal, descuento: c.descuento, cupon: c.cupon,
    envio: { metodo: envio.nombre, costo: costoEnvio, entregaEstimada: entrega.toISOString().slice(0, 10) },
    total, hitos: hitosIniciales()
  };
  pedidos.unshift(pedido);
  res.status(201).json(pedido);
});

app.get('/api/pedidos', (req, res) => {
  const { correo } = req.query;
  if (!correo) return error(res, 400, 'Envía ?correo=');
  const lista = pedidos.filter((p) => p.correo.toLowerCase() === String(correo).toLowerCase());
  res.json({ total: lista.length, pedidos: lista });
});
app.get('/api/pedidos/:id', (req, res) => {
  const p = pedidos.find((x) => x.id === req.params.id);
  return p ? res.json(p) : error(res, 404, 'Pedido no encontrado');
});

// ---------- museos (app Museos de Lima) ----------
// Devuelve un arreglo JSON simple: [ { id, nombre, distrito, ... } ]
app.get('/api/museos', (req, res) => {
  const { categoria, q } = req.query;
  const lista = museos.filter((m) => {
    if (categoria && norm(categoria) !== norm(m.categoria)) return false;
    if (q && !norm(`${m.nombre} ${m.distrito} ${m.categoria}`).includes(norm(q))) return false;
    return true;
  });
  res.json(lista);
});
app.get('/api/museos/:id', (req, res) => {
  const m = museos.find((x) => String(x.id) === req.params.id);
  return m ? res.json(m) : error(res, 404, 'Museo no encontrado');
});

app.use((req, res) => error(res, 404, 'Ruta no encontrada'));

const PORT = process.env.PORT || 3000;
if (require.main === module) app.listen(PORT, () => console.log(`Aroma API en puerto ${PORT}`));
module.exports = app;
