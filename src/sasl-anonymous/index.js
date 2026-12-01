/**
 * [XEP-0175: Best Practices for Use of SASL ANONYMOUS](https://xmpp.org/extensions/xep-0175.html)
 * [RFC 4505: Anonymous SASL Mechanism](https://www.rfc-editor.org/rfc/rfc4505)
 */

import { TRACE_PROHIBITED } from "../sasl/unicode.js";
import validBidi from "../sasl/validBidi.ts";
import isAddrSpec from "./isAddrSpec.ts";

const NAME = "ANONYMOUS";
// RFC 4505 §2: opaque tokens (no '@') may contain at most 255 Unicode scalars.
const OVERLONG_TOKEN = /^[^@]{256,}$/u;

export default function registerAnonymous(saslMechanisms) {
  saslMechanisms.register(NAME, () => ({
    name: NAME,
    clientFirst: true,
    challenge() {
      // The initial response already carried the only ANONYMOUS message.
      throw new Error("ANONYMOUS: unexpected challenge");
    },
    response({ trace }) {
      if (typeof trace !== "string") {
        return "";
      }
      if (TRACE_PROHIBITED.test(trace) || !validBidi(trace)) {
        throw new Error("ANONYMOUS: invalid trace");
      }
      if (trace.includes("@") && !isAddrSpec(trace)) {
        throw new Error("ANONYMOUS: invalid trace address");
      }
      if (OVERLONG_TOKEN.test(trace)) {
        throw new Error("ANONYMOUS: trace token too long");
      }
      return trace;
    },
  }));
}
