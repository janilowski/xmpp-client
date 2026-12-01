import { LCAT, RANDAL } from "./unicode.js";

// RFC 3454 §6: a RandAL string must start and end with RandAL and contain no L.
export default function validBidi(value: string) {
  if (!RANDAL.test(value)) {
    return true;
  }
  if (LCAT.test(value)) {
    return false;
  }

  let first = "";
  let last = "";
  for (const char of value) {
    first ||= char;
    last = char;
  }
  return RANDAL.test(first) && RANDAL.test(last);
}
