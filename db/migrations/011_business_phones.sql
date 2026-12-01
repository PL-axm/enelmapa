-- Múltiples números de WhatsApp por negocio.
--
-- `businesses.whatsapp` se conserva: sigue siendo el respaldo del que sale el
-- primer número, y no hay rollback para recuperarla si se borra.
CREATE TABLE IF NOT EXISTS business_phones (
  id INT AUTO_INCREMENT PRIMARY KEY,
  business_id INT NOT NULL,
  number VARCHAR(50) NOT NULL,
  label VARCHAR(60) DEFAULT '',
  is_primary TINYINT DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
  UNIQUE KEY unique_business_number (business_id, number),
  KEY idx_business_id (business_id),
  KEY idx_is_primary (is_primary)
);

-- Migrar el whatsapp que ya tenía cada negocio, como número principal.
--
-- El LEFT JOIN es lo que hace esto REPETIBLE, igual que en
-- 008_business_locations.sql: sin rollback de DDL, una migración que falla a
-- la mitad no se deshace, así que repetible es la única red que hay.
INSERT INTO business_phones (business_id, number, label, is_primary, created_at)
SELECT b.id, b.whatsapp, '', 1, NOW()
FROM businesses b
LEFT JOIN business_phones bp
       ON bp.business_id = b.id
      AND bp.number       = b.whatsapp
WHERE b.whatsapp IS NOT NULL
  AND b.whatsapp != ''
  AND bp.id IS NULL;
