import { zipStore, type ZipEntry } from './zip';
import type { ExportBook } from './text';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function chapterTitle(chapter: { idx: number; title: string | null }): string {
  const title = chapter.title?.trim();
  return `第${chapter.idx}章${title ? ` ${title}` : ''}`;
}

function chapterXhtml(chapter: { idx: number; title: string | null; content: string }): string {
  const paragraphs = chapter.content
    .trim()
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => `    <p>${escapeXml(line.trim())}</p>`)
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>${escapeXml(chapterTitle(chapter))}</title>
    <link rel="stylesheet" type="text/css" href="style.css" />
  </head>
  <body>
    <h1>${escapeXml(chapterTitle(chapter))}</h1>
${paragraphs}
  </body>
</html>`;
}

const STYLE_CSS = `body { font-family: serif; line-height: 1.7; margin: 1.2em; }
h1 { font-size: 1.2em; margin: 1em 0; }
p { text-indent: 2em; margin: 0.4em 0; }`;

/** EPUB 3（也带 nav，兼容阅读器）。mimetype 必须是第一个且不压缩。 */
export function buildEpub(book: ExportBook): Uint8Array {
  const encoder = new TextEncoder();
  const uuid = `urn:uuid:${'0'.repeat(8)}-book-${Date.now()}`;
  const entries: ZipEntry[] = [];
  entries.push({ name: 'mimetype', data: encoder.encode('application/epub+zip') });
  entries.push({
    name: 'META-INF/container.xml',
    data: encoder.encode(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`),
  });

  const chapterFiles = book.chapters.map((chapter) => ({
    href: `chapter-${chapter.idx}.xhtml`,
    id: `chapter${chapter.idx}`,
    title: chapterTitle(chapter),
    xhtml: chapterXhtml(chapter),
  }));

  entries.push({
    name: 'OEBPS/style.css',
    data: encoder.encode(STYLE_CSS),
  });
  for (const file of chapterFiles) {
    entries.push({ name: `OEBPS/${file.href}`, data: encoder.encode(file.xhtml) });
  }

  entries.push({
    name: 'OEBPS/nav.xhtml',
    data: encoder.encode(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN">
  <head><meta charset="utf-8" /><title>目录</title></head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>目录</h1>
      <ol>
${chapterFiles.map((file) => `        <li><a href="${file.href}">${escapeXml(file.title)}</a></li>`).join('\n')}
      </ol>
    </nav>
  </body>
</html>`),
  });

  entries.push({
    name: 'OEBPS/toc.ncx',
    data: encoder.encode(`<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(uuid)}" /></head>
  <docTitle><text>${escapeXml(book.title)}</text></docTitle>
  <navMap>
${chapterFiles
  .map(
    (file, index) => `    <navPoint id="nav${index + 1}" playOrder="${index + 1}">
      <navLabel><text>${escapeXml(file.title)}</text></navLabel>
      <content src="${file.href}" />
    </navPoint>`
  )
  .join('\n')}
  </navMap>
</ncx>`),
  });

  entries.push({
    name: 'OEBPS/content.opf',
    data: encoder.encode(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(uuid)}</dc:identifier>
    <dc:title>${escapeXml(book.title)}</dc:title>
    <dc:language>zh-CN</dc:language>
    <dc:creator>${escapeXml(book.author ?? '小说工坊')}</dc:creator>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />
    <item id="css" href="style.css" media-type="text/css" />
${chapterFiles
  .map(
    (file) =>
      `    <item id="${file.id}" href="${file.href}" media-type="application/xhtml+xml" />`
  )
  .join('\n')}
  </manifest>
  <spine toc="ncx">
${chapterFiles.map((file) => `    <itemref idref="${file.id}" />`).join('\n')}
  </spine>
</package>`),
  });

  return zipStore(entries);
}