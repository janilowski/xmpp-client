import { expect, test } from "bun:test";
import { once } from "node:events";
import { client, xml } from "../src/client/index.js";
import type { Element } from "../types/index.js";
import { ScriptedPeer } from "./peer.ts";
import { readFrame } from "./xml.ts";

const CONTENT = "jabber:client";
const FRAMING = "urn:ietf:params:xml:ns:xmpp-framing";
const STREAM = "http://etherx.jabber.org/streams";
const STREAM_ERRORS = "urn:ietf:params:xml:ns:xmpp-streams";
const STANZA_ERRORS = "urn:ietf:params:xml:ns:xmpp-stanzas";
const FOREIGN = "urn:test:xml";
const OPTIONS = { domain: "example.test", lang: "en" };
const CLOSE = `<close xmlns="${FRAMING}"/>`;
const CLOSE_TIMEOUT_MS = 250;
const EVENT_TIMEOUT_MS = 2000;
const ROOT_DEPTH = 0;
const CORE_ERROR_DEPTH = 1;

// Error conditions are direct children; text/application detail may precede them.
function directChildNames(
  events: ReturnType<typeof readFrame>,
  parent: string,
  parentDepth = ROOT_DEPTH,
) {
  const names: string[] = [];
  let depth = ROOT_DEPTH;
  let found = false;
  for (const event of events) {
    if ("open" in event) {
      if (found && depth === parentDepth + 1) {
        names.push(event.open);
      }
      if (depth === parentDepth && event.open === parent) {
        found = true;
      }
      depth += 1;
      continue;
    }
    if ("close" in event) {
      depth -= 1;
      if (found && depth === parentDepth) {
        break;
      }
    }
  }
  return names;
}

test("RFC 6120 §8.3.2 XML oracle: inspect the direct error, not a nested namesake", () => {
  const events = readFrame(
    `<message xmlns="${CONTENT}" type="error"><detail xmlns="${FOREIGN}"><error xmlns="${CONTENT}"><not-acceptable xmlns="${STANZA_ERRORS}"/></error></detail><error type="cancel">\n<text xmlns="${STANZA_ERRORS}">diagnostic</text><forbidden xmlns="${STANZA_ERRORS}"/></error></message>`,
  );
  expect(directChildNames(events, `{${CONTENT}}message`)).toEqual([
    `{${FOREIGN}}detail`,
    `{${CONTENT}}error`,
  ]);
  expect(
    directChildNames(events, `{${CONTENT}}error`, CORE_ERROR_DEPTH),
  ).toEqual([`{${STANZA_ERRORS}}text`, `{${STANZA_ERRORS}}forbidden`]);
});

// Public wire/error evidence complements parser units and outgoing XML grammar cases.
// RFC 7395 §§3.3.1/3.3.3 replace the enclosing XML stream with standalone frames.
async function session() {
  const peer = new ScriptedPeer((frame, remote) => {
    if (frame.startsWith("<open")) {
      remote.send(
        `<open xmlns="${FRAMING}" from="example.test" version="1.0" id="xml"/>`,
      );
    } else if (frame.startsWith("<close")) {
      remote.send(CLOSE);
    }
  });
  const xmpp = client({
    ...OPTIONS,
    service: peer.url,
    timeout: CLOSE_TIMEOUT_MS,
  });
  xmpp.reconnect.stop();
  const errors: Error[] = [];
  xmpp.on("error", (error: Error) => errors.push(error));
  try {
    await xmpp.connect(peer.url);
    await xmpp.open(OPTIONS);
    expect(readFrame(await peer.next())[0]).toMatchObject({
      open: `{${FRAMING}}open`,
    });
    return { xmpp, peer, errors };
  } catch (error) {
    await xmpp.stop();
    await peer.stop();
    throw error;
  }
}

