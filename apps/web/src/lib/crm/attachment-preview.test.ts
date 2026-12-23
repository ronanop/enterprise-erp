// @vitest-environment node
import { describe, expect, it } from "vitest";

import { outlookBodySrcDoc, parseOutlookMailPreview } from "@/lib/crm/attachment-preview";
import { htmlFromEncapsulatedRtf } from "@/lib/crm/rtf-html";

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const EML = [
  'From: "Ravi Kumar" <ravi@vendor.com>',
  "To: Sales Team <sales@cache.in>, ops@cache.in",
  "Cc: Asha <asha@cache.in>",
  "Subject: Re: help with best price",
  "Date: Mon, 21 Dec 2026 10:07:00 +0530",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="mix"',
  "",
  "--mix",
  'Content-Type: multipart/related; boundary="rel"',
  "",
  "--rel",
  'Content-Type: text/html; charset="utf-8"',
  "Content-Transfer-Encoding: base64",
  "",
  btoa('<html><body><p>Hi team,</p><img src="cid:logo@x"></body></html>'),
  "--rel",
  "Content-Type: image/png",
  "Content-ID: <logo@x>",
  "Content-Disposition: inline",
  "Content-Transfer-Encoding: base64",
  "",
  PNG_B64,
  "--rel--",
  "--mix",
  'Content-Type: application/pdf; name="quote.pdf"',
  'Content-Disposition: attachment; filename="quote.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  btoa("%PDF-1.4 test"),
  "--mix--",
  "",
].join("\r\n");

describe("parseOutlookMailPreview (.eml)", () => {
  it("decodes MIME parts into headers, html body, inline images and attachments", async () => {
    const mail = await parseOutlookMailPreview(new Blob([EML], { type: "message/rfc822" }), "Re_ help.eml");

    expect(mail.subject).toBe("Re: help with best price");
    expect(mail.fromName).toBe("Ravi Kumar");
    expect(mail.from).toBe("Ravi Kumar <ravi@vendor.com>");
    expect(mail.to).toBe("Sales Team <sales@cache.in>; ops@cache.in");
    expect(mail.cc).toBe("Asha <asha@cache.in>");
    expect(mail.date).not.toBe("");
    expect(mail.bodyHtml).toContain("<p>Hi team,</p>");
    expect(mail.bodyHtml).toContain('src="data:image/png;base64,');
    expect(mail.bodyHtml).not.toContain("--rel");
    expect(mail.attachments.map((a) => a.fileName)).toEqual(["quote.pdf"]);
  });

  it("wraps the body in an Outlook-styled document without scripts", () => {
    const doc = outlookBodySrcDoc({
      kind: "outlook",
      subject: "s",
      fromName: "",
      from: "",
      to: "",
      cc: "",
      date: "",
      bodyHtml: '<html><head></head><body onload="x()"><script>alert(1)</script><p>Hi</p></body></html>',
      bodyText: "",
      attachments: [],
    });
    expect(doc).toContain('<base target="_blank">');
    expect(doc).toContain("font-family:Aptos");
    expect(doc).not.toContain("<script");
    expect(doc).not.toContain("onload");
  });
});

describe("htmlFromEncapsulatedRtf", () => {
  it("extracts HTML from Outlook \\fromhtml RTF", () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg1252\fromhtml1 \deff0{\fonttbl{\f0\fswiss Arial;}}
{\*\htmltag19 <html>}{\*\htmltag50 <body>}\htmlrtf {\htmlrtf0 {\*\htmltag64 <p>}\htmlrtf {\htmlrtf0 Price \'e9 \{ok\}\htmlrtf }\htmlrtf0 {\*\htmltag72 </p>}{\*\htmltag58 </body>}{\*\htmltag27 </html>}}`;
    const html = htmlFromEncapsulatedRtf(rtf);
    expect(html).toContain("<html><body><p>Price é {ok}</p></body></html>");
  });

  it("returns null for plain RTF", () => {
    expect(htmlFromEncapsulatedRtf(String.raw`{\rtf1\ansi Hello}`)).toBeNull();
  });
});
