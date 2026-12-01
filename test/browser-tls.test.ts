import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { X509Certificate, createPrivateKey } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, type BrowserContext } from "playwright";
import { generate } from "selfsigned";
import { createTLSCertificates } from "../conformance/tls-certificates.ts";

// RFC 7395 §§3.9/6; RFC 7590 §3.4; RFC 9525 §§4/6; RFC 5280 §6.1.3.
// Linux Chromium local trust: https://chromium.googlesource.com/chromium/src/+/main/docs/linux/cert_management.md
// A child HOME and XDG_DATA_HOME isolate NSS; a browser profile alone does not.
// Firefox uses its profile-local NSS database; neither engine bypasses verification.
// https://nss-crypto.org/reference/security/nss/legacy/tools/certutil/index.html
const HTTP_BAD_REQUEST = 400;
const DAY_MS = 86_400_000;
const CONNECTION_TIMEOUT_MS = 2000;
const OBSERVATION_MS = 3000;
const TOOL_TIMEOUT_MS = 5000;
const PEER_TIMEOUT_MS = 15000;
const TEST_TIMEOUT_MS = 20000;
const XRD = "http://docs.oasis-open.org/ns/xri/xrd-1.0";
const RELATION = "urn:xmpp:alt-connections:websocket";
const FRAMING = "urn:ietf:params:xml:ns:xmpp-framing";
const STREAM = "http://etherx.jabber.org/streams";
const ERRORS = "urn:ietf:params:xml:ns:xmpp-streams";
const CA_NICKNAME = "Disposable XMPP browser CA";
const AES128_GCM_SHA256 = "TLS_AES_128_GCM_SHA256";
const HTTP_1_1 = "http/1.1";
// Either the server refuses the version or the client returns protocol_version.
const PROTOCOL_VERSION_ERRORS = new Set([
  "ERR_SSL_UNSUPPORTED_PROTOCOL",
  "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
]);
type Mode = "direct WSS" | "HTTPS discovery";
type Scenario = "valid" | "wrong-name" | "expired" | "CN-only";
type Certificate = Awaited<ReturnType<typeof generate>>;
type TLSRecords = {
  sessions: string[];
  handshakes?: {
    protocol: string;
    reused: boolean;
    servername: string | false;
    cipher?: string;
  }[];
  requests: { path: string; protocol: string; cipher?: string; alpn?: string | false }[];
  upgrades: {
    path: string;
    protocol: string;
    subprotocol: string;
    cipher?: string;
  }[];
  errors: string[];
};
type TLSMessage = {
  type: string;
  node?: string;
  port: number;
  probe?: {
    accepted: boolean;
    protocol?: string;
    authorized?: boolean;
    authorizationError?: unknown;
    receivedHTTP?: boolean;
    key?: { type?: string; name?: string };
    alpn?: string | false;
    reused?: boolean;
    cipher?: string;
  };
  records: TLSRecords;
};

function certutil(args: string[]) {
  const child = spawnSync(process.env.XMPP_CERTUTIL ?? "certutil", args, {
    encoding: "utf8",
    timeout: TOOL_TIMEOUT_MS,
  });
  expect(child.error).toBeUndefined();
  expect({ status: child.status, stderr: child.stderr }).toMatchObject({
    status: 0,
  });
  return child.stdout;
}

function endpoint(certificate: Certificate) {
  const counts = { discoveries: 0, upgrades: 0 };
  let target: string | undefined;
  let reset = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert: certificate.cert, key: certificate.private },
    fetch(request, server) {
      if (new URL(request.url).pathname === "/.well-known/host-meta") {
        counts.discoveries++;
        return new Response(
          `<XRD xmlns="${XRD}"><Link rel="${RELATION}" href="${target ?? `wss://localhost:${server.port}/xmpp`}"/></XRD>`,
          {
            headers: {
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
              "Content-Type": "application/xrd+xml",
            },
          },
        );
      }
      counts.upgrades++;
      if (
        server.upgrade(request, {
          headers: { "Sec-WebSocket-Protocol": "xmpp" },
        })
      ) {
        return;
      }
      return new Response(null, { status: HTTP_BAD_REQUEST });
    },
    websocket: {
      message(socket, frame) {
        if (!reset || typeof frame !== "string") {
          return;
        }
        if (frame.startsWith("<open")) {
          socket.send(
            `<open xmlns="${FRAMING}" from="distinct-xmpp-service.test" id="reset" version="1.0"/>`,
          );
          socket.send(
            `<error xmlns="${STREAM}"><reset xmlns="${ERRORS}"/></error>`,
          );
        } else if (frame.startsWith("<close")) {
          socket.send(`<close xmlns="${FRAMING}"/>`);
        }
      },
    },
  });
  return {
    server,
    counts,
    service: `localhost:${server.port}`,
    wss: `wss://localhost:${server.port}/xmpp`,
    discover(address: string) {
      target = address;
    },
    resetOnOpen() {
      reset = true;
      target = undefined;
    },
  };
}

