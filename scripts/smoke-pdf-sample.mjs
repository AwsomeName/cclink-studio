export function manual() {
  const content = 'BT /F1 16 Tf 20 80 Td (U1.6 SDA pin - REF742) Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 130] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream',
  ]
  let doc = '%PDF-1.4\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n'
  objects.forEach((item, i) => {
    xref += String(doc.length).padStart(10, '0') + ' 00000 n \n'
    doc += i + 1 + ' 0 obj\n' + item + '\nendobj\n'
  })
  return doc + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + doc.length + '\n%%EOF\n'
}
