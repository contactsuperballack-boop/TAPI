-- Duffel Sprint 2: passport issuing country and expiry are needed when an offer requires identity documents.
-- Passport numbers remain encrypted by migration 017; these fields are scoped to the traveller profile.
ALTER TABLE travelers ADD COLUMN IF NOT EXISTS passport_country CHAR(2);
ALTER TABLE travelers ADD COLUMN IF NOT EXISTS passport_expiry DATE;
COMMENT ON COLUMN travelers.passport_country IS 'ISO 3166-1 alpha-2 passport issuing country; used only for supplier fulfilment.';
COMMENT ON COLUMN travelers.passport_expiry IS 'Passport expiry date; used only for supplier fulfilment.';
