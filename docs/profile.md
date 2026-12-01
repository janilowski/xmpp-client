# Client profile and boundaries

Target: browser-oriented XMPP Core and Web Client Compliance 2023 over
WebSocket, using [XEP-0479 v0.1.0](https://xmpp.org/extensions/attic/xep-0479-0.1.0.html).
This is a development target, not certification. Requirements and findings live
in [GitHub](https://github.com/janilowski/xmpp-client/issues); source clauses live
beside tests. Passing transport tests does not certify inherited standards.

## Transport and discovery

The client uses browser `fetch`, `URL` and `WebSocket` APIs, including in Bun.
There is no raw TCP, DNS SRV, BOSH or XMPP-layer STARTTLS transport.
WebSocket framing, UTF-8 validation and control-frame closure belong to the
runtime; the library validates the `xmpp` subprotocol and XMPP documents.

Discovery reads XRD host-meta over authenticated HTTPS and selects WSS only.
Explicit caller-selected WS remains outside the secure profile. The low-level
parser can retain other recognized connection methods; this does not enable
those transports. JRD publication, CORS configuration and server routing are
server/deployment responsibilities.

Discovery accepts UTF-8 and BOM-marked UTF-16 XRD. Explicit UTF-16LE/BE is
also supported through MIME `charset`, not declaration-only autodetection.
BOM takes precedence over MIME charset; either overrides the XML declaration.
Without either, only UTF-8 is supported. Unsupported encodings and malformed
bytes yield no endpoints; replacement characters cannot repair invalid input.
The read-time byte limit and XML limits remain separate local resource policies.

Discovery uses a DTD-free XML profile (#96): every `DOCTYPE` is rejected,
including otherwise valid XRD documents. Internal entity/default-attribute
declarations are not processed; external DTDs/entities are never retrieved.
Serve plain XRD or configure a trusted WSS endpoint explicitly. This is an
approved compatibility restriction, not unrestricted XRD/XML conformance.
XMPP's separate mandatory DTD prohibition remains unchanged.

HTTP redirects are rejected: a deliberate departure from RFC 6415 §2's SHOULD
follow redirects. Browser Fetch hides manual redirect destinations and offers no
per-hop approval for automatic following. Rejecting redirects avoids a hidden
HTTPS-to-HTTP hop, at the cost of rejecting redirected host-meta deployments.
Serve XRD directly or configure a trusted WSS endpoint. XMPP `see-other-uri`
redirects are likewise never followed automatically.

Only direct host-wide XRD links select endpoints. Unused metadata and extensions
are not trust assertions; no XML Signature or XRDS trust path is implemented.
Consumed relation/endpoint URIs use XML whitespace collapse and XLink escaping
before native URL processing. Reverse solidus remains `%5C`, not a separator;
existing escapes remain intact. Returned `rel`/`href` retain the raw XML values;
use the prepared `uri` for transport.
Expiry uses the device clock; there is no additional metadata cache.
Equivalent endpoints are ordered lexically after transport/security preferences.
Reported RFC 6415 erratum 4811 does not relax this profile's absolute-URL rule;
held erratum 3118 concerns a JRD example, not XRD link selection.

TLS, certificate paths, endpoint identity, SNI, protocol/cipher selection,
compression, resumption, key handling and revocation are runtime/deployment
obligations under RFC 7590 and current BCP 195, not a JavaScript TLS stack.
Use a maintained runtime and do not disable certificate verification.
Standard Web APIs expose neither certificate chains nor channel-binding key
material.
`Socket.secure` also permits explicit loopback credentials: it is not proof
of encryption. TLS is hop-by-hop, not end-to-end protection.

For a DNS endpoint ending in a root dot, Bun's native SNI override removes
that dot as required by RFC 6066 §3 (#104). The HTTP authority, URL/path and
certificate endpoint remain unchanged; the logical XMPP domain is not SNI.
Authenticated source/ESM/minified WSS/discovery tests check case/root-dot
alternatives and omit literal-IP SNI. The Chromium and Firefox tests observe
DNS endpoint SNI on fresh TLS 1.3 handshakes for WSS and HTTPS discovery.
They do not establish browser IP-literal, root-dot, IDNA or resumed-session
behavior; standard browser APIs are unchanged.

Authenticated Bun source/ESM/minified tests also check native ALPN selection
for WSS and HTTPS discovery (RFC 7301 §§3.1/3.2). TLS 1.2/1.3 accept an absent
server selection or offered HTTP/1.1, and reject an unoffered selection with a
fatal alert before HTTP. Serialized peer messages and native Node controls
guard the selection oracle. Chromium and Firefox tests also check an agreed
HTTP/1.1 selection on the connection carrying HTTPS discovery. This does not
establish browser WSS selection, refusal of unoffered protocols, unsolicited
extensions or resumed-session behavior in browsers.

TLS 1.3 error-alert checks permit RFC 9846 §6.2's deliberate `general_error`
alternative to a specific diagnosis; unrelated alert codes remain invalid.
The tests expect the recommended alert on a reachable fixture independently
of mandatory connection closure and data isolation. A silent close alone is
not proof of a mandatory alert-code violation or an acceptable timeout oracle.

For WSS and HTTPS discovery, the selected profile relies on native HTTPS/PKIX
validation rather than adding RFC 6120 §13.7.1.1's extra CA `digitalSignature`
requirement, imported by §13.7.2 step 4. RFC 5280 §4.2.1.3 assigns certificate
signing to the separate `keyCertSign` bit; absence of `digitalSignature` is not
absence of signature verification. Native signature, path, purpose, endpoint
identity and validity checks remain required. RFC 7395 §6 recognizes the
browser's certificate-access boundary; Bun-specific access does not supply a
portable browser check. This is an explicit profile limitation, not proof of
literal compliance with the extra CA requirement or an exemption from other
certificate constraints.

Bun additionally rejects empty end-entity subjects and certificates identified
as CAs by its native `X509Certificate` API (RFC 6120 §§13.7.1.1/13.7.2(4)).
The checks use the authenticated leaf's DER, before HTTP or WebSocket upgrade;
valid leaves without basicConstraints remain allowed. Bun's `ca` getter folds
basicConstraints and keyUsage: `cA:true` without `keyCertSign` can report false.
That raw flag and the extra CA `digitalSignature` requirement are not exposed
reliably enough to enforce here. Browsers expose no certificate metadata.
These are approved native-API boundaries, not evidence that those extra RFC
constraints passed. The library does not add its own DER/path validator.

The Bun disposable-CA tests exercise root trust, hostname and expiry rejection
for direct WSS and HTTPS discovery. Intermediate-chain scenarios accept a valid
chain and reject an untrusted, expired, non-CA or missing intermediate.
Version tests reject TLS 1.0/1.1, accept TLS 1.2/1.3 and prefer TLS 1.3 for both
paths. Native Node peers and authenticated capability probes independently
confirm the offered protocols; only the legacy test peer/probe permits obsolete
crypto. These are Bun integration checks, not browser-version or cipher audits.

Separate Bun source/ESM/minified WSS/discovery cases verify both exact TLS 1.3
downgrade sentinels in a TLS 1.2 ServerHello (RFC 9846 §4.2.3): fatal
`illegal_parameter` (or permitted `general_error`) precedes HTTP, while ordinary
and near-match randoms preserve authenticated TLS 1.2. Native TLS-1.2-only
controls authenticate the same marked peers, guarding transcript/signature
integrity. Browser, HRR and
resumption behavior remain unverified by this bounded matrix.

Separate Linux Chromium/Firefox tests use a disposable CA with isolated browser
home, XDG paths and profiles, without certificate-error exceptions. Chromium's
NSS database is under its isolated home; Firefox's is inside its profile.
They verify missing fixture trust for direct WSS and initial HTTPS discovery.
Trusted-CA controls reject wrong names, expiry and CN-only certificates there
and at WSS targets selected by valid discovery, with successful controls and
native certificate-error diagnostics. Firefox's generic WSS failure is paired
with independent HTTPS certificate diagnostics at that same endpoint, not
misrepresented as a WSS-specific certificate reason. Protocol interoperability
fixtures using an SPKI exception remain separate. Public/system roots are not
removed by the isolated NSS setup. No complete cipher, revocation or all-browser
matrix is claimed. Expected runtime failures
remain executable test markers, not evidence of successful validation.

The strict Chromium/Firefox matrix also rejects TLS 1.0/1.1, accepts 1.2/1.3
and prefers 1.3. An authenticated native Node probe first establishes each
peer's capability; its application records identify the versions used for
discovery and WebSocket upgrade. Positive discovery cases share the peer's
HTTPS origin; these are version-policy checks, not additional CORS evidence.

Firefox also runs a bounded minified-bundle wire suite: authentication/restart,
binding identity, bidirectional stanzas, namespace alternatives, fatal-input
isolation and reciprocal XML/WebSocket closure. Its explicit loopback WS fixture
does not validate TLS; the separate native CA suite above covers selected
certificate checks. Full Chromium coverage on Firefox is not established.

Native Bun 1.4.2–1.4.5 retain CN fallback for Node compatibility (#50).
The private adapter keeps native chain and hostname
verification, then requires a matching DNS/IP SAN using the native DER API on the
same connection. CN-only and URI-only SAN certificates reject before HTTP or
WebSocket upgrade; source and minified-bundle tests retain strict assertions.
Browsers retain their standard constructor and certificate validation.
Restricted trust-anchor provisioning (RFC 6120 §13.6) and long-lived
certificate expiry/OCSP rechecks (§13.7.2.3) are not verified by these tests.
Certificate revocation is delegated to the runtime and deployment (#95).
The library does not acquire or refresh CRLs/OCSP responses or expose public
revocation configuration. Deployments must evaluate and configure their native
TLS policy; a successful connection is not proof of a revocation check.
With a disposable CA, Bun 1.4.4 accepts an otherwise valid issuer-revoked leaf
by default; explicitly supplied native CRLs reject it before HTTP. Signed
CRL/OCSP fixtures prove that capability, not default library or browser
enforcement. Delegation does not establish complete revocation conformance.

RFC 10015 §4 strengthens BCP 195 to prohibit offering static-RSA suites.
Bun's private adapter removes static RSA from the effective runtime cipher list
for direct WSS and HTTPS discovery. It preserves configured ECDHE-only and native
TLS-1.3-only policies without mutating globals. ClientHello tests inspect source,
ESM and minified traffic, with independent fragmentation and OpenSSL controls.
Native Bun currently refuses an explicit cipher expression with no eligible
TLS 1.2 suites; that fails closed. The exact native TLS-1.3-only default path
avoids this limitation without parsing arbitrary OpenSSL expressions.
Chromium 156.0.8078.4 and Firefox 157.0 still offer static RSA on both paths (#86).
Exact-version expected failures retain the strict prohibition; they are not
conformance passes. Standard Web APIs expose no cipher-selection control.
Server-side RSA refusal does not repair the client offer. These tests do not certify other cipher,
key-exchange or certificate requirements; this mandatory runtime gap remains open.

Independent RFC 10015 Tables 1/3 and IANA inventories also check initial
finite-field DH/DHE cipher offers (§§2–3) for Bun source/ESM/minified
WSS/discovery, including configured `ALL`, and both browsers. Static ECDH's
separate SHOULD policy and permitted TLS 1.3 finite-field groups are not
misclassified as those forbidden suites. Negotiation and client-certificate
types remain outside this bounded offer check.

The approved Bun policy also rejects CBC suites rather than implementing EtM
(RFC 9325 §4.2 / #102). Bun 1.4.4 offers no native EtM enforcement; its generic
`!CBC` cipher selector is ignored. The adapter excludes CBC-SHA1 MAC suites and
both supported CBC-SHA256 suites, without changing handshake signature policy.
Authenticated native controls verify CBC with EtM; application tests require
EtM or refusal before protected HTTP and preserve GCM/TLS 1.3. Independent IANA
offer checks cover the default and explicitly expanded cipher lists.
CBC-only servers are intentionally unsupported. A configured CBC-only list
also fails closed against TLS 1.3 because Bun rejects an empty legacy list;
the native TLS-1.3-only default remains supported. Browser CBC negotiation is
not established by these Bun tests; there is no Web API cipher-policy control.

Initial Bun, Chromium and Firefox ClientHellos offer only null TLS record
compression. Independent non-null/list parser controls guard that observation.
This is bounded offer evidence for RFC 9325 §3.3 and RFC 9846 §4.2.2, not proof
of resumed-session handling. Separate Bun source/ESM/minified WSS/discovery
tests reject an unoffered nonzero ServerHello compression choice in TLS 1.2/1.3,
before further handshake/application traffic, with client closure observed
before cleanup. Trusted null-compression and native Node controls remain valid.
Bun 1.4.4 and 1.4.5 send `decode_error` instead of the required TLS 1.3
`illegal_parameter` or permitted `general_error` (#112). Only that exact alert
code has a versioned expected failure; abort and isolation checks remain strict.
Browser hostile-selection behavior is unverified. Certificate compression
and WebSocket permessage-deflate are separate mechanisms.
The same initial offers request SHA-256 signatures, omit Truncated HMAC and,
when present, list only uncompressed EC points (RFC 9325 §§4.2.1/4.5/4.6).
Literal malformed-vector and valid-alternative controls guard the offer checks;
these checks do not establish negotiated algorithms or key-usage limits.

RFC 9155 §§2/4 prohibits MD5/SHA-1 handshake signatures in TLS 1.2, independently
of record HMAC or certificate signatures. Bun 1.4.4's private adapter removes
RSA/SHA-1 through native signature selection, preserving its ten strong defaults.
Actual native offers guard against future default drift; configured cipher and
TLS-1.3-only policies remain intact. Authenticated source/ESM/minified peers
accept SHA-256 and require fatal `illegal_parameter` before HTTP for genuine
RSA/SHA-1/MD5 ServerKeyExchange signatures, independently verified with native RSA.
Firefox 157.0 still offers ECDSA/SHA-1 and RSA/SHA-1 (#101), including the official
Mozilla release outside automation. Its exact-version expected failures retain
the prohibition; standard Web APIs expose no signature-selection control.
Chromium 156.0.8078.4 passes this offer check, not a complete RFC 9155 audit.

Bun 1.4.4 and 1.4.5 also complete TLS 1.2 without the server's `renegotiation_info`
acknowledgement, contrary to RFC 9325 §3.5 (#91). Authenticated full-handshake
WSS/discovery tests retain a strict, version-bounded expected failure with
acknowledgement-present and native Node controls. The independent Python peer
is test infrastructure only. No browser result or successful attack is claimed;
Web APIs expose no renegotiation-policy control.

Separate initial-offer tests require exactly one empty `renegotiation_info`
extension whenever TLS 1.2 is offered, for Bun and both browsers. This is
stricter than RFC 5746's permitted SCSV-only signaling, which remains valid for
the independent OpenSSL capability control. TLS-1.3-only offers are excluded.
Correct client signaling does not repair the missing server-acknowledgement
refusal above or establish all renegotiation behavior.

Separate post-handshake Bun tests first complete authenticated XMPP, then check
TLS 1.2 renegotiation binding (RFC 5746 §3.5 / RFC 6120 §5.3.5). Missing or
incorrect previous Finished values produce a fatal alert and TCP closure without
XML. The same peer's correct binding reaches a distinct controlled peer abort;
an independent native control completes full secure renegotiation. Unsupported
renegotiation may instead close immediately. This does not resolve the initial
acknowledgement failure above or establish browser renegotiation behavior.

Authenticated Bun TLS 1.3 tests complete XMPP before exercising KeyUpdate
(RFC 9846 §4.7.3). Both valid request modes preserve bidirectional traffic;
requested updates require a reciprocal update before subsequent application
data. Invalid requests require closure without later XML; the error-alert
check accepts fatal `illegal_parameter` or permitted `general_error`.
Bun 1.4.4 and 1.4.5 instead send fatal `decode_error` (#106), while satisfying those
closure/isolation checks. Exact-version expected failures retain the permitted
alert codes; native APIs cannot replace an already emitted encrypted alert.
The independent peer owns TLS
encryption, not production JavaScript. Browser/discovery behavior, pre-Finished
updates and key-usage limits remain unverified by this bounded matrix.

Normal Bun TLS 1.2/1.3 closure is checked with an authenticated peer that waits
for the client's `close_notify` before sending its own. Source/minified clients
complete an XMPP exchange. A Linux `/proc` witness checks that the client retains
the exact socket until the reciprocal alert and releases it while the peer TCP
socket remains open; native premature-close controls fail that same assertion.
The same witness covers malformed XML after binding/stanza exchange: one stream
error precedes closure, ordinary output is blocked and later stanzas are not
delivered. Native abrupt closure remains distinct from alerts. Other fatal-error
paths remain unverified.

Normal browser TLS closure has reproduced runtime failures (#99) on both TLS
versions. Chromium 156.0.8078.4 sends no `close_notify` before TCP EOF. Firefox
157.0 sends the alert but closes its receive socket before the peer's response;
TLS 1.3 permits that generally, but the inherited XMPP profile requires waiting.
An authenticated peer gates its own alert/TCP closure; Linux process-tree socket
ownership, native orderly/premature controls and complete error-free XMPP
exchanges distinguish these failures from teardown or handshake problems.
Exact-version markers retain the normative assertions. `stop()` or a clean
WebSocket close event is not proof of TLS shutdown, and the standard WebSocket
API cannot force the missing native behavior. These findings keep the transport
gate open; browser fatal-error closure is not covered by this normal-path probe.

After a received XMPP `reset` (RFC 6120 §4.9.3.16), that client instance
refuses further connections, including discovery, manual reconnect and
stop/start. Automatic retries stop. The original `StreamError` is returned.
This fail-closed policy avoids reusing TLS when WebSocket cannot require a
fresh security context. Other stream errors retain ordinary reconnect behavior.
Creating another client or page does not guarantee fresh TLS: browser caches
can be shared. Applications/deployments must establish a fresh TLS context
before reconnecting outside the refused instance; no cache-reset API is exposed.

## Service Discovery

XEP-0030 v2.5.0 uses the existing IQ services. Applications supply identities
and register only supported features and associated public items. Ownership,
authorization and contextual hierarchy classification belong to the application;
the library does not invent a roster, bare-account responder or client type.
An unconfigured client can query discovery but returns `service-unavailable`
for incoming info instead of a successful response without identity. This is
not evidence of a configured Core-compliant discovery responder.

The optional synchronous authorization callback can deny requests without
revealing whether a node exists. Registered nodes are independent snapshots,
not path hierarchies or automatically advertised items. Core info/items and
installed root ping features remain advertised; application features are mutable.
Empty node identifiers and conflicting local identity names reject explicitly.

Remote results retain original XML and duplicate evidence. Convenient feature
lists infer disco-info support when absent; XEP-0115 verification must
hash the original advertised data. Unknown foreign item metadata is ignored,
not interpreted. No automatic contact enumeration, tree walks, caching, remote
publishing or capability advertisement is implemented by this module.

## Entity Capabilities

XEP-0115 v1.6.0 is opt-in through `caps.node` and requires explicit discovery
identities. The software URI is preserved, not fetched. Advertisement uses SHA-1
for mandatory-algorithm interoperability; receivers also support SHA-256. Hashing uses native
Web Crypto. Only the original disco XML participates in verification, not inferred
features. Snapshot nodes retain all identity languages and respect disco
authorization; eight recent prepared versions are retained. Their data and the
installed caps feature cannot be changed through application registry methods.

No initial presence is sent. Root identity/feature changes refresh only the last
successful application-owned undirected available presence, preserving its payload.
Newer application intent supersedes stale refreshes; unavailable is never reversed.
Directed presence does not start a broadcast. With caps enabled, send events and
SM observe a prepared copy, not an annotation on the caller's original tree.
Original serialization is validated once before preparation; the prepared output
is checked again. SM replay retains its original annotation and admission charge.
Receive-size/depth limits do not become limits on valid generated presence.

Queries target the exact declared sender and `node#ver`. Server hints use the
explicit opening sender after negotiation. Missing later annotations retain hints
because servers may strip redundant caps. Legacy hashless annotations are ignored.
Unknown algorithms and valid anonymous fixed fields without `var` remain per-peer
unverified data, never globally reused. XEP-0004 permits the latter, but XEP-0115
defines no hash for them. Malformed known-hash results or mismatches are invalid;
request failures are unverified. Ordinary presence delivery continues.

Only verified data is shared across JIDs and presence sessions. Fresh non-resumed
sessions clear peer hints; SM resumption retains them and restarts pending work.
Unavailable clears that sender's hint, not shared verified data. Stale replies and
digests cannot publish into a replacement session. Returned trees and arrays are
copies. A matching hash authenticates neither a peer nor its feature claims:
XEP-0115 §9.3 explicitly acknowledges cache-poisoning limitations.

Local resource policies retain at most 128 peer hints / 64 KiB of serialized
UTF-8 hint metadata, 128 records / 1 MiB of serialized response XML, and 64 scheduled
query groups with four active queries/digests. Uncancellable old digests keep
their active slots until completion. These are serialized-data budgets, not heap
or native WebSocket-buffer bounds. Oversized hints are ignored; eviction/queue
pressure yields unverified state without disconnecting XMPP. Queries use positive
finite `entity.timeout`, falling back to two seconds when disabled. Repeated hints
can retry transient failures or evicted data. There is no disk persistence.

This modern-client feature does not certify all inherited XEP-0004, XEP-0128,
RFCs, browser engines or general denial-of-service protection.

## Library policies

- Reconnect uses exponential backoff with equal jitter and a 60-second cap;
  the base window defaults to one second. These are local choices implementing
  RFC 6120 §3.3's recommendations, not mandatory RFC durations.
- Unknown stream features are ignored alongside supported negotiation features.
  An offer with no supported feature cannot complete an unauthenticated or
  unbound client session and fails explicitly. There is no universal `required`
  marker (RFC 6120 §4.3.2); feature-specific requirements remain authoritative.
  Malformed direct feature namespaces report `bad-format` before closure;
  foreign feature payloads remain opaque.
- After a `conflict` stream error, classic binding avoids the previously bound
  resource (RFC 6120 §4.9.3.3). A repeated or absent choice is replaced with a
  fresh UUID; a different prepared callback/configured choice is preserved.
  IQ conflicts do not trigger this policy. Bind2 tags are not resourceparts.
- Stream `see-other-host` targets require a complete prepared
  `domainpart[:port]`. Same-host port redirects preserve the WebSocket scheme,
  path, query, stream `to` and language. A connection attempt stops after five
  successive redirects; completed negotiation starts a new sequence
  (RFC 6120 §4.9.3.19). Hosts are compared after preparation against the actual
  WebSocket endpoint, not the stream destination or mutable configuration.
  Cross-host redirects are rejected before contact: browser TLS cannot verify
  the original XMPP service reference identity at a different URL host.
  This browser-profile boundary rejects otherwise valid cross-host deployments;
  callers may configure a trusted endpoint explicitly, with runtime TLS checks.
- Malformed correlated IQ responses reject that request locally without replying
  to a result/error stanza. Stanza errors are recoverable; stream errors close
  the transport. Unknown standard error conditions map to `undefined-condition`.
  IQ handlers returning malformed core error elements produce a
  `cancel/internal-server-error` reply and one local error. Foreign error-named
  payloads remain ordinary IQ results; scoped namespace bindings are preserved.
- Fatal stream errors block ordinary `send`/`sendMany` output before admission,
  writes or send events, including callback reentry and pending presence
  preparation. Only the lifecycle-owned error and closing handshake may follow.
  Generic sends cannot generate stream errors; reusing or mutating an observed
  error Element grants no output authority. A delayed old error cannot affect
  a replacement transport. Raw writes and custom drivers remain lower-level
  responsibilities (RFC 6120 §4.9.1.1; RFC 7395 §§3.5–3.6).
- IQ `gone`/`redirect` errors retain the target in the error's XML element and
  reject the request without automatically contacting that target or resending.
  Applications choosing to follow stanza redirects own user approval, peer
  authentication and successive-redirect limits (RFC 6120 §8.3.3.14).
- Error conditions and types drive protocol behavior; diagnostic `text` does not.
  Applications MUST NOT interpret that text programmatically. It SHOULD NOT be
  the primary user-facing message for stanza errors (RFC 6120 §8.3.2), and MUST
  NOT be the primary message for stream errors (§4.9.2).
  `StreamError.text` exposes the first diagnostic, not a localized selection.
  Raw `error.element` declarations and ancestry remain available after closure;
  callers retain the latest input header for inherited language.
- Applications generating stanza errors own authorization-sensitive selection.
  Use `service-unavailable` rather than `item-not-found` or
  `recipient-unavailable` if those conditions would disclose availability to
  an unauthorized peer (RFC 6120 §§8.3.3.7/.13/.19). The library has no
  presence-authorization context and does not rewrite these otherwise valid
  conditions.
- Outgoing core IQs require an ID, a defined type and the child structure in
  RFC 6120 §8.2.3. Get/set payloads require an extension namespace (§8.4).
  Validation checks serialized output before writes or SM admission; it does
  not infer extension schemas. Empty opaque IDs and namespace aliases remain
  allowed, and foreign IQ-named nonzas remain outside these rules.
- Installed modules interpret their supported namespaces; applications own
  custom extension semantics, validation and authorization. Unknown extension
  XML remains available without overriding standard error processing (§8.3.4).
  Extension attributes are permitted, but callers SHOULD NOT generate them on
  core stanza/content elements for interoperability (§8.4). Full schema
  validation is optional (§11.4), not implied by core syntax checks.
- `send` and `sendMany` accept application-built stanzas, so the caller owns
  recipient intent under RFC 6120 §8.1.1.1: a specific recipient requires a
  `to` address, while direct server processing requires its omission. Explicit
  addresses are prepared; omission remains omission on the wire. Callers SHOULD
  assign message and presence IDs and choose their uniqueness scope (§8.1.3);
  absence remains legal, while `iqCaller` generates required IQ IDs. Outgoing
  middleware runs after a successful write and cannot repair this metadata.
- Outgoing message, presence and IQ errors share RFC 6120 §8.3 validation.
  Only error stanzas may contain a direct core error, with one defined condition
  and a defined error type. Optional diagnostic text is character data;
  application conditions require their own namespace. Nonempty `gone`/`redirect`
  addresses use generic absolute URI/IRI syntax, not URL resolution or
  scheme-specific validation. Ordinary conditions and foreign extensions do
  not require schema validation. Checks inspect the actual serialized snapshot
  before writes, send events or SM admission; generated IQ errors retain that
  snapshot even if application objects change during reply serialization.
- Core stanzas require the client content namespace. Incoming `jabber:server`
  content closes with `invalid-namespace`; outgoing server content is rejected.
  Foreign extension nonzas do not route IQs, parse XMPP addresses or enter SM
  counters/replay queues.
  Prefixes for elements qualified by the stream's client content namespace
  reject locally on output; incoming documents containing them are ignored
  atomically before dispatch. Foreign namespace prefixes remain permitted
  (RFC 6120 §§4.8.5/8.4).
- Before negotiation completes, core stanzas can address only the connected
  server or a protocol-confirmed account. Configured usernames and former
  connections do not grant identity authority. Remote stanzas reject locally
  before writing or queue admission; validated SM resumption permits replay
  before the public online event (RFC 6120 §4.3.5; XEP-0198 §5).
- XML limits are 1 MiB UTF-8 and 64 element levels, not RFC-prescribed values.
  These are receive limits, not outgoing XML grammar restrictions. Generated
  documents are validated before writes and SM queue admission; invalid local
  XML rejects with a TypeError (RFC 6120 §11.3).
  Generated XML declarations must omit `standalone` (RFC 6120 §11.5).
  XMPP namespace declarations require RFC 3986 URI references, including unused
  bindings. Relative references remain accepted; case and percent escapes are
  not normalized. Literal Unicode requires URI escaping. Generic HTTP XML
  processing retains the XML processor's optional URI-syntax checking boundary.
  Incoming standalone declarations are ignored; generic XML documents retain
  their normal grammar. WebSocket standalone documents do not waive SDDecl rules.
  Generated WebSocket openings use the same XML/language checks before parser
  attachment; serialization runs once and the validated snapshot is written.
  Browser messages are buffered before delivery; these checks cannot bound
  native allocation before the library receives them.
- XML diagnostic policy follows RFC 6120 §§4.9.3.1/11.6 recommendations:
  malformed XML/namespace syntax reports `not-well-formed`, a non-UTF-8
  declaration reports `unsupported-encoding`, and prohibited constructs report
  `restricted-xml`. Other unprocessable frames may still report `bad-format`.
  Received XML and discovery documents accept `1.x` declarations (one or more
  ASCII digits after the dot) under XML 1.0 rules only. Generated declarations
  still use only `1.0` ([XML 1.0 §2.8](https://www.w3.org/TR/REC-xml/#sec-prolog-dtd)).
  This does not negotiate the XMPP stream version or enable XML 1.1 or DTDs.
  Whole-extension schema validation remains optional and caller-owned.
- Stream version 1.x is supported, including numeric leading zeros and higher
  minor versions. Missing version is unsupported pre-1.0 behavior. Legacy missing
  server `from`/`to` is tolerated; server ID/language is not fabricated.
  Outgoing language is caller-selected. Empty stream/core-stanza root values
  reject before writing; malformed nonempty values also reject on serialized
  descendants, including extensions. Format checks preserve
  grandfathered/private-use alternatives and do not claim IANA registration or
  extension-specific validity (RFC 5646 §§2.1–2.2).
  Empty XML inheritance resets remain supported on descendants and foreign
  nonza roots, not stream/core-stanza roots (RFC 6120 §§4.7.4/8.1.5).
  Incoming trees retain declared attributes without inserting inherited ones.
  Applications presenting text track the latest input `open` header (including
  an absent replacement default) and resolve the nearest ancestor `xml:lang`;
  an empty value cancels inheritance. Configured `lang` is an output preference,
  not the input default. `disco.info()` exposes declared identity languages and
  retains the raw query ancestry for interpretation. Caps verification uses the
  original declared fields, not materialized language defaults.
- Application `send`/`sendMany` rejects until the opening write completes;
  mutable root/status fields and peer replies cannot grant that permission.
  Framing `open`/`close` documents belong to lifecycle methods,
  not generic sends. Opening writes have their own negotiation deadline;
  failed or cancelled initialization grants no output authority. A shutdown
  joins the owned write outcome before deciding whether XML closure is owed.
- Negotiation uses `entity.timeout` (default 2000 ms), including binding and
  waiting for features after each opening, SASL restart or reconnect, and after
  SASL2 success except successful inline SM resumption. These are
  per-stage deadlines, not one deadline for the entire login;
  ordinary IQ requests default to 30 seconds. These are local deadlines.
  Cancellation prevents further protocol work after callbacks settle, but
  cannot stop arbitrary application callbacks or undo their side effects.
- Shutdown continuations and queued socket/parser events remain attached to
  their original session. Replacement streams must not inherit old close writes,
  errors or status changes. This is a local lifecycle safety policy; it does not
  cancel arbitrary application code or extend protocol deadlines.
  Closing transports reject stream initiation/restart while continuing incoming
  processing until reciprocal closure; a fresh transport permits initiation
  again (RFC 6120 §4.4; RFC 7395 §3.6).
- Negotiated Stream Management checks idle peers every five minutes by default
  (RFC 6120 §4.6.4). Outgoing stanzas still request acknowledgement after a
  250-ms debounce; a pending check allows 60 seconds for incoming traffic.
  These are local policies: an otherwise silent broken stream can take six
  minutes to detect. Existing `streamManagement.requestAckInterval` overrides
  remain available; zero disables periodic probes. WebSocket framing forbids
  whitespace keepalives (RFC 7395 §3.8).
- IQ correlation checks sender and ID. Full destinations require the same full
  JID; bare destinations permit a resource. No-`to` requests accept no sender,
  the server domain or the client's bare JID. Own-bare/server destinations also
  allow absent `from`; remote destinations do not. An error's `by` attribute
  cannot override this policy. Server/account authorities are private
  protocol-confirmed snapshots, not mutable public JIDs or options.
  Before the account is known, only the internal binding transaction also
  accepts an account-bare result agreeing with its validated full-JID payload,
  or an account-bare error that rejects without granting identity or routing.
  Ordinary requests, including application-created binding XML, get no exception.
  Reusing caller-supplied IDs for the same peer cannot distinguish delayed
  replies; prefer generated fresh IDs.
- SM malformed counts or resumption identities close with `bad-format`, a local
  validation policy. Resumption IDs are opaque and must match exactly.
  Resumption requires `enabled@resume` to be true or 1 and a present ID;
  an empty ID remains valid. ID-only, false and 0 responses enable acknowledgements
  without permitting resumption. Disconnecting such a session emits `fail` once
  per unhandled stanza; applications own notification or intentional resend.
  Ordinary and Bind2 enabling share one attempt per stream. Refusal does not
  permit a retry; it reports provisional queued stanzas through `fail`.
  A new connection permits a new attempt or resumption of its retained session.
  Both resumption paths require the private bound identity retained from that
  enabled session; assigning a public ID alone cannot restore a session.
  `sm.outbound` means last acknowledged sequence, not total sent; retransmission
  does not count twice. SM supplies neither persistence nor exactly-once delivery.
  Local queue admission defaults to 1024 stanzas and 8 MiB of serialized UTF-8
  XML, including in-flight writes. `streamManagement.maxStanzas` and `maxBytes`
  configure these budgets at construction; both must be positive integers,
  `maxStanzas` below 2^32 and `maxBytes` within the safe-integer range.
  These are local resource limits, not XEP-0198 maxima. Overflow rejects
  `send`/`sendMany` with an Error whose `code` is `ERR_SM_QUEUE_FULL`, before
  writing, emitting `send` or accepting SM responsibility. Existing items remain
  owned; ACKs release capacity. `sendMany` keeps its accepted prefix and stops.
  Replay reuses the original admission charge. This measures original serialized
  payloads, not JavaScript heap use: queued Elements remain mutable caller objects,
  and replay may add delay metadata. It does not claim immutable snapshot replay.
  SM controls and foreign nonzas do not consume stanza capacity. If admission
  prevents an internally generated IQ reply, the local terminal policy sends
  `undefined-condition` with `queue-full` in
  `https://github.com/janilowski/xmpp-client/errors`, then closes the stream.
  This ends the session rather than fulfilling the requested IQ exchange;
  remaining owned items produce `fail` once. Ordinary application overflow alone
  does not close the connection. Applications own notification and intentional
  retry; local rejection is not proof of remote delivery failure.

## Authentication

ANONYMOUS sends an empty mechanism response by default. It never derives trace
data from the account or domain. Supply a trace only when the user has agreed
to send it ([RFC 4505 §2](https://www.rfc-editor.org/rfc/rfc4505.html#section-2),
[XEP-0175 §3](https://xmpp.org/extensions/xep-0175.html#recommendations)).

Classic resource binding requires completed authentication and one unambiguous
full client JID in the matching IQ result. Malformed binding results fail closed;
the returned JID is prepared before granting session identity. Server-selected
accounts, domains and replacement resources are accepted rather than guessed
from login options. Binding errors are surfaced as stanza errors, without
automatic resource retries or credential replacement.
RFC 6120 §7.7.3's retry allowance is a server obligation, not a client retry mandate.

The fixed or asynchronous `resource` option is prepared as an OpaqueString before
the binding IQ is sent. The 1023-octet UTF-8 limit applies after preparation;
invalid choices fail locally. An omitted or empty choice requests server
allocation and never sends an empty `<resource/>`. Bind2 `<tag>` is not a
resourcepart and does not use this option's preparation policy.

SASL2 success requires one same-namespace, text-only account identifier. It is
bare before binding and full after requested, successful Bind2; it need not match
the authentication username. Inline resumption validates the retained session
before processing other success extensions. A bare or matching full identifier
keeps that session's full JID/resource; it cannot switch accounts or resources
(XEP-0388 §2.6.1/example 9, XEP-0386 §3.2.1, XEP-0198 §9.2).

Password authentication prefers SCRAM-SHA-256, then SCRAM-SHA-1, then PLAIN,
independently of the server's advertisement order. Both SCRAM variants use native
Web Crypto and verify the server proof before stream restart, binding or online.
Use HTTPS/WSS: SCRAM does not replace authenticated transport.

The XMPP adapter prepares nonempty authorization identities as bare client JIDs;
it does not interpret authentication usernames as JIDs or invent a realm from
the XMPP domain (RFC 6120 §§6.3.7–6.3.9). Realms require caller/server input.
Credential callbacks can explicitly retry failed exchanges on the same connection,
but cannot overlap attempts, select unoffered mechanisms, or choose PLAIN while
a preferred mechanism is offered. No automatic password downgrade is performed.
Exhausted attempts close the connection. Sending SASL `<abort/>` waits for the
server's failure response; transport cancellation instead terminates the exchange.

Built-in mechanisms negotiate no SASL security layer (RFC 4422 §3.7); custom
mechanisms requiring one are unsupported. EXTERNAL is not implemented: this
browser profile does not integrate certificate provisioning or externally
authenticated identities. This is a scoped departure from RFC 6120 §§6.3.4,
13.8.4's SHOULDs, not a claim that browsers can never use client certificates.
The explicit loopback PLAIN exception is outside RFC 6120 §13.8.3's TLS
requirement. Only authenticated WSS belongs to the secure deployment profile.

SCRAM uses Unicode 3.2 SASLprep: query preparation for usernames and stored-string
preparation for passwords (an empty password is allowed). Prohibited characters,
invalid bidirectional strings and unassigned password characters fail explicitly,
without automatic downgrade to PLAIN. JID PRECIS is not a substitute. GS2
authorization identities are escaped, not normalized as simple usernames;
the XMPP adapter applies the bare-JID authorization profile described above.
Web APIs provide no channel-binding material, so the client uses the GS2 `n`
flag and does not advertise or select `-PLUS`. This is an explicit platform
boundary, not a claim of full RFC 6120 mandatory mechanism compliance.

SCRAM caps server messages at 16,384 characters and PBKDF2 at 1,000,000
iterations. These are local resource limits, not RFC maxima. Counts above the
limit fail rather than being reduced. Native derivation already in progress
cannot be cancelled; connection cancellation prevents its result from being
sent or completing a replacement session. No password/key cache is retained.

## Address preparation

JIDs use RFC 7622 with verified errata 4534/4560, RFC 8264/8265 PRECIS,
IDNA2008 (RFC 5890–5893, updated by RFC 8753), RFC 5895 mapping and RFC 9844's
wire-grammar update. Every contextual code point must satisfy its own context.
No transitional UTS #46 mapping. Unicode 16 is the selected repertoire;
unassigned input is rejected before mapping. Older normalization engines reject
non-ASCII preparation rather than silently returning partially prepared names.

Malformed JIDs throw `TypeError`. Complete-address parsing does not apply
XEP-0106 or collapse reverse-solidus identities; the explicit parts constructor
retains XEP-0106 escaping. Equivalent Unicode/IDNA addresses compare equal,
domains serialize as U-labels and resource case remains significant. Migrate
stored keys with collision checks. This is not SASLprep, account provisioning
or authorization.

Without an explicit `domain`, the factory extracts the raw service host before
JID preparation. Bracketed IP literals stay intact; ports, paths and queries do
not become domain text. Endpoint validation remains separate: a valid JID domain
need not be a supported WebSocket URL host.

Core stanza `to`/`from` values and optional direct core error `by` JIDs are
prepared before writes and SM admission. Error `by` uses the serialized snapshot,
without replaying caller writers or scalar conversions. Necessary normalization
can reserialize that snapshot; already prepared snapshots retain their bytes.
Length checks use prepared UTF-8, so longer input can normalize to a valid JID.
Strict local rejection implements RFC 7622 §4's client SHOULD; generic foreign
nonza attributes retain their own semantics, not implicit JID-slot validation.

Invalid addresses cannot enter middleware or complete IQs, but raw
`element`/`stanza` events are untrusted wire observations. Extension fields must
explicitly use JID preparation. Standalone input resource budgets before
normalization are separate from post-preparation address limits.
Confusable detection and safe display remain application duties;
never authorize by display text. See [Unicode maintenance](unicode.md).

## XML dependency maintenance

The XML factory retains ltx's Element constructor rather than wrapping it.
The checked-in Bun patch corrects explicit default-namespace cancellation and
preserves attribute TAB/LF/CR through numeric references in both CommonJS and
ES module exports. Attribute lookup respects implicit `xml`, aliases and nearest
prefix bindings; legal prototype-named attributes remain own data. Constructor
and attribute-object identity are retained; text escaping is unchanged.
Install with `bun install --frozen-lockfile`;
dependency upgrades must recheck cancellation, scoped dispatch and constructor
compatibility before removing or regenerating the patch. Distributed bundles
embed the corrected implementation; consumers' separate raw ltx installations
are not patched and do not share the bundle's constructor.