// RFC 6120 §4.9.3.16: refuse before contacting either HTTPS or WSS again.
async function verifyResetRefusal(
  context: BrowserContext,
  origin: string,
  service: string,
) {
  const page = await context.newPage();
  try {
    await page.goto(origin);
    await page.addScriptTag({ path: "dist/xmpp.min.js" });
    const result = await page.evaluate(async (service) => {
      const bundle = globalThis as typeof globalThis & {
        XMPP: typeof import("../src/index.ts");
      };
      const xmpp = bundle.XMPP.client({
        service,
        domain: "distinct-xmpp-service.test",
        timeout: 2000,
      }) as ReturnType<typeof bundle.XMPP.client> & {
        connect(service: string): Promise<void>;
      };
      const errors: string[] = [];
      const conditions: string[] = [];
      xmpp.on("error", (error) => {
        errors.push(
          error instanceof Error && "condition" in error
            ? String(error.condition)
            : "unexpected error",
        );
      });
      const disconnected = new Promise<void>((resolve) =>
        xmpp.once("disconnect", resolve),
      );
      // The peer sends reset during setup, before SASL; this is also fatal.
      await xmpp.start().catch(() => {});
      await disconnected;
      for (const attempt of [
        () => xmpp.connect(service),
        () => xmpp.reconnect.reconnect(),
      ]) {
        conditions.push(
          await attempt().then(
            () => "accepted",
            (error) => error.condition,
          ),
        );
      }
      await xmpp.stop();
      conditions.push(
        await xmpp.start().then(
          () => "accepted",
          (error) => error.condition,
        ),
      );
      await xmpp.stop();
      return { errors, conditions };
    }, service);
    expect(result).toEqual({
      errors: ["reset"],
      conditions: ["reset", "reset", "reset"],
    });
  } finally {
    await page.close();
  }
}

