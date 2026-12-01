const { NotFoundError } = require('../errors');

// Las decisiones sobre números de WhatsApp, fuera del repo y fuera de las
// rutas. Mismo invariante que services/locationService.js y por la misma
// razón: **un negocio con números tiene exactamente un principal**. El botón
// flotante de WhatsApp toma `phones[0]` y el panel le dibuja el rótulo
// "Principal", así que "ninguno principal" no es un estado neutro: es el
// número que caiga primero en el ORDER BY.
//
// A diferencia de las ubicaciones, acá no existe "no se puede borrar el
// último": el botón flotante ya se oculta hoy cuando no hay ningún número
// (como se oculta cuando `business.whatsapp` está vacío), así que llegar a
// cero no es un estado roto.
function phoneService({ withTransaction }) {
  return {
    // Devuelve el id del número creado.
    async crear(businessId, { number, label, isPrimary }) {
      return withTransaction(async (tx) => {
        const repo = tx.phones.forBusiness(businessId);

        // El primero es principal aunque no lo hayan pedido: un negocio con
        // un solo número y ninguno marcado no tiene sentido, y es el caso que
        // más se da (se carga uno y listo).
        const principal = isPrimary || (await repo.count()) === 0;

        if (principal) {
          await repo.desmarcarPrincipales();
        }

        return repo.create(number, label, principal);
      });
    },

    async actualizar(businessId, phoneId, { number, label, isPrimary }) {
      return withTransaction(async (tx) => {
        const repo = tx.phones.forBusiness(businessId);

        if (isPrimary) {
          await repo.desmarcarPrincipales(phoneId);
        }

        const afectó = await repo.update(phoneId, { number, label, isPrimary });

        // Si le quitaron el flag al único principal, alguno tiene que quedar.
        // Se asciende el más antiguo.
        if (afectó && !isPrimary) {
          const restantes = await repo.getAll();
          if (restantes.length > 0 && !restantes.some((n) => n.is_primary)) {
            await repo.promoverMasAntigua();
          }
        }

        return afectó;
      });
    },

    async eliminar(businessId, phoneId) {
      return withTransaction(async (tx) => {
        const repo = tx.phones.forBusiness(businessId);

        const número = await repo.get(phoneId);
        if (!número) {
          throw new NotFoundError('Número no encontrado');
        }

        await repo.delete(phoneId);

        if (número.is_primary) {
          await repo.promoverMasAntigua();
        }

        return true;
      });
    }
  };
}

module.exports = phoneService;
