import { deflateSync } from 'node:zlib';

const catalog = '<< /Type /Catalog /Pages 2 0 R';
const pages = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200]';
const stream = (content, attributes = '') =>
  Buffer.concat([Buffer.from(`<< /Length ${content.length} ${attributes} >>\nstream\n`),
    Buffer.from(content), Buffer.from('\nendstream')]);

export function pdfObjects(objects, trailer = '') {
  const chunks = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let length = chunks[0].length;
  for (const [index, object] of objects.entries()) {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${index+1} 0 obj\n`), Buffer.from(object), Buffer.from('\nendobj\n')]);
    chunks.push(chunk);
    length += chunk.length;
  }
  chunks.push(Buffer.from(`xref\n0 ${objects.length+1}\n0000000000 65535 f \n` +
    offsets.map(offset => String(offset).padStart(10,'0')+' 00000 n \n').join('') +
    `trailer\n<< /Size ${objects.length+1} /Root 1 0 R ${trailer} >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(chunks);
}

export const simplePdf = (extra = '') => pdfObjects([`${catalog} ${extra} >>`, pages,`${page} >>`]);

export const textPdf = pdfObjects([`${catalog} >>`,pages,
  `${page} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  stream('BT /F1 12 Tf 12 35 Td (Synthetic text: /JavaScript /AA /Launch) Tj ET')]);

// The same harmless terms can appear in strings, comments and regular document metadata.
export const linkedPdf = pdfObjects([`${catalog} /OpenAction 4 0 R >>`, pages,
  `${page} /Annots [5 0 R 6 0 R 7 0 R 8 0 R] >>`,
  '<< /S /GoTo /D [3 0 R /XYZ null null 0] >>',
  '<< /Type /Annot /Subtype /Link /Rect [10 10 40 20] /A 9 0 R >>',
  '<< /Subtype /Link /Rect [10 30 40 40] /A << /S /URI /URI (mailto:contact@example.test) >> >>',
  '<< /Subtype /Link /Rect [10 50 40 60] /Dest [3 0 R /Fit] >>',
  '<< /Subtype /Text /Rect [10 70 40 80] /Contents (Review the /JavaScript and /AA entries.) >>',
  '<< /S /URI /URI 10 0 R /Next << /S /GoTo /D [3 0 R /Fit] >> >>',
  '(https://example.test/guide)', '<< /Title (Synthetic /EmbeddedFile guide) >>'
], '/Info 11 0 R');

export const bookmarksPdf = pdfObjects([`${catalog} /Outlines 4 0 R >>`, pages, `${page} >>`,
  '<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 1 >>',
  '<< /Parent 4 0 R /Title (Certificate) /A << /S /GoTo /D [3 0 R /Fit] >> >>']);

const image = stream(deflateSync(Buffer.from([128,160,130, 180,200,170, 170,190,160, 200,220,190])),
  '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode');
export const scannedPdf = pdfObjects([`${catalog} >>`, pages,
  `${page} /Resources << /XObject << /Certificate 4 0 R >> >> /Contents 5 0 R >>`,
  image, stream('q 180 0 0 180 10 10 cm /Certificate Do Q')]);
export const fontsAndImagesPdf = pdfObjects([`${catalog} >>`, pages,
  `${page} /Resources << /XObject << /Certificate 4 0 R >> /Font << /F1 6 0 R >> >> /Contents 5 0 R >>`,
  image, stream('q 180 0 0 180 10 10 cm /Certificate Do Q BT /F1 12 Tf 12 35 Td (Certificate) Tj ET'),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']);

export const linkWithAction = action => pdfObjects([`${catalog} >>`,pages,
  `${page} /Annots [4 0 R] >>`, '<< /Subtype /Link /Rect [10 10 40 20] /A 5 0 R >>',action]);

export function compressedActionPdf(action) {
  const objects = [`${catalog} >>`,pages,`${page} /Annots [4 0 R] >>`,
    '<< /Subtype /Link /Rect [10 10 40 20] /A 5 0 R >>',
    null, stream(deflateSync(Buffer.from('5 0 '+action)), '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode')];
  let file = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n','latin1');
  const rows = [[0,0,65535]];
  for (const [n, object] of objects.entries()) {
    rows.push(object ? [1,file.length,0] : [2,6,0]);
    if (object) file = Buffer.concat([file,Buffer.from(`${n+1} 0 obj\n`),Buffer.from(object),Buffer.from('\nendobj\n')]);
  }
  const start = file.length;
  rows.push([1,start,0]);
  const xref = Buffer.alloc(rows.length*7);
  rows.forEach(([type,offset,generation],i) => {
    xref[i*7] = type;
    xref.writeUInt32BE(offset,i*7+1);
    xref.writeUInt16BE(generation,i*7+5);
  });
  return Buffer.concat([file,Buffer.from('7 0 obj\n'),
    stream(deflateSync(xref),'/Type /XRef /Size 8 /Root 1 0 R /W [1 4 2] /Filter /FlateDecode'),
    Buffer.from(`\nendobj\nstartxref\n${start}\n%%EOF\n`)]);
}

export const attachmentPdf = pdfObjects([`${catalog} /Names << /EmbeddedFiles 4 0 R >> >>`,pages,`${page} >>`,
  '<< /Names [(note.txt) 5 0 R] >>',
  '<< /Type /Filespec /F (note.txt) /EF << /F 6 0 R >> >>',stream('synthetic note','/Type /EmbeddedFile')]);