async function connect(
  context: BrowserContext,
  origin: string,
  service: string,
  expectedError?: string | readonly string[],
  tlsEndpoint?: string,
) {
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const nativeErrors: string[] = [];
  const expectedErrors =
    typeof expectedError === "string" ? [expectedError] : (expectedError ?? []);
  let failedSocket: string | undefined;
  const observed = Promise.withResolvers<void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const record = (message: string) => {
    nativeErrors.push(message);
    if (
      expectedErrors.some((error) => message.includes(error)) ||
      (tlsEndpoint && message === "CLOSE_TLS_FAILED")
    ) {
      observed.resolve();
    }
  };
  page.on("console", (message) => {
    if (message.type() === "error") {
      record(message.text());
    }
  });
  page.on("requestfailed", (request) =>
    record(request.failure()?.errorText ?? ""),
  );
  page.on("websocket", (socket) =>
    socket.on("socketerror", (error) => {
      failedSocket = socket.url();
      record(error);
    }),
  );
  try {
    await page.goto(origin);
    await page.addScriptTag({ path: "dist/xmpp.min.js" });
    const outcome = await page.evaluate(
      async ({ service, timeout }) => {
        const bundle = globalThis as typeof globalThis & {
          XMPP: typeof import("../src/index.ts");
        };
        const xmpp = bundle.XMPP.client({
          service,
          domain: "distinct-xmpp-service.test",
          timeout,
        }) as ReturnType<typeof bundle.XMPP.client> & {
          connect(service: string): Promise<void>;
        };
        xmpp.reconnect.stop();
        xmpp.on("error", () => {});
        try {
          await xmpp.connect(service);
          return "accepted";
        } catch (error) {
          return error instanceof Error && error.name === "TimeoutError"
            ? "timeout"
            : "rejected";
        } finally {
          await xmpp.stop();
        }
      },
      { service, timeout: CONNECTION_TIMEOUT_MS },
    );
    if (expectedErrors.length && tlsEndpoint) {
      // Firefox exposes only a generic WS TLS failure. Independently check that
      // same TLS endpoint via HTTPS; this is not a WS-specific diagnostic.
      timer = setTimeout(() => observed.resolve(), OBSERVATION_MS);
      await observed.promise;
      expect(failedSocket).toBe(tlsEndpoint);
      expect(nativeErrors).toContain("CLOSE_TLS_FAILED");
      const diagnosticPage = await context.newPage();
      let diagnostic = "";
      try {
        await diagnosticPage.goto(tlsEndpoint.replace(/^wss:/u, "https:"), {
          timeout: OBSERVATION_MS,
        });
      } catch (error) {
        diagnostic = String(error);
      } finally {
        await diagnosticPage.close();
      }
      expect({
        diagnostic,
        matches: expectedErrors.some((error) => diagnostic.includes(error)),
      }).toMatchObject({ matches: true });
    } else if (expectedErrors.length) {
      // Native TLS diagnostics distinguish validation from CORS/network failure.
      timer = setTimeout(() => observed.resolve(), OBSERVATION_MS);
      await observed.promise;
      expect({
        service,
        expectedErrors,
        nativeErrors,
        matches: nativeErrors.some((error) =>
          expectedErrors.some((expected) => error.includes(expected)),
        ),
      }).toMatchObject({ matches: true });
    }
    expect(outcome).toBe(expectedErrors.length ? "rejected" : "accepted");
    expect(pageErrors).toEqual([]);
  } finally {
    clearTimeout(timer);
    await page.close();
  }
}