const invalid = [
  [
    "§11.1 comment",
    `<message xmlns="${CONTENT}"><!--comment--></message>`,
    "restricted-xml",
  ],
  [
    "§11.1 processing instruction",
    `<message xmlns="${CONTENT}"><?app instruction?></message>`,
    "restricted-xml",
  ],
  [
    "§11.1 internal DTD",
    `<!DOCTYPE message [<!ENTITY secret "private">]><message xmlns="${CONTENT}"/>`,
    "restricted-xml",
  ],
  [
    "§11.1 external DTD",
    `<!DOCTYPE message SYSTEM "https://invalid.example/xml.dtd"><message xmlns="${CONTENT}"/>`,
    "restricted-xml",
  ],
  [
    "§§11.1/11.3 undeclared entity",
    `<message xmlns="${CONTENT}"><body>&undefined;</body></message>`,
    "not-well-formed",
  ],
  [
    "§11.1 trailing comment",
    `<message xmlns="${CONTENT}"/><!--comment-->`,
    "restricted-xml",
  ],
  [
    "§11.1 trailing processing instruction",
    `<message xmlns="${CONTENT}"/><?app instruction?>`,
    "restricted-xml",
  ],
  [
    "§11.3 incomplete document",
    `<message xmlns="${CONTENT}">`,
    "not-well-formed",
  ],
  [
    "§11.3 mismatched tags",
    `<message xmlns="${CONTENT}"><body></message>`,
    "not-well-formed",
  ],
  [
    "§11.3 unbound prefix",
    `<message xmlns="${CONTENT}" id="invalid"><p:body/></message>`,
    "namespace",
  ],
  [
    "§11.3 duplicate expanded attributes",
    `<message xmlns="${CONTENT}" id="invalid" xmlns:a="urn:test" xmlns:b="urn:test" a:name="one" b:name="two"/>`,
    "namespace",
  ],
  [
    "§11.3 invalid character reference",
    `<message xmlns="${CONTENT}"><body>&#0;</body></message>`,
    "not-well-formed",
  ],
  [
    "§11.5 misplaced declaration",
    `<message xmlns="${CONTENT}"/><?xml version="1.0"?>`,
    "not-well-formed",
  ],
  [
    "§11.5 invalid declaration ordering",
    `<?xml encoding="UTF-8" version="1.0"?><message xmlns="${CONTENT}"/>`,
    "not-well-formed",
  ],
  [
    "§11.6 declared non-UTF-8",
    `<?xml version="1.0" encoding="ISO-8859-1"?><message xmlns="${CONTENT}"/>`,
    "unsupported-encoding",
  ],
  [
    "§11.6 declared UTF-16",
    `<?xml version="1.0" encoding="UTF-16"?><message xmlns="${CONTENT}"/>`,
    "unsupported-encoding",
  ],
  [
    "§11.8 XML 1.1-only character reference",
    `<?xml version="1.1"?><message xmlns="${CONTENT}">&#x1;</message>`,
    "not-well-formed",
  ],
] as const;

// Selected diagnostic policy implements the recommendations in §§4.9.3.1/11.6.
// The general conformance cases below still permit the bad-format alternative.
test.each(invalid)(
  "RFC 6120 §§4.9.3.1/11.6 preferred diagnostic policy / %s",
  async (_name, source, specific) => {
    const { xmpp, peer, errors } = await session();
    const stanzas: Element[] = [];
    xmpp.on("stanza", (stanza: Element) => stanzas.push(stanza));
    try {
      peer.send(source);
      const events = readFrame(await peer.next());
      expect(events[0]).toMatchObject({ open: `{${STREAM}}error` });
      expect(directChildNames(events, `{${STREAM}}error`)).toEqual([
        `{${STREAM_ERRORS}}${specific === "namespace" ? "not-well-formed" : specific}`,
      ]);
      expect(readFrame(await peer.next())).toEqual(readFrame(CLOSE));
      await peer.waitForClose();
      expect(errors).toHaveLength(1);
      expect(stanzas).toEqual([]);
      expect(peer.errors).toEqual([]);
    } finally {
      await xmpp.stop();
      await peer.stop();
    }
  },
);

