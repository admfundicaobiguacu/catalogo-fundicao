// All 21 positions. Only the eight names supplied by the owner are authoritative.
export const HEADERS = [
  "ID do Lead", "Fixture B", "Fixture C", "Fixture D", "Fixture E", "Fixture F",
  "Fixture G", "Fixture H", "Fixture I", "Campanha", "GCLID", "Fixture L",
  "Lead qualificado?", "Data e hora da qualificação", "Fixture O", "Fixture P",
  "Fixture Q", "Fixture R", "Referência comercial", "Exportação autorizada?",
  "Data e hora da autorização"
];

export const ID = "LEAD-SYNTHETIC-01";
export const REFERENCE = "B2B-" + "A".repeat(32);
export const GCLID = "SYNTHETIC_F5_CLICK";
export const serial = wall => (Date.parse(wall + "Z") - Date.UTC(1899, 11, 30)) / 86400000;

export function crmRow() {
  const row = Array(21).fill("");
  return Object.assign(row, {
    0: ID, 9: "B2B V2", 10: "SYNTHETIC_K_NOT_USED", 11: "Estágio não qualificado",
    12: "Sim", 13: serial("2026-12-01T09:30:00"), 18: REFERENCE,
    19: "Sim", 20: serial("2026-12-01T09:45:00")
  });
}

// Independent fixture of the confirmed output tab contract.
export const OUTPUT_HEADERS = Object.freeze([
  "GCLID", "Nome da conversão", "Data e hora da conversão",
  "Valor da conversão", "Moeda da conversão", "ID da conversão"
]);
