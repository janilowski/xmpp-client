import { expect, test } from "bun:test";
import { client } from "../src/client/index.js";
import { ScriptedPeer } from "./peer.ts";
import { readFrame } from "./xml.ts";

// RFC 4505 §§2–3: exercise the registered mechanism before Base64 encoding.
const anonymous = client({ domain: "example.test" }).saslMechanisms.create(
  "ANONYMOUS",
);
const supplementary = "\u{1f642}"; // Unassigned in Unicode 3.2; allowed.

test.each([
  ["empty", ""],
  ["email", "guest@example.test"],
  ["quoted local-part", '"a@b\\" c"@example.test'],
  ["escaped domain literal", String.raw`""@[x\]y@z]`],
  [
    "nested comments and spaces",
    String.raw`(a(b\)c)) guest (x) @ [127.0.0.1] (q)`,
  ],
  ["atext punctuation", "!#$%&'*+-/=?^_`{|}~@example"],
  ["opaque token with fullwidth at sign", "a＠b"],
  [
    "long addr-spec, not an opaque token",
    "a".repeat(64) + "@" + ("b".repeat(60) + ".").repeat(3) + "example.test",
  ],
  ["decomposed text", "e\u0301"],
  ["non-ASCII space", "\u00a0"],
  ["ideographic description", "\u2ff0"],
  ["soft hyphen", "\u00ad"],
  ["right-to-left with inner digit", "\u06271\u0628"],
  ["255 four-byte characters", supplementary.repeat(255)],
  ["255 ASCII characters", "a".repeat(255)],
])("RFC 4505 §§2–3: preserve %s", (_name, trace) => {
  expect(anonymous.response({ trace })).toBe(trace);
});

test.each([
  ["C.2.1 ASCII control", "\u0007"],
  ["C.2.2 non-ASCII control", "\u0085"],
  ["C.3 private use", "\ue000"],
  ["C.4 noncharacter", "\u{10ffff}"],
  ["C.5 lone surrogate", "\ud800"],
  ["C.6 inappropriate for plain text", "\ufff9"],
  ["C.8 display control", "\u202e"],
  ["C.9 tagging", "\u{e0001}"],
  ["mixed directions", "\u0627a\u0628"],
  ["invalid initial direction", "1\u0627"],
  ["invalid final direction", "\u06271"],
  ["ASCII token over 255 characters", "a".repeat(256)],
  ["multibyte token over 255 characters", supplementary.repeat(256)],
  ["two address separators", "guest@@example.test"],
  ["address without local-part", "@host"],
  ["address without domain", "guest@"],
  ["empty atom", "a..b@host"],
  ["trailing domain dot", "guest@host."],
  ["unterminated quoted local-part", '"guest@host'],
  ["unterminated domain literal", "guest@[host"],
  ["nested unescaped domain bracket", "guest@[a[b]"],
  ["unterminated trailing comment", "guest@host(comment"],
  ["non-ASCII address", "guest@żółć.test"],
  ["non-ASCII quoted pair", '"a\\é"@host'],
  ["address separator inside comment only", "(foo@bar)token"],
  ["display name instead of addr-spec", "Guest <guest@host>"],
  ["obsolete mixed local-part", '"a".b@host'],
  ["obsolete split domain", "guest@ab (note) .cd"],
])("RFC 4505 §§2–3: reject %s", (_name, trace) => {
  expect(() => anonymous.response({ trace })).toThrow();
});

const SASL = "urn:ietf:params:xml:ns:xmpp-sasl";
const SASL2 = "urn:xmpp:sasl:2";
const FRAMING = "urn:ietf:params:xml:ns:xmpp-framing";
const STREAM = "http://etherx.jabber.org/streams";

test.each([SASL, SASL2])(
  "RFC 4505 §§2–3: send only one prepared trace in %s",
  async (namespace) => {
    for (const [trace, expectedBase64] of [
      [undefined, ""], // XEP-0175 §3: no trace unless explicitly supplied.
      ["a\u00a0b", "YcKgYg=="],
      ['"a@b"@[x]', "ImFAYiJAW3hd"],
      ["a\0b", null],
      ["guest@@example.test", null],
    ] as const) {
      const sent: string[] = [];
      const responses: string[] = [];
      const peer = new ScriptedPeer((frame, remote) => {
        const events = readFrame(frame);
        const root = events[0];
        if (!("open" in root)) {
          throw new Error("Missing root");
        }
        if (root.open === `{${FRAMING}}open`) {
          remote.send(
            `<open xmlns="${FRAMING}" from="example.test" version="1.0" id="trace"/>`,
          );
          const feature = namespace === SASL ? "mechanisms" : "authentication";
          remote.send(
            `<features xmlns="${STREAM}"><${feature} xmlns="${namespace}"><mechanism>ANONYMOUS</mechanism></${feature}></features>`,
          );
        } else if (
          root.open ===
          `{${namespace}}${namespace === SASL ? "auth" : "authenticate"}`
        ) {
          sent.push(frame);
          remote.send(`<challenge xmlns="${namespace}"/>`);
        } else if (root.open === `{${namespace}}response`) {
          // Finish even an incorrect second round; a timeout is not the oracle.
          responses.push(frame);
          remote.send(
            `<failure xmlns="${namespace}"><not-authorized xmlns="${SASL}"/></failure>`,
          );
        } else if (root.open === `{${namespace}}abort`) {
          remote.send(
            `<failure xmlns="${namespace}"><aborted xmlns="${SASL}"/></failure>`,
          );
        } else if (root.open === `{${FRAMING}}close`) {
          remote.send(`<close xmlns="${FRAMING}"/>`);
        }
      });
      const xmpp = client({
        service: peer.url,
        domain: "example.test",
        ...(trace === undefined ? {} : { credentials: { trace } }),
      });
      xmpp.reconnect.stop();
      xmpp.on("error", () => {});
      try {
        if (expectedBase64 === null) {
          await expect(xmpp.start()).rejects.toThrow(
            "ANONYMOUS: invalid trace",
          );
          expect(sent).toEqual([]);
        } else {
          const result = await xmpp.start().then(
            () => null,
            (error: Error) => error,
          );
          expect(responses).toEqual([]);
          expect(result).toBeInstanceOf(Error);
          expect(result?.name).not.toBe("TimeoutError");
          expect(sent).toHaveLength(1);
          const events = readFrame(sent[0]);
          const root = events[0];
          expect(root).toMatchObject({
            attributes: { "{}mechanism": "ANONYMOUS" },
          });
          const data =
            namespace === SASL
              ? 0
              : events.findIndex(
                  (e) => "open" in e && e.open === `{${SASL2}}initial-response`,
                );
          expect(data).toBeGreaterThanOrEqual(0);
          // RFC 6120 §6.4.2 spells an empty initial response "="; SASL2
          // distinguishes it by the presence of the initial-response element.
          const expected = expectedBase64 || (namespace === SASL ? "=" : "");
          expect(events[data + 1]).toEqual(
            expected
              ? { text: expected }
              : { close: `{${SASL2}}initial-response` },
          );
        }
        expect(peer.errors).toEqual([]);
      } finally {
        await xmpp.stop();
        await peer.stop();
      }
    }
  },
);