// §4.9.3.1 permits bad-format instead of the more specific XML conditions.
// §11.3 rule 4 also permits a not-acceptable stanza error for namespace violations.
test.each(invalid)(
  "RFC 6120 %s: reject the whole received document",
  async (_name, source, specific) => {
    const { xmpp, peer, errors } = await session();
    const stanzas: Element[] = [];
    xmpp.on("stanza", (stanza: Element) => stanzas.push(stanza));
    try {
      peer.send(source);
      const error = readFrame(await peer.next());
      if (
        specific === "namespace" &&
        error[0] &&
        "open" in error[0] &&
        error[0].open === `{${CONTENT}}message`
      ) {
        expect(error[0]).toMatchObject({
          attributes: { "{}id": "invalid", "{}type": "error" },
        });
        expect(
          directChildNames(error, `{${CONTENT}}message`).filter(
            (name) => name === `{${CONTENT}}error`,
          ),
        ).toHaveLength(1);
        expect(
          directChildNames(error, `{${CONTENT}}error`, CORE_ERROR_DEPTH).filter(
            (name) =>
              name.startsWith(`{${STANZA_ERRORS}}`) &&
              name !== `{${STANZA_ERRORS}}text`,
          ),
        ).toEqual([`{${STANZA_ERRORS}}not-acceptable`]);
        await xmpp.send(xml("barrier", { xmlns: FOREIGN }));
        expect(readFrame(await peer.next())[0]).toMatchObject({
          open: `{${FOREIGN}}barrier`,
        });
        expect(errors).toEqual([]);
      } else {
        expect(error[0]).toMatchObject({ open: `{${STREAM}}error` });
        const conditions = directChildNames(error, `{${STREAM}}error`).filter(
          (name) =>
            name.startsWith(`{${STREAM_ERRORS}}`) &&
            name !== `{${STREAM_ERRORS}}text`,
        );
        expect(conditions).toHaveLength(1);
        expect(conditions[0]).toBeOneOf([
          `{${STREAM_ERRORS}}${specific === "namespace" ? "not-well-formed" : specific}`,
          `{${STREAM_ERRORS}}bad-format`,
          ...(_name.includes("undeclared entity")
            ? [`{${STREAM_ERRORS}}restricted-xml`]
            : []),
        ]);
        expect(readFrame(await peer.next())).toEqual(readFrame(CLOSE));
        await peer.waitForClose();
        expect(errors).toHaveLength(1);
      }
      expect(stanzas).toEqual([]);
      expect(peer.errors).toEqual([]);
    } finally {
      await xmpp.stop();
      await peer.stop();
    }
  },
);

test.each([
  ["1.0", "UTF-8"],
  ["1.00", "utf-8"],
  ["1.1", "UtF-8"],
])(
  "RFC 6120 §§11.6/11.8: receive XML %s with encoding %s as XML 1.0",
  async (version, encoding) => {
    const { xmpp, peer, errors } = await session();
    const received = once(xmpp, "stanza", {
      signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
    });
    try {
      peer.send(
        `<?xml version="${version}" encoding="${encoding}"?><message xmlns="${CONTENT}"><body>Zażółć\u0085汉 🐦</body></message>`,
      );
      const [stanza] = await received;
      expect(stanza.getChildText("body")).toBe("Zażółć\u0085汉 🐦");
      expect(errors).toEqual([]);
      expect(peer.transcript).toHaveLength(1);
      expect(peer.errors).toEqual([]);
    } finally {
      await xmpp.stop();
      await peer.stop();
    }
  },
);

// Well-formedness/namespace generation already has tree, Unicode and SM controls
// in rfc6120-outgoing-xml.test.ts; these add restricted serialized constructs.
for (const [name, source] of [
  ...invalid.filter(([, , condition]) => condition !== "namespace"),
  [
    "§11.8 noncanonical output declaration",
    `<?xml version="1.1"?><message xmlns="${CONTENT}"/>`,
  ],
]) {
  // Forbidden code points already have public send/sendMany grammar controls.
  if (name === "§11.3 invalid character reference") {
    continue;
  }
  test.each(["send", "sendMany"] as const)(
    `RFC 6120 ${name}: %s rejects generated serialized XML before writing`,
    async (method) => {
      const { xmpp, peer, errors } = await session();
      const stanza = xml("message");
      stanza.toString = () => source;
      const sent: Element[] = [];
      xmpp.on("send", (element: Element) => sent.push(element));
      try {
        const result = await (
          method === "send" ? xmpp.send(stanza) : xmpp.sendMany([stanza])
        ).catch((error: Error) => error);
        expect(result).toBeInstanceOf(TypeError);
        expect(sent).toEqual([]);

        // The later valid frame proves rejection, not a silent or broken writer.
        await xmpp.send(xml("barrier", { xmlns: FOREIGN }));
        expect(readFrame(await peer.next())[0]).toMatchObject({
          open: `{${FOREIGN}}barrier`,
        });
        expect(peer.transcript).toHaveLength(2);
        expect(errors).toEqual([]);
        expect(peer.errors).toEqual([]);
      } finally {
        await xmpp.stop();
        await peer.stop();
      }
    },
  );
}

