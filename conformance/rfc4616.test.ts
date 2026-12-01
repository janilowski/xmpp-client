import { expect, test } from "bun:test";
import { client } from "../src/client/index.js";
import parse from "../src/xml/lib/parse.js";
import { ScriptedPeer } from "./peer.ts";

const FRAMING = "urn:ietf:params:xml:ns:xmpp-framing";
const STREAM = "http://etherx.jabber.org/streams";
const SASL = "urn:ietf:params:xml:ns:xmpp-sasl";
const SASL2 = "urn:xmpp:sasl:2";
const TIMEOUT_MS = 500;

function plainPeer(namespace: string) {
  const feature = namespace === SASL ? "mechanisms" : "authentication";
  return new ScriptedPeer((frame, remote) => {
    const el = parse(frame);
    if (el.is("open", FRAMING)) {
      remote.send(
        `<open xmlns="${FRAMING}" from="example.test" version="1.0" id="session"/>`,
      );
      remote.send(
        `<features xmlns="${STREAM}"><${feature} xmlns="${namespace}"><mechanism>PLAIN</mechanism></${feature}></features>`,
      );
    } else if (el.is("close", FRAMING)) {
      remote.send(`<close xmlns="${FRAMING}"/>`);
    } else {
      // End the exchange on receipt; the test inspects what arrived, not a timeout.
      remote.send(
        `<failure xmlns="${namespace}"><not-authorized xmlns="${SASL}"/></failure>`,
      );
    }
  });
}

for (const namespace of [SASL, SASL2]) {
  test.each([
    ["omitted", undefined, "AFJlbsOpAOa8ovCfpoo="],
    ["explicit", "ż@example.test", "xbxAZXhhbXBsZS50ZXN0AFJlbsOpAOa8ovCfpoo="],
  ] as const)(
    `RFC 4616 §2: ${namespace} sends UTF-8 PLAIN fields with %s authzid`,
    async (_label, authzid, expected) => {
      const peer = plainPeer(namespace);
      const xmpp = client({
        service: peer.url,
        domain: "example.test",
        timeout: TIMEOUT_MS,
        credentials: { authzid, username: "René", password: "漢🦊" },
      });
      xmpp.reconnect.stop();
      xmpp.on("error", () => {});
      try {
        await expect(xmpp.start()).rejects.toThrow("not-authorized");
        const attempts = peer.transcript
          .map(parse)
          .filter((el) => !el.is("open", FRAMING) && !el.is("close", FRAMING));
        expect(attempts).toHaveLength(1);
        const [request] = attempts;
        expect(
          request.is(namespace === SASL ? "auth" : "authenticate", namespace),
        ).toBe(true);
        expect(request.attrs.mechanism).toBe("PLAIN");
        const data =
          namespace === SASL
            ? [request]
            : request.getChildren("initial-response", SASL2);
        expect(data).toHaveLength(1);
        expect(data[0].getChildElements()).toHaveLength(0);
        expect(data[0].getText()).toBe(expected);
        expect(peer.errors).toEqual([]);
      } finally {
        await xmpp.stop();
        await peer.stop();
      }
    },
  );
}

test("RFC 4616 §2: PLAIN ends its mechanism exchange after the initial response", () => {
  const plain = client({ domain: "example.test" }).saslMechanisms.create(
    "PLAIN",
  );
  expect(plain.clientFirst).toBe(true);
  expect(plain.response({ username: "tim", password: "example" })).toBe(
    "\0tim\0example",
  );
  expect(() => plain.challenge("")).toThrow("PLAIN: unexpected challenge");
});

const INVALID_CREDENTIALS = [
  ["empty authentication identity", { username: "", password: "secret" }],
  ["empty password", { username: "user", password: "" }],
  ["NUL in authentication identity", {
    username: "user\0admin",
    password: "secret",
  }],
  ["NUL in password", { username: "user", password: "sec\0ret" }],
  ["invalid authentication identity Unicode", {
    username: "user\uD800",
    password: "secret",
  }],
  ["invalid password Unicode", {
    username: "user",
    password: "sec\uD800ret",
  }],
] as const;

test.each([SASL, SASL2])(
  "RFC 4616 §2: %s rejects malformed PLAIN credentials before sending",
  async (namespace) => {
    for (const [name, credentials] of INVALID_CREDENTIALS) {
      const peer = plainPeer(namespace);
      const xmpp = client({
        service: peer.url,
        domain: "example.test",
        timeout: TIMEOUT_MS,
        credentials: async (
          authenticate: (
            credentials: object,
            mechanism: string,
          ) => Promise<void>,
        ) => {
          await authenticate(credentials, "PLAIN");
        },
      });
      xmpp.reconnect.stop();
      xmpp.on("error", () => {});
      try {
        await expect(xmpp.start()).rejects.toThrow("PLAIN: invalid credentials");
        expect(
          peer.transcript.map(parse).some((el) =>
            el.is("auth", SASL) || el.is("authenticate", SASL2)
          ),
          name,
        ).toBe(false);
        expect(peer.errors).toEqual([]);
      } finally {
        await xmpp.stop();
        await peer.stop();
      }
    }
  },
);
