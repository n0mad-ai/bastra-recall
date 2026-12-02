import test from "node:test";
import assert from "node:assert/strict";
import { redactSecrets } from "../src/scrub.js";

// Invented values only (#1769). An unquoted credential value in assignment form
// is redacted up to the line/field/flag boundary, so a passphrase with spaces
// does not leak from its second word on. Nothing here depends on the words
// that follow the value (INV-LANG-01).
const scrub = (text: string): string => redactSecrets(text).text;

test("an unquoted multi-word credential value is redacted to the line boundary", () => {
  for (const [text, expected] of [
    ["password: correct horse battery staple", "password: [REDACTED]"],
    ["token = fixture alpha beta", "token = [REDACTED]"],
    ["password: правильний кінь батарея скоба", "password: [REDACTED]"],
    ["password: 正しい 馬 電池 ホチキス", "password: [REDACTED]"],
    ["psk: true love forever", "psk: [REDACTED]"],
    ["psk: WPA2 mein geheimer schluessel", "psk: [REDACTED]"],
    ["PSK = WPA3 тайна фраза", "PSK = [REDACTED]"],
  ]) {
    assert.equal(scrub(text), expected, text);
    assert.equal(scrub(expected), expected, text);
  }
});

test("a ${NAME} reference inside an unquoted value does not end it", () => {
  for (const [text, expected] of [
    ["DB_PASSWORD=Pr0d${ENV}Hunter2xyz", "DB_PASSWORD=[REDACTED]"],
    ["export API_TOKEN=sk${SUFFIX}9f8e7d6c5b4a", "export API_TOKEN=[REDACTED]"],
    ["client_secret = a${B}c d", "client_secret = [REDACTED]"],
    ["psk=ab${X}cd", "psk=[REDACTED]"],
    ["{password: fixture${A}words}", "{password: [REDACTED]}"],
  ]) {
    assert.equal(scrub(text), expected, text);
    assert.equal(scrub(expected), expected, text);
  }
});

test("a following field, flag or separator on the same line still ends the value", () => {
  for (const [text, expected] of [
    ["password=fixture words user=bob", "password=[REDACTED] user=bob"],
    ['{"password": fixture words, "user": "bob"}', '{"password": [REDACTED], "user": "bob"}'],
    ["password=fixture words --verbose", "password=[REDACTED] --verbose"],
    ["password=fixture words; echo done", "password=[REDACTED]; echo done"],
    ["{password: fixture words}", "{password: [REDACTED]}"],
    ["psk=fixture words ssid=home", "psk=[REDACTED] ssid=home"],
    ["password=fixture words пользователь=bob", "password=[REDACTED] пользователь=bob"],
    ["password=first\\;second words", "password=[REDACTED]"],
  ]) {
    assert.equal(scrub(text), expected, text);
    assert.equal(scrub(expected), expected, text);
  }
});

test("a lone protocol-mode PSK value, quoted values and references keep their paths", () => {
  for (const text of ["psk: true", "psk=WPA2", "psk: true,", "password: ${VAR}", "password: $SECRET"])
    assert.equal(scrub(text), text, text);
  assert.equal(scrub('password: "correct horse battery staple"'), 'password: "[REDACTED]"');
  assert.equal(scrub("password: 'correct horse' next"), "password: '[REDACTED]' next");
});
