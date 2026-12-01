const express = require('express');
const { createUploader, verificarImagenes, traducirErroresDeSubida, archivosDe } = require('../../services/imageUpload');
const imagenOptimizada = require('../../services/imagenOptimizada');
const authRequired = require('../../middleware/auth');
const asyncHandler = require('../../middleware/asyncHandler');
const validate = require('../../middleware/validate');
const { schemas } = require('../../validators');
const { ValidationError, NotFoundError } = require('../../errors');

// Un :id no numérico llega tal cual al SQL (`WHERE id = 'abc'`) y MySQL
// responde ER_TRUNCATED_WRONG_VALUE. Se corta acá, en el borde, para que ni
// siquiera llegue a la consulta. Vive aparte de los esquemas de zod porque
// valida `req.params`, no el cuerpo.
function requireIntParam(name) {
  return (req, res, next) => {
    const value = Number(req.params[name]);
    if (!Number.isInteger(value) || value <= 0) {
      return next(new ValidationError('Parámetro ' + name + ' inválido'));
    }
    req.params[name] = value;
    next();
  };
}

// Los repos devuelven si la escritura afectó alguna fila. Hasta acá eso se
// ignoraba y todo respondía {ok:true}, así que "no existe", "no es tuyo" y
// "listo" se veían igual desde el panel (hallazgo B4).
//
// Se responde 404 en los dos casos de fallo, y es a propósito: distinguir "no
// existe" de "no es tuyo" con un 403 confirmaría que ese id existe en OTRO
// negocio. Un enumerador podría mapear qué ids están ocupados recorriendo la
// ruta. Como el repo ya scopea por business_id, "no lo encontré dentro de tu
// negocio" es además la descripción honesta de lo que pasó.
function requireAffected(afectó, mensaje) {
  if (!afectó) throw new NotFoundError(mensaje);
}

// Los cinco campos de promoción viajan juntos y se guardan juntos, así que se
// agrupan una vez en vez de repetir cinco líneas en crear y otras cinco en
// editar — que es justo donde una queda afuera y el guardado responde 200 sin
// guardar ese campo. Ya vienen validados y normalizados por el esquema: el
// precio es número o null, las fechas son 'YYYY-MM-DD' o null, y los días son
// siete caracteres.
function camposPromo(body) {
  return {
    promo_price: body.promo_price,
    promo_label: body.promo_label,
    promo_from: body.promo_from,
    promo_to: body.promo_to,
    promo_days: body.promo_days
  };
}

