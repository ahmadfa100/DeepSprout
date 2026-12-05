import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  attachmentPdf, bookmarksPdf, compressedActionPdf, fontsAndImagesPdf, linkedPdf, linkWithAction,
  scannedPdf, simplePdf, textPdf
} from './institution-pdf-fixtures.mjs';

const web = process.env.DEEPSPROUT_TEST_WEB_DLL || fileURLToPath(new URL(
  '../src/DeepSprout.Web/bin/Debug/net10.0/DeepSprout.Web.dll',import.meta.url));
const fixture = name => readFileSync(new URL(`./fixtures/institution-evidence/${name}.pdf`,import.meta.url));
const accepted = 0, invalid = 1, encrypted = 2, active = 3, attachment = 4, unsafeLink = 5, limit = 6;

for (const [name,bytes,expected] of [
  ['text-only PDF with security terms in body text', textPdf, accepted],
  ['genuine Word export with hyperlink and embedded font', fixture('word-export'), accepted],
  ['web and mailto links, comments, and internal opening action', linkedPdf, accepted],
  ['internal bookmarks', bookmarksPdf, accepted],
  ['named page navigation at open', simplePdf('/OpenAction << /S /Named /N /NextPage >>'), accepted],
  ['synthetic scanned certificate', scannedPdf, accepted],
  ['fonts and images', fontsAndImagesPdf, accepted],
  ['digitally signed certificate', fixture('signed-certificate'), accepted],
  ['safe action in a compressed object stream', compressedActionPdf('<< /S /URI /URI (https://example.test/) >>'), accepted],
  ['escaped JavaScript action name in a compressed stream', compressedActionPdf('<< /S /Java#53cript /JS () >>'), active],
  ['Launch action', linkWithAction('<< /S /Launch /F (synthetic-target) >>'), active],
  ['non-navigation automatic action', simplePdf('/OpenAction << /S /URI /URI (https://example.test/) >>'), active],
  ['non-navigation named action', simplePdf('/OpenAction << /S /Named /N /Print >>'), active],
  ['automatic page event', simplePdf('/AA << /O << /S /JavaScript /JS () >> >>'), active],
  ['non-navigation action chained after a link', linkWithAction('<< /S /URI /URI (https://example.test/) /Next << /S /Launch /F (fixture) >> >>'), active],
  ['external document action', linkWithAction('<< /S /GoToR /F (synthetic-target.pdf) /D [0 /Fit] >>'), active],
  ['unsupported active multimedia', linkWithAction('<< /S /Rendition >>'), active],
  ['unsafe URI scheme', linkWithAction('<< /S /URI /URI (file:///example.test/document) >>'), unsafeLink],
  ['attachment name tree', attachmentPdf, attachment],
  ['password-protected PDF', fixture('password-protected'), encrypted],
  ['corrupted PDF with retained framing', Buffer.from(simplePdf().toString().replace('/Kids [3 0 R]', '/Kids [9 0 R]')), invalid],
  ['renamed non-PDF', Buffer.from('This is a text document.'), invalid],
  ['oversized PDF', Buffer.concat([simplePdf(),Buffer.alloc(5*1024*1024,0x20)]), limit]
]) {
  test(name, () => {
    const result = spawnSync('dotnet',[web,'--inspect-institution-pdf'],{input:bytes,timeout:10_000});
    assert.ifError(result.error);
    assert.equal(result.status,expected,result.stderr?.toString());
  });
}
