const SENSITIVE_LOG_KEY_PATTERN =
  /password|passwd|secret|token|authorization|cookie|credential|apikey|privatekey|accesskey|authkey|phone|mobile|email|fullname|displayname|studentname|customername|staffname|address|bankaccount|accountnumber|username|userid|staffid|studentid/i;

function isSensitiveLogKey(key: string): boolean {
  const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE_LOG_KEY_PATTERN.test(normalizedKey);
}

/**
 * Redacts sensitive fields from a response body before it is written to logs.
 * The returned object is separate from the value sent to the client.
 */
export function redactSensitiveLogFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactSensitiveLogFields);
  }

  if (!value || typeof value !== "object" || value instanceof Date) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, child]) => [
      key,
      isSensitiveLogKey(key) ? "****" : redactSensitiveLogFields(child),
    ]),
  );
}