// Sin `pool`: no queda una sola query inline acá. Los handlers son cableado
// puro — leer la request, llamar al repo, responder. El scope de tenant entra
// una vez por handler, en `forBusiness(req.session.businessId)`.
function createApiRouter({ repos, services, logger }) {
  // Reduce las fotos recién subidas. Va SIEMPRE después de verificarImagenes:
  // si el archivo no era una imagen de verdad, ya fue rechazado y borrado.
  // Nunca corta la request — ver services/imagenOptimizada.js.
  const optimizarImagenes = imagenOptimizada.crearMiddleware({ logger, archivosDe });
  const router = express.Router();

  const upload = createUploader();

  // === BUSINESS SETTINGS ===
  router.post('/settings', authRequired, upload.fields([
    { name: 'banner', maxCount: 1 },
    { name: 'logo', maxCount: 1 },
    { name: 'flyer', maxCount: 1 }
  ]), verificarImagenes, optimizarImagenes, validate(schemas.settings), asyncHandler(async (req, res) => {
    const {
      name, address, phone, whatsapp, instagram, facebook, tiktok,
      is_open, menu_theme, menu_template, menu_scale, promos_enabled, quitar_flyer, hours
    } = req.body;

    const rutaSubida = (campo) =>
      '/uploads/' + req.session.businessId + '/' + req.files[campo][0].filename;

    let banner_img, logo_img;
    if (req.files?.banner) banner_img = rutaSubida('banner');
    if (req.files?.logo) logo_img = rutaSubida('logo');

    // Tres estados para el flyer, y el orden importa: subir uno nuevo gana sobre
    // la casilla de quitar, porque si alguien marca "quitar" y encima elige un
    // archivo, lo que quiere es el archivo. `undefined` deja la columna intacta
    // —el repo sólo escribe lo que viene definido—, y `''` la vacía.
    let promo_flyer;
    if (req.files?.flyer) promo_flyer = rutaSubida('flyer');
    else if (quitar_flyer) promo_flyer = '';

    const scope = repos.businesses.forBusiness(req.session.businessId);

    // El repo filtra por lista blanca: aunque el cliente mande `slug` o `id`
    // en el formulario, desde acá no se pueden tocar.
    // Ojo al agregar un campo nuevo de `businesses`: hay que tocarlo en TRES
    // lugares —el esquema de validators/, la lista blanca del repo, y este
    // destructurado— y si falta el tercero el guardado responde 200 sin guardar
    // nada. Pasó con `menu_scale` y lo agarró su test de integración.
    await scope.update({
      name, address, phone, whatsapp, instagram, facebook, tiktok,
      is_open, menu_theme, menu_template, menu_scale, promos_enabled,
      banner_img, logo_img, promo_flyer
    });

    // Ya viene parseado y validado por el esquema: el try/catch del JSON y el
    // chequeo de formato de horas salieron del handler.
    if (hours) await scope.updateHours(hours);

    req.session.businessName = name;
    res.json({ ok: true });
  }));

  // === CATEGORIES ===
  // Ya migrado al repo: no queda ni un `business_id` escrito a mano en estos
  // cuatro handlers. El scope entra una vez, en `forBusiness`.
  router.post('/categories', authRequired, validate(schemas.categoryName), asyncHandler(async (req, res) => {
    const { name } = req.body;
    const id = await repos.categories.forBusiness(req.session.businessId).create({ name });
    res.json({ ok: true, id });
  }));

  // OJO: /categories/reorder va ANTES de /categories/:id. Express matchea en
  // orden de registro, así que con el orden invertido (como estaba hasta el
  // 2026-08-06) toda petición a /reorder caía en el handler de /:id con
  // id='reorder' y tumbaba el proceso. Mismo criterio en /products.
  router.put('/categories/reorder', authRequired, validate(schemas.reorder), asyncHandler(async (req, res) => {
    await repos.categories.forBusiness(req.session.businessId).reorder(req.body.order);
    res.json({ ok: true });
  }));

  router.put('/categories/:id', authRequired, requireIntParam('id'), validate(schemas.categoryName), asyncHandler(async (req, res) => {
    const { name } = req.body;
    const afectó = await repos.categories.forBusiness(req.session.businessId).rename(req.params.id, name);
    requireAffected(afectó, 'Categoría no encontrada');
    res.json({ ok: true });
  }));

  router.delete('/categories/:id', authRequired, requireIntParam('id'), asyncHandler(async (req, res) => {
    const afectó = await repos.categories.forBusiness(req.session.businessId).remove(req.params.id);
    requireAffected(afectó, 'Categoría no encontrada');
    res.json({ ok: true });
  }));

  // === PRODUCTS ===
  // La pertenencia del category_id ya no se valida acá: la fuerza el repo
  // adentro de create/update, que es donde no se puede olvidar (B2/B3).
  const uploadedPath = (req) => req.file
    ? '/uploads/' + req.session.businessId + '/' + req.file.filename
    : '';

  router.post('/products', authRequired, upload.single('image'), verificarImagenes, optimizarImagenes, validate(schemas.productCreate), asyncHandler(async (req, res) => {
    const { name, description, price, category_id } = req.body;

    // `price` ya es número y `category_id` entero: los convirtió el esquema.
    // Antes acá había un `parseFloat` sin chequear NaN (hallazgo B5).
    const id = await repos.products.forBusiness(req.session.businessId).create({
      name,
      description,
      price,
      categoryId: category_id,
      image: uploadedPath(req),
      promo: camposPromo(req.body)
    });

    // La foto del formulario entra también a la galería, como primera. Sin
    // esto, un producto creado por el camino de siempre tendría foto en la
    // tarjeta del menú y la galería vacía.
    const subida = uploadedPath(req);
    if (subida) {
      await services.productImages.asegurarPrincipal(req.session.businessId, id, subida);
    }

    res.json({ ok: true, id });
  }));

  router.put('/products/reorder', authRequired, validate(schemas.reorder), asyncHandler(async (req, res) => {
    await repos.products.forBusiness(req.session.businessId).reorder(req.body.order);
    res.json({ ok: true });
  }));

  router.put('/products/:id', authRequired, requireIntParam('id'), upload.single('image'), verificarImagenes, optimizarImagenes, validate(schemas.productUpdate), asyncHandler(async (req, res) => {
    const { name, description, price, category_id, is_active } = req.body;

    const afectó = await repos.products.forBusiness(req.session.businessId).update(req.params.id, {
      name,
      description,
      price,
      categoryId: category_id,
      isActive: is_active,
      image: uploadedPath(req),
      promo: camposPromo(req.body)
    });

    requireAffected(afectó, 'Producto no encontrado');

    // Una foto nueva desde el formulario pasa a encabezar la galería: es la
    // que va a mostrar la tarjeta del menú, y las dos tienen que empezar por
    // la misma.
    const nueva = uploadedPath(req);
    if (nueva) {
      await services.productImages.asegurarPrincipal(req.session.businessId, req.params.id, nueva);
    }

    res.json({ ok: true });
  }));

  router.delete('/products/:id', authRequired, requireIntParam('id'), asyncHandler(async (req, res) => {
    const afectó = await repos.products.forBusiness(req.session.businessId).remove(req.params.id);
    requireAffected(afectó, 'Producto no encontrado');
    res.json({ ok: true });
  }));

  // === LOCATIONS ===
  router.get('/locations', authRequired, asyncHandler(async (req, res) => {
    const locations = await repos.locations.forBusiness(req.session.businessId).getAll();
    res.json({ locations });
  }));

  // Las tres escrituras pasan por el service: el invariante "exactamente una
  // principal" abarca más de una fila, así que necesita transacción y no puede
  // resolverse desde acá.
  router.post('/locations', authRequired, validate(schemas.newLocation), asyncHandler(async (req, res) => {
    const { address, is_primary } = req.body;
    const id = await services.locations.crear(req.session.businessId, {
      address,
      isPrimary: is_primary
    });
    res.json({ ok: true, id, address, is_primary });
  }));

  router.put('/locations/:id', authRequired, requireIntParam('id'), validate(schemas.editLocation), asyncHandler(async (req, res) => {
    const { address, is_primary } = req.body;
    const afectó = await services.locations.actualizar(req.session.businessId, req.params.id, {
      address,
      isPrimary: is_primary
    });
    requireAffected(afectó, 'Ubicación no encontrada');
    res.json({ ok: true });
  }));

  // Sin try/catch: el service lanza NotFoundError o ValidationError según el
  // caso y errorHandler los traduce. Antes se pescaba el error genérico del
  // repo con `err.message.includes('last location')` — un cambio de redacción
  // en ese texto convertía el 400 en un 500 sin que nada avisara.
  router.delete('/locations/:id', authRequired, requireIntParam('id'), asyncHandler(async (req, res) => {
    await services.locations.eliminar(req.session.businessId, req.params.id);
    res.json({ ok: true });
  }));

  // === TELÉFONOS (WhatsApp) ===
  router.get('/phones', authRequired, asyncHandler(async (req, res) => {
    const phones = await repos.phones.forBusiness(req.session.businessId).getAll();
    res.json({ phones });
  }));

  // Mismo criterio que /locations: el invariante "exactamente un principal"
  // abarca más de una fila, así que las tres escrituras pasan por el service.
  router.post('/phones', authRequired, validate(schemas.newPhone), asyncHandler(async (req, res) => {
    const { number, label, is_primary } = req.body;
    const id = await services.phones.crear(req.session.businessId, {
      number,
      label,
      isPrimary: is_primary
    });
    res.json({ ok: true, id, number, label, is_primary });
  }));

  router.put('/phones/:id', authRequired, requireIntParam('id'), validate(schemas.editPhone), asyncHandler(async (req, res) => {
    const { number, label, is_primary } = req.body;
    const afectó = await services.phones.actualizar(req.session.businessId, req.params.id, {
      number,
      label,
      isPrimary: is_primary
    });
    requireAffected(afectó, 'Número no encontrado');
    res.json({ ok: true });
  }));

  router.delete('/phones/:id', authRequired, requireIntParam('id'), asyncHandler(async (req, res) => {
    await services.phones.eliminar(req.session.businessId, req.params.id);
    res.json({ ok: true });
  }));

  // === FOTOS DE PRODUCTO ===
  //
  // La galería es una tabla aparte, pero products.image sigue siendo la foto
  // principal: es la que leen las tarjetas del menú y los dos skins. El
  // servicio mantiene las dos cosas en sincronía dentro de una transacción.

  router.get('/products/:id/images', authRequired, requireIntParam('id'), asyncHandler(async (req, res) => {
    const fotos = await repos.productImages.forBusiness(req.session.businessId).list(req.params.id);
    res.json({ fotos, maximo: services.productImages.MAXIMO });
  }));

  // La imagen ya pasó por verificarImagenes (que es la que de verdad dice si
  // es una imagen) y por optimizarImagenes, así que acá llega liviana.
  router.post('/products/:id/images', authRequired, requireIntParam('id'),
    upload.single('image'), verificarImagenes, optimizarImagenes,
    asyncHandler(async (req, res) => {
      if (!req.file) throw new ValidationError('No llegó ninguna imagen');

      const ruta = '/uploads/' + req.session.businessId + '/' + req.file.filename;
      const { id, total } = await services.productImages.agregar(
        req.session.businessId, req.params.id, ruta
      );
      res.json({ ok: true, id, image: ruta, total });
    })
  );

  router.delete('/products/:id/images/:imageId', authRequired,
    requireIntParam('id'), requireIntParam('imageId'),
    asyncHandler(async (req, res) => {
      const { quedan } = await services.productImages.eliminar(
        req.session.businessId, req.params.id, req.params.imageId
      );
      res.json({ ok: true, quedan });
    })
  );

  router.put('/products/:id/images/:imageId/principal', authRequired,
    requireIntParam('id'), requireIntParam('imageId'),
    asyncHandler(async (req, res) => {
      await services.productImages.hacerPrincipal(
        req.session.businessId, req.params.id, req.params.imageId
      );
      res.json({ ok: true });
    })
  );

  // === QR CODE ===
  router.get('/qr', authRequired, asyncHandler(async (req, res) => {
    const business = await repos.businesses.forBusiness(req.session.businessId).get();
    const { dataUrl } = await services.qr.forSlug(business.slug, {
      size: parseInt(req.query.size) || undefined
    });
    res.json({ qr: dataUrl });
  }));

  // Va al final: traduce los errores de multer (que llegan sin statusCode y en
  // inglés) a errores de dominio, antes de que el handler central los tome por
  // bugs y responda 500.
  router.use(traducirErroresDeSubida);

  return router;
}

module.exports = createApiRouter;
