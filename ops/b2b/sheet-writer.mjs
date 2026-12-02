import { ADS_HEADERS } from "./data-manager.mjs";

const OUTPUT = "'Conversões Google Ads'";
const equivalent = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createAdsSheetWriter(config, tokenProvider, request = fetch) {
  const { spreadsheetId, enabled } = config;
  if (enabled !== true) throw new Error("sheet_writer_disabled");
  if (typeof spreadsheetId !== "string" || !/^[A-Za-z0-9_-]{10,128}$/.test(spreadsheetId)) {
    throw new Error("unconfirmed_sheet_destination");
  }

  async function values(range, row) {
    try {
      const token = await tokenProvider();
      if (typeof token !== "string" || !token || /\s/.test(token)) throw new Error();
      const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}`);
      const options = {
        headers: { Authorization: `Bearer ${token}` }, redirect: "error",
        signal: AbortSignal.timeout(10000)
      };
      if (row) {
        url.searchParams.set("valueInputOption", "RAW");
        options.method = "PUT";
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify({ values: [row] });
      } else {
        // FORMULA keeps an existing formula visible even if its value is empty.
        url.searchParams.set("valueRenderOption", "FORMULA");
      }
      const response = await request(url, options);
      if (!response.ok) throw new Error();
      return await response.json();
    } catch {
      throw new Error("sheet_destination_unavailable");
    }
  }

  function rangeOf(slot) {
    if (!Number.isSafeInteger(slot) || slot < 1 || slot >= 1000) throw new Error("sheet_slot_out_of_range");
    return `${OUTPUT}!A${slot + 1}:F${slot + 1}`;
  }

  return {
    destination: `${spreadsheetId}/${OUTPUT}`,
    async checkHeaders() {
      const header = await values(`${OUTPUT}!A1:F1`);
      if (!equivalent(header.values, [ADS_HEADERS])) throw new Error("unconfirmed_output_headers");
    },
    async read(slot) {
      const result = await values(rangeOf(slot));
      if (result.values === undefined && result.range) return [];
      if (!Array.isArray(result.values) || result.values.length > 1
          || (result.values.length && !Array.isArray(result.values[0]))) {
        throw new Error("invalid_sheet_response");
      }
      return result.values[0] ?? [];
    },
    async write(slot, row) {
      if (!Array.isArray(row) || row.length !== 6) throw new Error("invalid_output_row");
      const result = await values(rangeOf(slot), row);
      if (result.updatedRows !== 1) throw new Error("unconfirmed_sheet_write");
    }
  };
}
