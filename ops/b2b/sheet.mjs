// Consumes Sheets API values from an approved reader. Never writes sheet cells.
export function mapSheetRows(values, mapping) {
  const required = ["id", "reference", "qualifiedAt", "qualification", "authorization"];
  const names = required.map(field => mapping?.headers?.[field]);
  const [headers, ...rows] = values;
  if (!Array.isArray(headers) || new Set(names).size !== required.length
      || names.some(name => typeof name !== "string" || !name
        || headers.filter(header => header === name).length !== 1)
      || typeof mapping.qualifiedValue !== "string" || !mapping.qualifiedValue
      || typeof mapping.authorizedValue !== "string" || !mapping.authorizedValue) {
    throw new Error("unconfirmed_sheet_schema");
  }
  const indexes = names.map(name => headers.indexOf(name));
  const seen = new Set();
  const leads = [];
  for (const row of rows) {
    if (row.every(value => value === "" || value == null)) continue;
    const [id, reference, qualifiedAt, stage, authorization] = indexes.map(index => row[index]);
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || seen.has(id)) {
      throw new Error("invalid_or_duplicate_lead");
    }
    seen.add(id);
    leads.push({
      id, reference, qualifiedAt,
      qualified: stage === mapping.qualifiedValue,
      exportAuthorized: authorization === mapping.authorizedValue
    });
  }
  return leads;
}

// tokenProvider obtains a Sheets read-only token from the approved runtime identity.
export async function readCrmLeads(config, tokenProvider, request = fetch) {
  return mapSheetRows(await readSheetValues(config, tokenProvider, request), config.mapping);
}

export async function readSheetValues(config, tokenProvider, request = fetch) {
  const { spreadsheetId, range } = config;
  if (typeof spreadsheetId !== "string" || !/^[A-Za-z0-9_-]{10,128}$/.test(spreadsheetId)
      || typeof range !== "string" || !range || range.length > 200) {
    throw new Error("unconfirmed_sheet_configuration");
  }

  let data;
  try {
    const token = await tokenProvider();
    if (typeof token !== "string" || !token || /\s/.test(token)) throw new Error();
    const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}`);
    url.searchParams.set("majorDimension", "ROWS");
    url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
    url.searchParams.set("dateTimeRenderOption", "SERIAL_NUMBER");
    const response = await request(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error();
    data = await response.json();
  } catch {
    throw new Error("sheet_read_unavailable");
  }
  if (!Array.isArray(data?.values) || data.values.some(row => !Array.isArray(row))) {
    throw new Error("unconfirmed_sheet_schema");
  }
  return data.values;
}
