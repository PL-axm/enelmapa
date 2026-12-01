const express = require('express');
const authRequired = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');
const { createLoginLimiter } = require('../middleware/rateLimit');
const { regenerarSesion, destruirSesion } = require('../middleware/sesion');
const jsonInline = require('../services/jsonInline');
const tema = require('../theme');
const promos = require('../services/promos');
const estadisticas = require('../services/estadisticas');

// Cada handler es leer la sesión, llamar a un repo o servicio, y renderizar.
// Ni SQL ni bcrypt ni generación de QR: eso vive en repositories/ y services/.
function createAdminRouter({ repos, services, config }) {
  const router = express.Router();

  const loginLimiter = createLoginLimiter({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.loginMax,
    mensaje: 'Demasiados intentos de inicio de sesión. Espera unos minutos.'
  });

  router.get('/login', (req, res) => {
    res.render('admin/login', { error: null });
  });

  router.post('/login', loginLimiter, asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const user = await services.auth.verifyAdmin({ email, password });

    if (!user) {
      return res.render('admin/login', { error: 'Credenciales incorrectas' });
    }

    // Sesión nueva ANTES de escribir los datos del usuario: si el visitante
    // llegó con una cookie plantada, ese id se descarta acá y el que queda
    // autenticado es uno que el atacante no conoce.
    await regenerarSesion(req);

    req.session.userId = user.id;
    req.session.businessId = user.business_id;
    req.session.userName = user.name;
    req.session.businessName = user.business_name;
    req.session.businessSlug = user.slug;

    res.redirect('/admin/dashboard');
  }));

  // POST y no GET: con GET, un tercero podía desloguear a cualquiera con un
  // `<img src="/admin/logout">` en cualquier página. Es molestia y no brecha,
  // pero el arreglo es una línea y el formulario ya lleva el token CSRF.
  router.post('/logout', asyncHandler(async (req, res) => {
    await destruirSesion(req);
    res.redirect('/admin/login');
  }));

  router.get('/dashboard', authRequired, asyncHandler(async (req, res) => {
    const scope = req.session.businessId;
    const business = await repos.businesses.forBusiness(scope).get();
    const categories = await repos.categories.forBusiness(scope).count();
    const products = await repos.products.forBusiness(scope).count();
    const visitas7 = await services.tablero.visitasRecientes(scope, {
      hoy: estadisticas.momentoEn(config.zonaHoraria).dia
    });

    res.render('admin/dashboard', { session: req.session, business, stats: { categories, products, visitas7 } });
  }));

  // El tablero de estadísticas del propio negocio. Scopeado por la sesión: el
  // dueño no puede pedir el de otro, no hay id en la URL que cambiar.
  //
  // "Hoy" se calcula acá, en la zona del negocio, y se inyecta — el servicio
  // no lee el reloj. Ver `momentoEn`.
  router.get('/estadisticas', authRequired, asyncHandler(async (req, res) => {
    const tablero = await services.tablero.deNegocio(req.session.businessId, {
      dias: req.query.dias,
      hoy: estadisticas.momentoEn(config.zonaHoraria).dia
    });

    res.render('admin/estadisticas', { session: req.session, tablero });
  }));

  router.get('/settings', authRequired, asyncHandler(async (req, res) => {
    const scope = repos.businesses.forBusiness(req.session.businessId);
    const business = await scope.get();
    const hours = await scope.hours();
    const locations = await repos.locations.forBusiness(req.session.businessId).getAll();
    const phones = await repos.phones.forBusiness(req.session.businessId).getAll();

    res.render('admin/settings', {
      session: req.session,
      business,
      hours,
      locations,
      phones,
      // Las opciones de paleta y escala salen de theme/, la misma fuente que
      // valida el POST. Escritas en la vista se desincronizaban.
      paletas: tema.paletasParaUI(),
      paletaPorDefecto: tema.PALETA_POR_DEFECTO,
      escalas: tema.escalasParaUI(),
      escalaPorDefecto: tema.ESCALA_POR_DEFECTO,
      templates: tema.templatesParaUI(),
      templatePorDefecto: tema.TEMPLATE_POR_DEFECTO
    });
  }));

  router.get('/categories', authRequired, asyncHandler(async (req, res) => {
    const categories = await repos.categories
      .forBusiness(req.session.businessId)
      .listWithProductCount();

    res.render('admin/categories', { session: req.session, categories });
  }));

  router.get('/products', authRequired, asyncHandler(async (req, res) => {
    const scope = req.session.businessId;
    const categories = await repos.categories.forBusiness(scope).listOrdered();
    const products = await repos.products.forBusiness(scope).listWithCategory();

    // El estado de cada promoción se calcula acá y no en la vista: depende de
    // qué día es, y la fecha se INYECTA para que el servicio siga siendo puro.
    // Sin este estado visible, el dueño carga una promo, no la ve en el menú y no
    // tiene forma de saber por qué — el reclamo garantizado.
    const hoy = promos.hoyEn(config.zonaHoraria);
    const conEstado = products.map(p => ({ ...p, promoEstado: promos.estado(p, hoy) }));

    res.render('admin/products', {
      session: req.session,
      categories,
      products: conEstado,
      jsonInline,
      etiquetaPromo: promos.etiqueta,
      aFechaTexto: promos.aFechaTexto
    });
  }));

  router.get('/qr', authRequired, asyncHandler(async (req, res) => {
    const business = await repos.businesses.forBusiness(req.session.businessId).get();
    const { url, dataUrl } = await services.qr.forSlug(business.slug);
    res.render('admin/qr', { session: req.session, business, menuUrl: url, qrDataUrl: dataUrl });
  }));

  return router;
}

module.exports = createAdminRouter;
