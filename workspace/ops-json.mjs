/** Lossless transport for the SDK's Uint8Array IDs. */
export function opsJsonReplacer(_key, value) {
  if (value instanceof Uint8Array)
    return {
      $bytes: Array.from(value, (n) => n.toString(16).padStart(2, "0")).join(
        "",
      ),
    };
  if (typeof value === "bigint") return { $bigint: value.toString() };
  return value;
}
export function opsJsonReviver(_key, value) {
  if (
    value &&
    Object.keys(value).length === 1 &&
    typeof value.$bytes === "string" &&
    /^(?:[0-9a-f]{2})*$/.test(value.$bytes)
  )
    return Uint8Array.from(value.$bytes.match(/../g) ?? [], (n) =>
      parseInt(n, 16),
    );
  if (
    value &&
    Object.keys(value).length === 1 &&
    typeof value.$bigint === "string" &&
    /^-?\d+$/.test(value.$bigint)
  )
    return BigInt(value.$bigint);
  return value;
}
