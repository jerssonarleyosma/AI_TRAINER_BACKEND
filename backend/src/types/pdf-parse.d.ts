// Entrada de biblioteca de pdf-parse 1.1.1: evita el modo debug de index.js
// y conserva una importación estática que Vercel puede rastrear.
declare module 'pdf-parse/lib/pdf-parse.js' {
  import type parsePdf from 'pdf-parse';

  const parse: typeof parsePdf;
  export default parse;
}
