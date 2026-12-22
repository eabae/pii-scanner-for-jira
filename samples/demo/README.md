# Demo samples

> **FAKE TEST DATA.** Every value in these files is synthetic: made up for demos and testing, with check digits computed so the values pass format validation. None of them belongs to a real person, card or account. Names are marked as pseudonyms (가명). Don't use these values for anything else.

You can upload these files to a Jira issue to see what PII Scanner for Jira finds. The expected counts below come from the app's own parsers (`src/parsers`) and detection engine (`src/engine/scanner.js`). `scripts/verify-demo-samples.js` checks them, and so does `tests/demoSamples.test.js`.

## Files

Packs: **KR** = the default PIPA (South Korea) pack. **All** = PIPA + GDPR + CCPA turned on in settings. **JP** = the APPI (Japan) pack turned on in settings. The KR files give the same counts with all packs on.

| File | Format | Packs | Expected findings per type | What it shows |
|---|---|---|---|---|
| `suspect-ko.txt` | txt | KR | RRN 2, phone 2, email 1, card 1, business reg. no. 1, passport 1, driver licence 1, health insurance 1 | Every Korean type plus the common types in one file (10 findings) |
| `suspect-ko.csv` | csv | KR | RRN 3, phone 2, email 2, card 2 | A customer table as CSV |
| `suspect-ko.xlsx` | xlsx | KR | RRN 2, phone 2, email 2, card 2, business reg. no. 1 | Findings on two sheets are added up per type |
| `suspect-ko.docx` | docx | KR | RRN 1, phone 1, email 1, passport 1, card 1 | Word body text |
| `suspect-ko.pdf` | pdf | KR | RRN 1, phone 1, email 1, card 1 | A PDF with a text layer. The Korean banner is left out because the hand-made PDF uses a Latin-only font |
| `suspect-ko.pptx` | pptx | KR | RRN 1, phone 1, email 1 | Text spread across two slides |
| `suspect-ko.hwpx` | hwpx | KR | RRN 1, phone 1, driver licence 1 | Hangul (HWPX) support. This is a minimal file built for the scanner, so the Hangul app may not open it |
| `archive-ko.zip` | zip (txt + xlsx inside) | KR | RRN 4, phone 4, email 3, card 3, business reg. no. 2, passport 1, driver licence 1, health insurance 1 | ZIP support: the `suspect-ko.txt` and `suspect-ko.xlsx` inside are scanned and their counts are added up per type (19 findings) |
| `archive-encrypted-ko.zip` | zip (password-protected) | KR | none: **unscannable** (`encrypted`) | **Unscannable demo.** A password-protected archive can't be opened, so it is marked "Not scanned · password", not clean. Password for opening it yourself: `fake-demo` (contains `suspect-ko.txt`) |
| `suspect-gdpr-ccpa-en.txt` | txt | All | IBAN 2, Steuer-ID 1, NIR 1, DNI 1, Codice Fiscale 1, BSN 1, PESEL 1, NINO 1, SSN 1, ITIN 1, MBI 1, US passport 1, ABA routing 1, US phone 1, email 1, US driver licence 1 | GDPR and CCPA identifiers (17 findings). Turn on those packs first |
| `clean-lookalikes-ko.txt` | txt | KR | **0** | RRN, card and business-number look-alikes whose check digits are wrong: no false positives |
| `suspect-jp.txt` | txt | JP | My Number 2, residence card 1, passport (JP) 1, driver's licence (JP) 1, basic pension 1, health insurance (JP) 1, phone (JP) 2, email 1 | Japanese APPI identifiers (10 findings), marked SAMPLE / サンプル / 가짜 데이터. One My Number, the residence card and the mobile number are written in full-width characters (`２７１８－…`, `０９０ー…`). The corporate number in the last line is **not** counted: that pattern is off by default |
| `suspect-jp-corporate-on.txt` | txt | JP + corporate number on | same as `suspect-jp.txt` + corporate number 1 | Same text, checked with the default-off Corporate Number pattern turned on (Settings → Patterns) |
| `clean-lookalikes-jp.txt` | txt | JP | **0** | A My Number with a wrong check digit, valid-checksum 12-digit order and tracking numbers (nearest context word is 注文番号 / 追跡番号), a product code shaped like a passport number with no passport keyword, dates, a toll-free 0120 number, and a corporate number (off by default) |
| `clean-lookalikes-en.txt` | txt | All | **0** | A bad IBAN checksum, SSN areas that are never issued (000, 666), and an 11-digit number with no keyword nearby |
| `reupload/v1/customer-list.xlsx` | xlsx | KR | RRN 3 | Upload this first |
| `reupload/v2/customer-list.xlsx` | xlsx | KR | RRN 1 | Then upload this, with the **same file name**, to the same issue. The comment shows the change (RRN 3 → 1) |
| `false-positive-order-ko.txt` | txt | KR | card 1 | An order number that happens to pass the card Luhn check. Register it as an exception |

`expected.json` holds the same counts as pattern IDs, the expected error code (`error`) for files that must be unscannable, and `optIn` for default-off patterns turned on for that check. The verifier and the test read them from there.

### Size-limit demo (not committed)

The app skips files over 5 MB (`size_exceeded`). You can generate one locally with `--large`. It is written to `samples/demo/large/`, which is git-ignored:

```sh
node scripts/make-demo-samples.js --large   # → samples/demo/large/oversize-5mb.txt (~5.1 MB)
```

## Regenerate and verify

The generator gives the same output every time: fixed ZIP timestamps and no randomness. The test checks that the committed files match the generator byte for byte.

```sh
node scripts/make-demo-samples.js            # rewrite samples/demo/
node scripts/verify-demo-samples.js          # scan each file with the real parsers + engine
npm test                                     # includes tests/demoSamples.test.js
```

The generator only needs `jszip`, which is installed as a dependency of `mammoth`. If your checkout has no `node_modules`, point `NODE_PATH` at a checkout that has one:

```sh
NODE_PATH=/path/to/pii-scanner-jira/node_modules node scripts/make-demo-samples.js
```

Notes:
- The Office files (xlsx, docx, pptx) are minimal OOXML packages. The app's parsers read them, but they were not opened in Microsoft Office.
- The PDF is about 1 KB with no padding. The app's PDF parser handles PDFs under 4 KB (it passes pdf-parse a copy that starts at offset 0; see `src/parsers/pdf.js`).
- The encrypted ZIP is written by the generator itself (ZipCrypto, stored), because JSZip can't encrypt. Standard tools such as `unzip -P fake-demo` open it.
- No binary `.hwp` sample is included. Building a valid OLE2 HWP by hand isn't practical, so the HWPX sample covers Hangul.