test.each([
  [
    "§11.6 literal FEFF is text, not a BOM",
    "\uFEFFmiddle\uFEFF",
    "\uFEFFmiddle\uFEFF",
  ],
  [
    "§11.6 character-reference FEFF",
    "&#xFEFF;middle&#65279;",
    "\uFEFFmiddle\uFEFF",
  ],
  [
    "§§11.3/11.8 XML 1.0 line-end normalization",
    "line\r\nnext\rfinal",
    "line\nnext\nfinal",
  ],
  [
    "§11.1 predefined entities and CDATA",
    "&lt;&gt;&amp;&quot;&apos;<![CDATA[<raw>]]>",
    "<>&\"'<raw>",
  ],
  [
    "§§11.3/11.6 UTF-8 text and numeric references",
    "Zażółć 汉 &#x1F426;&#128578;",
    "Zażółć 汉 🐦🙂",
  ],
] as const)(
  "RFC 6120 %s: preserve received character data",
  async (_name, body, expected) => {
    const { xmpp, peer, errors } = await session();
    const stanzas: Element[] = [];
    xmpp.on("stanza", (stanza: Element) => stanzas.push(stanza));
    const barrier = once(xmpp, "nonza", {
      signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
    });
    try {
      peer.send(
        `<message xmlns="${CONTENT}"><body marker="\uFEFF">${body}</body></message>`,
      );
      peer.send(`<barrier xmlns="${FOREIGN}"/>`);
      await barrier;
      expect(stanzas).toHaveLength(1);
      expect(stanzas[0].getChildText("body")).toBe(expected);
      expect(stanzas[0].getChild("body")?.attrs.marker).toBe("\uFEFF");
      expect(errors).toEqual([]);
      expect(peer.transcript).toHaveLength(1);
      expect(peer.errors).toEqual([]);
    } finally {
      await xmpp.stop();
      await peer.stop();
    }
  },
);

// §11.5 allows ignoring inbound standalone="no" or closing with a stream error.
test("RFC 6120 §11.5: ignore standalone=no or reject it with a stream error", async () => {
  const { xmpp, peer, errors } = await session();
  const received = once(xmpp, "stanza", {
    signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
  }).then(
    ([stanza]: Element[]) => ({ stanza }),
    (error: Error) => ({ error }),
  );
  try {
    peer.send(
      `<?xml version="1.0" standalone="no"?><message xmlns="${CONTENT}"><body>plain</body></message>`,
    );
    const result = await received;
    if ("stanza" in result) {
      expect(result.stanza.getChildText("body")).toBe("plain");
      expect(errors).toEqual([]);
      expect(peer.transcript).toHaveLength(1);
    } else {
      const error = readFrame(await peer.next());
      expect(error[0]).toMatchObject({ open: `{${STREAM}}error` });
      const conditions = directChildNames(error, `{${STREAM}}error`).filter(
        (name) =>
          name.startsWith(`{${STREAM_ERRORS}}`) &&
          name !== `{${STREAM_ERRORS}}text`,
      );
      expect(conditions).toHaveLength(1);
      expect(conditions[0]).toBeOneOf([
        `{${STREAM_ERRORS}}restricted-xml`,
        `{${STREAM_ERRORS}}bad-format`,
      ]);
      expect(readFrame(await peer.next())).toEqual(readFrame(CLOSE));
      await peer.waitForClose();
      expect(errors).toHaveLength(1);
    }
    expect(peer.errors).toEqual([]);
  } finally {
    await xmpp.stop();
    await peer.stop();
  }
});

// §11.7 permits separator whitespace; RFC 7395 §3.3.3 still forbids whitespace-only frames.
test("RFC 6120 §11.7 / RFC 7395 §3.3.3: preserve whitespace inside and after a document", async () => {
  const { xmpp, peer, errors } = await session();
  const received = once(xmpp, "stanza", {
    signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
  });
  try {
    peer.send(
      `<message xmlns="${CONTENT}">\n\t<body> </body>\r\n</message> \t\r\n`,
    );
    const [stanza] = await received;
    expect(stanza.getChildText("body")).toBe(" ");
    expect(stanza.children).toHaveLength(3);
    expect(stanza.children[0]).toBe("\n\t");
    expect(stanza.children[2]).toBe("\n");
    expect(errors).toEqual([]);
    expect(peer.transcript).toHaveLength(1);
    expect(peer.errors).toEqual([]);
  } finally {
    await xmpp.stop();
    await peer.stop();
  }
});