// RFC 7590 / RFC 8996 §§4–5 / RFC 9325 §§3.1.1/3.1.3: reject legacy
// TLS, retain 1.2/1.3 and prefer 1.3. Native probes establish peer capability;
// actual discovery/upgrade records, not the page load, establish client use.
// RFC 9846 §9.1 requires TLS 1.3 P-256 support and recommends X25519, absent
// an overriding application profile. Single-group peers test actual exchange,
// not preferences, certificate curves or HelloRetryRequest completeness.
async function verifyTLS(
  context: BrowserContext,
  origin: string,
  directory: string,
  mode: Mode,
  browser: string,
  certificates: Awaited<ReturnType<typeof createTLSCertificates>>,
) {
  for (const [minimum, maximum, protocol, outcome, group, algorithm] of [
    ["TLSv1", "TLSv1", "TLSv1", "rejected", "default", "default"],
    ["TLSv1.1", "TLSv1.1", "TLSv1.1", "rejected", "default", "default"],
    ["TLSv1.2", "TLSv1.2", "TLSv1.2", "accepted", "default", "default"],
    ["TLSv1.3", "TLSv1.3", "TLSv1.3", "accepted", "default", "default"],
    ["TLSv1.2", "TLSv1.3", "TLSv1.3", "accepted", "default", "default"],
    ["TLSv1.3", "TLSv1.3", "TLSv1.3", "accepted", "P-256", "default"],
    ["TLSv1.3", "TLSv1.3", "TLSv1.3", "accepted", "X25519", "default"],
    // RFC 9846 §9.1: independent mandatory algorithm profiles, not a group /
    // signature Cartesian product. Fresh sockets use the sole cipher and CV scheme.
    ["TLSv1.3", "TLSv1.3", "TLSv1.3", "accepted", "default", "rsa-pkcs1"],
    ["TLSv1.3", "TLSv1.3", "TLSv1.3", "accepted", "default", "ecdsa-p256"],
    ["TLSv1.3", "TLSv1.3", "TLSv1.3", "accepted", "default", "rsa-pss"],
  ] as const) {
    const certificate = certificates.find(({ name }) => name === algorithm);
    const fresh = group !== "default" || algorithm !== "default";
    // RFC 7301 §3.2: measure one compatible selection on a real discovery request.
    const alpn = mode === "HTTPS discovery" && group === "P-256" ? HTTP_1_1 : "";
    const peer = Bun.spawn(
      [
        process.env.XMPP_TEST_NODE ?? "node",
        "conformance/fixtures/tls-versions.mjs",
        algorithm === "default" ? directory : certificate!.directory,
        minimum,
        maximum,
        group === "default" ? "" : group,
        algorithm === "default" ? "" : algorithm,
        alpn,
      ],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        timeout: PEER_TIMEOUT_MS,
      },
    );
    const reader = peer.stdout.getReader();
    const stderr = new Response(peer.stderr).text();
    let pending = "";
    let completed = false;
    const receive = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          (async () => {
            while (!pending.includes("\n")) {
              const { done, value } = await reader.read();
              if (done) {
                throw new Error(
                  "Native TLS version peer exited before its response",
                );
              }
              pending += new TextDecoder().decode(value);
            }
            const end = pending.indexOf("\n");
            const message = JSON.parse(pending.slice(0, end)) as TLSMessage;
            pending = pending.slice(end + 1);
            return message;
          })(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error("Native TLS version peer response timed out")),
              TOOL_TIMEOUT_MS,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      const ready = await receive();
      expect(ready.type).toBe("ready");
      expect(ready.node).toMatch(/^v\d+\./);
      expect(Number.isInteger(ready.port) && ready.port > 0).toBe(true);
      if (group !== "default") {
        expect(["ECDH", "TLSGroup"]).toContain(ready.probe?.key?.type ?? "");
        expect(
          group === "P-256"
            ? ["prime256v1", "secp256r1", "P-256"]
            : ["X25519", "x25519"],
        ).toContain(ready.probe?.key?.name ?? "");
      }
      expect(ready.probe).toEqual({
        accepted: true,
        protocol,
        authorized: true,
        authorizationError: null,
        receivedHTTP: true,
        ...(alpn ? { alpn } : {}),
        ...(fresh ? { reused: false } : {}),
        ...(group !== "default" ? { key: ready.probe?.key } : {}),
        ...(algorithm !== "default" ? { cipher: AES128_GCM_SHA256 } : {}),
      });
      expect(ready.records).toEqual({
        sessions: [protocol],
        requests: [
          {
            path: "/probe",
            protocol,
            ...(algorithm !== "default" ? { cipher: AES128_GCM_SHA256 } : {}),
          },
        ],
        upgrades: [],
        errors: [],
        ...(!fresh
          ? {}
          : {
              handshakes: [
                {
                  protocol,
                  reused: false,
                  servername: "localhost",
                  ...(algorithm !== "default"
                    ? { cipher: AES128_GCM_SHA256 }
                    : {}),
                },
              ],
            }),
      });
      const wss = `wss://localhost:${ready.port}/xmpp`;
      const rejected = outcome === "rejected";
      const expectedError = rejected
        ? browser === "firefox"
          ? ["SSL_ERROR_UNKNOWN", "SSL_ERROR_UNSUPPORTED_VERSION"]
          : "ERR_SSL_VERSION_OR_CIPHER_MISMATCH"
        : undefined;
      // The peer omits CORS headers. Accepted discovery uses the same HTTPS
      // origin; rejected attempts use HTTP so page navigation cannot fail first.
      await connect(
        context,
        rejected ? origin : `https://localhost:${ready.port}/probe`,
        mode === "direct WSS" ? wss : `localhost:${ready.port}`,
        expectedError,
        rejected && browser === "firefox" && mode === "direct WSS"
          ? wss
          : undefined,
      );
      peer.stdin.write("snapshot\n");
      await peer.stdin.flush();
      const observed = await receive();
      expect(observed.type).toBe("snapshot");
      const records = observed.records;
      const sessions = records.sessions.slice(ready.records.sessions.length);
      const requests = records.requests.slice(ready.records.requests.length);
      if (rejected) {
        // Firefox's generic diagnostic alone proves no cause. The capable peer
        // must report only protocol refusal, before any TLS session or HTTP.
        expect(records.errors.length).toBeGreaterThan(0);
        expect(
          records.errors.every((error) => PROTOCOL_VERSION_ERRORS.has(error)),
        ).toBe(true);
        expect({ sessions, requests, upgrades: records.upgrades }).toEqual({
          sessions: [],
          requests: [],
          upgrades: [],
        });
      } else {
        expect(sessions.length).toBeGreaterThan(0);
        expect(sessions.every((version) => version === protocol)).toBe(true);
        if (fresh) {
          // RFC 6066 §3: every fresh handshake uses the DNS endpoint, not
          // the distinct XMPP domain. The HTTP records below identify each path.
          expect(records.handshakes).toEqual(
            records.sessions.map((protocol) => ({
              protocol,
              reused: false,
              servername: expect.stringMatching(/^localhost$/i),
              ...(algorithm !== "default" ? { cipher: AES128_GCM_SHA256 } : {}),
            })),
          );
        }
        // Browser favicon requests are page traffic, not discovery evidence.
        expect(
          requests.every(
            (request) =>
              request.protocol === protocol &&
              (algorithm === "default" || request.cipher === AES128_GCM_SHA256),
          ),
        ).toBe(true);
        expect(requests.filter(({ path }) => path !== "/favicon.ico")).toEqual([
          {
            path: "/probe",
            protocol,
            ...(algorithm !== "default" ? { cipher: AES128_GCM_SHA256 } : {}),
          },
          ...(mode === "HTTPS discovery"
            ? [
                {
                  path: "/.well-known/host-meta",
                  protocol,
                  ...(alpn ? { alpn } : {}),
                  ...(algorithm !== "default"
                    ? { cipher: AES128_GCM_SHA256 }
                    : {}),
                },
              ]
            : []),
        ]);
        expect(records.upgrades).toEqual([
          {
            path: "/xmpp",
            protocol,
            subprotocol: "xmpp",
            ...(algorithm !== "default" ? { cipher: AES128_GCM_SHA256 } : {}),
          },
        ]);
        expect(records.errors).toEqual([]);
      }
      completed = true;
    } finally {
      try {
        if (completed) {
          peer.stdin.write("stop\n");
          await peer.stdin.flush();
          peer.stdin.end();
        } else if (peer.exitCode === null) {
          peer.kill();
        }
        await peer.exited;
        if (completed) {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            pending += new TextDecoder().decode(value);
          }
          expect({
            exit: peer.exitCode,
            stderr: await stderr,
            trailing: pending,
          }).toEqual({
            exit: 0,
            stderr: "",
            trailing: "",
          });
        }
      } finally {
        if (peer.exitCode === null) {
          peer.kill();
          await peer.exited;
        }
        reader.releaseLock();
      }
    }
  }
}

