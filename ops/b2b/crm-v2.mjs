import { readSheetValues } from "./sheet.mjs";

export const CRM_RANGE = "'Controle Comercial'!A1:U1000";
export const CRM_CAMPAIGN = "B2B V2";
const COLUMNS = new Map([
  [0, "ID do Lead"], [9, "Campanha"], [10, "GCLID"], [12, "Lead qualificado?"],
  [13, "Data e hora da qualificação"], [18, "Referência comercial"],
  [19, "Exportação autorizada?"], [20, "Data e hora da autorização"]
]);
const LEAD_ID = /^[A-Za-z0-9_-]{1,128}$/;
const DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);
const localTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Sao_Paulo", calendar: "gregory", numberingSystem: "latn",
  hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit"
});

export function issueLeadId() {
  return "LEAD-" + crypto.randomUUID();
}

function asLocalWallTime(millis) {
  const p = Object.fromEntries(localTime.formatToParts(millis).map(part => [part.type, Number(part.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

export function sheetsSerialToUtc(serial) {
  if (typeof serial !== "number" || !Number.isFinite(serial)) throw new Error("invalid_sheet_date");
  const wall = Math.floor((EPOCH + Math.round(serial * DAY)) / 1000) * 1000;
  if (wall < Date.UTC(2000, 0, 1) || wall >= Date.UTC(2101, 0, 1)) throw new Error("invalid_sheet_date");
  const candidates = new Set([wall - DAY, wall, wall + DAY].map(probe => wall - (asLocalWallTime(probe) - probe)));
  const matches = [...candidates].filter(candidate => asLocalWallTime(candidate) === wall);
  if (matches.length !== 1) throw new Error("ambiguous_or_nonexistent_sheet_date");
  return new Date(matches[0]).toISOString().replace(".000Z", "Z");
}

export function mapCrmV2(values) {
  const [header, ...rows] = values;
  if (!Array.isArray(header) || header.length !== 21
      || [...COLUMNS].some(([index, name]) => header[index] !== name)) {
    throw new Error("unconfirmed_crm_v2_schema");
  }
  const seen = new Set();
  const leads = [];
  for (const row of rows) {
    if (row.every(value => value === "" || value == null)) continue;
    const [id, campaign, qualification, qualified, reference, authorization, authorized] =
      [0, 9, 12, 13, 18, 19, 20].map(index => row[index]);
    if (typeof id !== "string" || !LEAD_ID.test(id) || seen.has(id)) {
      throw new Error("missing_invalid_or_duplicate_lead_id");
    }
    seen.add(id);
    const candidate = campaign === CRM_CAMPAIGN && qualification === "Sim" && authorization === "Sim";
    let qualifiedAt;
    let authorizedAt;
    let error;
    if (candidate) {
      try {
        qualifiedAt = sheetsSerialToUtc(qualified);
        authorizedAt = sheetsSerialToUtc(authorized);
      } catch (failure) {
        error = failure.message;
      }
    }
    leads.push({
      id, campaign, reference, qualified: qualification === "Sim", exportAuthorized: authorization === "Sim",
      qualifiedAt, authorizedAt, error
    });
  }
  return leads;
}

export async function readCrmV2(spreadsheetId, tokenProvider, request = fetch) {
  return mapCrmV2(await readSheetValues({ spreadsheetId, range: CRM_RANGE }, tokenProvider, request));
}