// XML 1.0 §§2.11/3.3.3: normalize literal attribute whitespace, not character
// references or arbitrary Unicode. These are independent literal receive oracles,
// not output generated by the serializer or a test-owned normalization function.
// https://www.w3.org/TR/REC-xml/#AVNormalize
test.each([
  ["literal TAB", "left\tright", "left right"],
  ["literal CRLF and CR", "left\r\nmiddle\rright", "left middle right"],
  ["literal LF and adjacent spaces", "left \n right", "left   right"],
  [
    "numeric references",
    "left&#x9;middle&#10;next&#xD;right",
    "left\tmiddle\nnext\rright",
  ],
  [
    "non-XML Unicode spaces",
    "A\u00A0B\u0085C\u2028D",
    "A\u00A0B\u0085C\u2028D",
  ],
  ["decomposed Unicode", "e\u0301\u212B", "e\u0301\u212B"],
] as const)(
  "RFC 6120 §11.3 / XML §3.3.3: public incoming attribute preserves %s",
  async (_name, source, expected) => {
    const SASL = "urn:ietf:params:xml:ns:xmpp-sasl";
    const BIND = "urn:ietf:params:xml:ns:xmpp-bind";
    let authenticated = false;
    const peer = new ScriptedPeer((frame, remote) => {
      const root = readFrame(frame)[0];
      if (!("open" in root)) {
        throw new Error("Expected an element");
      }
      if (root.open === `{${FRAMING}}open`) {
        remote.send(
          `<open xmlns="${FRAMING}" from="example.test" version="1.0" id="attributes"/>`,
        );
        remote.send(
          `<features xmlns="${STREAM}">${authenticated ? `<bind xmlns="${BIND}"/>` : `<mechanisms xmlns="${SASL}"><mechanism>PLAIN</mechanism></mechanisms>`}</features>`,
        );
      } else if (root.open === `{${SASL}}auth`) {
        authenticated = true;
        remote.send(`<success xmlns="${SASL}"/>`);
      } else if (root.open === `{${CONTENT}}iq`) {
        remote.send(
          `<iq xmlns="${CONTENT}" type="result" id="${root.attributes["{}id"]}"><bind xmlns="${BIND}"><jid>user@example.test/r</jid></bind></iq>`,
        );
      } else if (root.open === `{${FRAMING}}close`) {
        remote.send(CLOSE);
      }
    });
    const xmpp = client({
      ...OPTIONS,
      service: peer.url,
      username: "user",
      password: "secret",
    });
    xmpp.reconnect.stop();
    const errors: Error[] = [];
    const stanzas: Element[] = [];
    xmpp.on("error", (error: Error) => errors.push(error));
    xmpp.on("stanza", (element: Element) => {
      if (element.is("message", CONTENT)) {
        stanzas.push(element);
      }
    });
    try {
      expect((await xmpp.start()).toString()).toBe("user@example.test/r");
      const before = [...peer.transcript];
      const barrier = once(xmpp, "nonza", {
        signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
      });
      peer.send(
        `<message xmlns="${CONTENT}" from="peer@example.test/r" id="attribute"><body marker="${source}"/></message>`,
      );
      peer.send(`<barrier xmlns="${FOREIGN}"/>`);
      await barrier;
      expect(stanzas).toHaveLength(1);
      expect(stanzas[0].attrs).toEqual({
        xmlns: CONTENT,
        from: "peer@example.test/r",
        id: "attribute",
      });
      expect(stanzas[0].getChild("body", CONTENT)?.attrs).toEqual({
        marker: expected,
      });
      expect(peer.transcript).toEqual(before);
      expect(xmpp.status).toBe("online");
      expect(errors).toEqual([]);
      expect(peer.errors).toEqual([]);
    } finally {
      await xmpp.stop();
      await peer.stop();
    }
  },
);
