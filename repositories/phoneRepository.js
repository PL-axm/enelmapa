// Los números de WhatsApp de un negocio. Igual que el resto de los repos con
// tenant, la única puerta de entrada es `forBusiness(businessId)`: no hay
// variante sin scope que se pueda llamar por error.
//
// Acá sólo hay SQL. Las reglas de negocio —que siempre haya exactamente un
// principal cuando hay al menos un número— viven en services/phoneService.js.
function buildPhoneRepository(db) {
  return {
    forBusiness(businessId) {
      if (!Number.isInteger(businessId) || businessId <= 0) {
        throw new Error('businessId must be a positive integer');
      }

      return {
        // El principal primero: la vista pública toma `phones[0]` como el
        // número que alimenta el botón flotante de WhatsApp.
        async getAll() {
          const [rows] = await db.query(
            `SELECT id, number, label, is_primary
               FROM business_phones
              WHERE business_id = ?
              ORDER BY is_primary DESC, created_at ASC, id ASC`,
            [businessId]
          );
          return rows;
        },

        async get(phoneId) {
          const [rows] = await db.query(
            'SELECT id, number, label, is_primary FROM business_phones WHERE id = ? AND business_id = ?',
            [phoneId, businessId]
          );
          return rows[0] || null;
        },

        async count() {
          const [rows] = await db.query(
            'SELECT COUNT(*) AS total FROM business_phones WHERE business_id = ?',
            [businessId]
          );
          return rows[0].total;
        },

        async create(number, label, isPrimary) {
          const [result] = await db.query(
            'INSERT INTO business_phones (business_id, number, label, is_primary) VALUES (?, ?, ?, ?)',
            [businessId, number, label || '', isPrimary ? 1 : 0]
          );
          return result.insertId;
        },

        async update(phoneId, { number, label, isPrimary }) {
          const [result] = await db.query(
            'UPDATE business_phones SET number = ?, label = ?, is_primary = ? WHERE id = ? AND business_id = ?',
            [number, label || '', isPrimary ? 1 : 0, phoneId, businessId]
          );
          return result.affectedRows > 0;
        },

        async delete(phoneId) {
          const [result] = await db.query(
            'DELETE FROM business_phones WHERE id = ? AND business_id = ?',
            [phoneId, businessId]
          );
          return result.affectedRows > 0;
        },

        // Deja en cero el flag de todos menos `exceptoId`. Se usa siempre
        // junto con marcar otro, y por eso el service lo envuelve en una
        // transacción: sueltas, si la segunda escritura falla el negocio
        // queda sin ningún principal.
        async desmarcarPrincipales(exceptoId = null) {
          const [result] = exceptoId === null
            ? await db.query(
                'UPDATE business_phones SET is_primary = 0 WHERE business_id = ?',
                [businessId]
              )
            : await db.query(
                'UPDATE business_phones SET is_primary = 0 WHERE business_id = ? AND id != ?',
                [businessId, exceptoId]
              );
          return result.affectedRows;
        },

        // Asciende el número más viejo que quede. Hace falta después de
        // borrar el principal: si no, el negocio queda con números y ninguno
        // marcado, y el botón flotante usa lo que caiga primero en el orden.
        async promoverMasAntigua() {
          const [result] = await db.query(
            `UPDATE business_phones
                SET is_primary = 1
              WHERE business_id = ?
              ORDER BY created_at ASC, id ASC
              LIMIT 1`,
            [businessId]
          );
          return result.affectedRows > 0;
        }
      };
    }
  };
}

module.exports = buildPhoneRepository;
