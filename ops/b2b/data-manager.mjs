import { ACTION_ID, ACTION_NAME, prepareConversion, recoverConversion, fingerprint } from "./export.mjs";
import { CRM_CAMPAIGN } from "./crm-v2.mjs";

export const ADS_ACCOUNT = "9080776492";
export const ADS_HEADERS = Object.freeze([
  "GCLID", "Nome da conversão", "Data e hora da conversão",
  "Valor da conversão", "Moeda da conversão", "ID da conversão"
]);
const WINDOW_MS = 90 * 86400000;

export function eligible(lead, now) {
  if (lead.campaign !== CRM_CAMPAIGN || lead.qualified !== true || lead.exportAuthorized !== true) return false;
  if (lead.error) throw new Error(lead.error);
  const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
  const times = [lead.qualifiedAt, lead.authorizedAt].map(value => {
    if (typeof value !== "string" || !utc.test(value)) throw new Error("invalid_authorization_time");
    const millis = Date.parse(value);
    if (!Number.isFinite(millis) || new Date(millis).toISOString() !== value.replace("Z", ".000Z")) {
      throw new Error("invalid_authorization_time");
    }
    return millis;
  });
  const [qualification, authorization] = times;
  if (authorization < qualification || authorization > now) throw new Error("invalid_authorization_time");
  return qualification > now - WINDOW_MS;
}

export async function prepareDataManagerRow(lead, options) {
  const { now = Date.now(), customerId, actionId, actionName, value, currency, hmacKey } = options;
  if (!eligible(lead, now)) return { state: "ineligible" };
  if (customerId !== ADS_ACCOUNT || actionId !== ACTION_ID || actionName !== ACTION_NAME
      || typeof value !== "number" || !Number.isFinite(value) || value < 0
      || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error("unconfirmed_data_manager_mapping");
  }

  const prepared = await prepareConversion(lead, { ...options, now });
  if (prepared.state !== "prepared") return prepared;
  const conversion = prepared.conversion ?? await recoverConversion(prepared.orderId, { ...options, lead, now });
  const row = [conversion.gclid, ACTION_NAME, lead.qualifiedAt, value, currency, conversion.orderId];
  return { state: "prepared", orderId: conversion.orderId, row,
    payloadHash: await fingerprint(hmacKey, JSON.stringify(row)) };
}