for (const browserType of [chromium, firefox]) {
  test.each(["direct WSS", "HTTPS discovery"] as const)(
    `${browserType.name()} native PKIX/TLS version and group policy through bundled client / %s`,
    async (mode: Mode) => {
      expect(process.platform).toBe("linux");
      const directory = await mkdtemp(join(tmpdir(), "xmpp-browser-trust-"));
      const home = join(directory, "home");
      const data = join(home, ".local", "share");
      const databaseDirectory =
        browserType === firefox
          ? join(directory, "fixture-ca-present")
          : join(data, "pki", "nssdb");
      const database = `sql:${databaseDirectory}`;
      const certificateErrors =
        browserType === firefox
          ? {
              untrusted: "SEC_ERROR_UNKNOWN_ISSUER",
              name: "SSL_ERROR_BAD_CERT_DOMAIN",
              expired: "SEC_ERROR_EXPIRED_CERTIFICATE",
            }
          : {
              untrusted: "ERR_CERT_AUTHORITY_INVALID",
              name: "ERR_CERT_COMMON_NAME_INVALID",
              expired: "ERR_CERT_DATE_INVALID",
            };
      const endpoints: ReturnType<typeof endpoint>[] = [];
      let context: BrowserContext | undefined;
      let origin: ReturnType<typeof Bun.serve> | undefined;
      try {
        origin = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () =>
            new Response("<!doctype html><title>TLS validation</title>"),
        });
        const authority = await generate(
          [{ name: "commonName", value: CA_NICKNAME }],
          {
            algorithm: "sha256",
            extensions: [
              { name: "basicConstraints", cA: true, critical: true },
              {
                name: "keyUsage",
                keyCertSign: true,
                cRLSign: true,
                critical: true,
              },
            ],
          },
        );
        const parsedCA = new X509Certificate(authority.cert);
        const algorithmCertificates = await createTLSCertificates(
          join(directory, "algorithms"),
        );
        const now = Date.now();
        expect(parsedCA.ca).toBe(true);
        expect(parsedCA.issuer).toBe(parsedCA.subject);
        expect(parsedCA.verify(parsedCA.publicKey)).toBe(true);
        expect(
          parsedCA.checkPrivateKey(createPrivateKey(authority.private)),
        ).toBe(true);
        expect(Date.parse(parsedCA.validFrom)).toBeLessThanOrEqual(now);
        expect(Date.parse(parsedCA.validTo)).toBeGreaterThan(now);
        const scenarios = new Map<Scenario, ReturnType<typeof endpoint>>();
        for (const scenario of [
          "valid",
          "wrong-name",
          "expired",
          "CN-only",
        ] as const) {
          const certificate = await generate(
            [{ name: "commonName", value: "localhost" }],
            {
              algorithm: "sha256",
              ca: { key: authority.private, cert: authority.cert },
              notBeforeDate: new Date(now - 2 * DAY_MS),
              notAfterDate: new Date(
                now + (scenario === "expired" ? -1 : 1) * DAY_MS,
              ),
              extensions: [
                { name: "basicConstraints", cA: false },
                {
                  name: "keyUsage",
                  digitalSignature: true,
                  keyEncipherment: true,
                },
                { name: "extKeyUsage", serverAuth: true },
                ...(scenario === "CN-only"
                  ? []
                  : [
                      {
                        name: "subjectAltName" as const,
                        altNames: [
                          {
                            type: 2 as const,
                            value:
                              scenario === "wrong-name"
                                ? "wrong.invalid"
                                : "localhost",
                          },
                        ],
                      },
                    ]),
              ],
            },
          );
          const parsed = new X509Certificate(certificate.cert);
          expect(parsed.ca).toBe(false);
          expect(parsed.subject).toBe("CN=localhost");
          expect(parsed.issuer).toBe(parsedCA.subject);
          expect(parsed.verify(parsedCA.publicKey)).toBe(true);
          expect(
            parsed.checkPrivateKey(createPrivateKey(certificate.private)),
          ).toBe(true);
          expect(Date.parse(parsed.validFrom)).toBeLessThan(now);
          expect(Date.parse(parsed.validTo) > now).toBe(scenario !== "expired");
          expect(parsed.subjectAltName).toBe(
            scenario === "CN-only"
              ? undefined
              : `DNS:${scenario === "wrong-name" ? "wrong.invalid" : "localhost"}`,
          );
          expect(
            parsed.checkHost("localhost", { subject: "never" }) !== undefined,
          ).toBe(scenario !== "wrong-name" && scenario !== "CN-only");
          const remote = endpoint(certificate);
          endpoints.push(remote);
          scenarios.set(scenario, remote);
          if (scenario === "valid") {
            await Promise.all(
              [
                ["ca.pem", authority.cert],
                ["leaf.pem", certificate.cert],
                ["key.pem", certificate.private],
              ].map(([name, contents]) =>
                writeFile(join(directory, name), contents),
              ),
            );
          }
        }
        await mkdir(databaseDirectory, { recursive: true });
        const rootFile = join(directory, "root.pem");
        await writeFile(rootFile, authority.cert);
        certutil(["-N", "--empty-password", "-d", database]);
        const launch = (profile: string) =>
          browserType.launchPersistentContext(join(directory, profile), {
            ...(browserType === chromium ? { channel: "chromium" } : {}),
            ignoreHTTPSErrors: false,
            env: {
              ...process.env,
              HOME: home,
              XDG_DATA_HOME: data,
              XDG_CONFIG_HOME: join(home, ".config"),
            },
          });
        const valid = scenarios.get("valid")!;
        // The disposable fixture CA is absent; public/system roots still exist.
        context = await launch("fixture-ca-absent");
        await connect(
          context,
          `http://127.0.0.1:${origin.port}`,
          mode === "direct WSS" ? valid.wss : valid.service,
          certificateErrors.untrusted,
          browserType === firefox && mode === "direct WSS"
            ? valid.wss
            : undefined,
        );
        expect(valid.counts).toEqual({ discoveries: 0, upgrades: 0 });
        await context.close();
        context = undefined;

        certutil([
          "-A",
          "-d",
          database,
          "-n",
          CA_NICKNAME,
          "-t",
          "C,,",
          "-i",
          rootFile,
        ]);
        const imported = new X509Certificate(
          certutil(["-L", "-d", database, "-n", CA_NICKNAME, "-a"]),
        );
        expect(imported.fingerprint256).toBe(parsedCA.fingerprint256);
        const importedAuthorities = new Set<string>();
        for (const certificate of algorithmCertificates) {
          const authority = new X509Certificate(certificate.ca);
          if (importedAuthorities.has(authority.fingerprint256)) {
            continue;
          }
          const nickname = `${CA_NICKNAME} ${certificate.name}`;
          certutil([
            "-A",
            "-d",
            database,
            "-n",
            nickname,
            "-t",
            "C,,",
            "-i",
            join(certificate.directory, "ca.pem"),
          ]);
          const imported = new X509Certificate(
            certutil(["-L", "-d", database, "-n", nickname, "-a"]),
          );
          expect(imported.fingerprint256).toBe(authority.fingerprint256);
          importedAuthorities.add(authority.fingerprint256);
        }
        context = await launch("fixture-ca-present");
        await connect(
          context,
          `http://127.0.0.1:${origin.port}`,
          mode === "direct WSS" ? valid.wss : valid.service,
        );
        expect(valid.counts).toEqual({
          discoveries: mode === "HTTPS discovery" ? 1 : 0,
          upgrades: 1,
        });
        await verifyTLS(
          context,
          `http://127.0.0.1:${origin.port}`,
          directory,
          mode,
          browserType.name(),
          algorithmCertificates,
        );
        for (const [scenario, error] of [
          ["wrong-name", certificateErrors.name],
          ["expired", certificateErrors.expired],
          ["CN-only", certificateErrors.name],
        ] as const) {
          const remote = scenarios.get(scenario)!;
          await connect(
            context,
            `http://127.0.0.1:${origin.port}`,
            mode === "direct WSS" ? remote.wss : remote.service,
            error,
            browserType === firefox && mode === "direct WSS"
              ? remote.wss
              : undefined,
          );
          expect(remote.counts).toEqual({ discoveries: 0, upgrades: 0 });
        }
        if (mode === "HTTPS discovery") {
          // Successful HTTPS delegation must not waive the discovered WSS check.
          for (const [scenario, error] of [
            ["wrong-name", certificateErrors.name],
            ["expired", certificateErrors.expired],
            ["CN-only", certificateErrors.name],
          ] as const) {
            const remote = scenarios.get(scenario)!;
            const before = valid.counts.discoveries;
            valid.discover(remote.wss);
            await connect(
              context,
              `http://127.0.0.1:${origin.port}`,
              valid.service,
              error,
              browserType === firefox ? remote.wss : undefined,
            );
            expect(valid.counts.discoveries).toBe(before + 1);
            expect(valid.counts.upgrades).toBe(1);
            expect(remote.counts).toEqual({ discoveries: 0, upgrades: 0 });
          }
        }
        const before = { ...valid.counts };
        valid.resetOnOpen();
        await verifyResetRefusal(
          context,
          `http://127.0.0.1:${origin.port}`,
          mode === "direct WSS" ? valid.wss : valid.service,
        );
        expect(valid.counts).toEqual({
          discoveries:
            before.discoveries + (mode === "HTTPS discovery" ? 1 : 0),
          upgrades: before.upgrades + 1,
        });
      } finally {
        try {
          await context?.close();
        } finally {
          try {
            await Promise.all([
              ...endpoints.map((remote) => remote.server.stop(true)),
              origin?.stop(true),
            ]);
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        }
      }
    },
    TEST_TIMEOUT_MS,
  );
}
