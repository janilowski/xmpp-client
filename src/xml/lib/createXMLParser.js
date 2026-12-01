import { SaxesParser } from "saxes";

export default function createXMLParser() {
  // XML 1.0 §2.8: a 1.x declaration must not switch character or namespace rules.
  return new SaxesParser({
    xmlns: true,
    defaultXMLVersion: "1.0",
    forceXMLVersion: true,
  });
}
