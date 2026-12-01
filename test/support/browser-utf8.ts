import { expect } from "bun:test";
import type { Browser, Page } from "playwright";
import { RawPeer } from "../../conformance/raw-peer.ts";

const FRAMING = "urn:ietf:params:xml:ns:xmpp-framing";
const TEXT_START = 0x01;
const PING = 0x89;
const FINAL_CONTINUATION = 0x80;
const DEADLINE_MS = 4000;

// RFC 7395 §3.2 / RFC 6455 §§5.4, 5.6: the complete message is UTF-8;
// a ping between the two halves of U+1F98A must not reset text decoding.
export async function checkFragmentedText(browser: Browser, origin: string) {
  const peer = await new RawPeer("xmpp").listen();
  let page: Page | undefined;
  try {
    page = await browser.newPage();
    await page.goto(origin);
    await page.addScriptTag({ path: "dist/xmpp.min.js" });
    await page.exposeFunction("sendOpening", () => {
      const start = [
        ...Buffer.from(
          `<open xmlns="${FRAMING}" from="example.test" version="1.0" id="A`,
        ),
        0xf0,
        0x9f,
      ];
      const end = [0xa6, 0x8a, ...Buffer.from('B"/>')];
      peer.send(
        Uint8Array.of(TEXT_START, start.length, ...start),
        Uint8Array.of(PING, 0),
        Uint8Array.of(FINAL_CONTINUATION, end.length, ...end),
      );
    });
    const id = await page.evaluate(
      async ({ service, timeout }) => {
        const { XMPP, sendOpening } = globalThis as typeof globalThis & {
          XMPP: typeof import("../../src/client/index.js");
          sendOpening(): Promise<void>;
        };
        const domain = "example.test";
        const xmpp = XMPP.client({ service, domain, timeout });
        xmpp.reconnect.stop();
        await xmpp.connect(service);
        const [opening] = await Promise.all([
          xmpp.open({ domain }),
          sendOpening(),
        ]);
        return opening.attrs.id;
      },
      { service: peer.url, timeout: DEADLINE_MS },
    );
    expect(id).toBe("A🦊B");
  } finally {
    await Promise.all([page?.close(), peer.stop()]);
  }
}
