export const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
  ogv: 'video/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', pdf: 'application/pdf',
};
// Active content (html, svg scripts...) must never run with our origin: everything
// not listed above is sent as text/plain or octet-stream.
const TEXT = /^(txt|md|log|csv|tsv|json|ya?ml|toml|ini|conf|cfg|sh|py|js|ts|c|h|cpp|hpp|rs|go|java|html?|xml|css)$/;
export const extOf = (p) => (/\.([^./]+)$/.exec(p)?.[1] ?? '').toLowerCase();
export function mimeOf(p) {
  const e = extOf(p);
  return MIME[e] ?? (TEXT.test(e) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
}
