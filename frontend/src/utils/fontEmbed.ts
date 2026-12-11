/**
 * html-to-image không đọc được stylesheet font Google (khác origin) nên ảnh xuất ra bị dùng font
 * dự phòng của máy. Tự tải CSS font + file font (chỉ bộ chữ Việt & Latin), đổi sang data URL rồi
 * truyền vào tùy chọn `fontEmbedCSS`. Tải 1 lần, dùng lại cho mọi lần xuất ảnh.
 */
let cached: Promise<string | null> | null = null;

const KEEP_SUBSETS = ['vietnamese', 'latin'];

async function toDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Font ${res.status}`);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function build(): Promise<string | null> {
  const link = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href*="fonts.googleapis.com"]');
  if (!link) return null;
  const res = await fetch(link.href);
  if (!res.ok) return null;
  const css = await res.text();

  // Google trả từng khối "/* subset */ @font-face {...}" -> chỉ giữ subset cần cho tiếng Việt
  const blocks = css.split(/(?=\/\*\s*[\w-]+\s*\*\/)/).filter((b) => {
    const m = b.match(/\/\*\s*([\w-]+)\s*\*\//);
    return !m || KEEP_SUBSETS.includes(m[1]);
  });

  const out = await Promise.all(
    blocks.map(async (block) => {
      const urls = [...block.matchAll(/url\((['"]?)(https:[^'")]+)\1\)/g)].map((m) => m[2]);
      let result = block;
      for (const u of urls) result = result.replace(u, await toDataUrl(u));
      return result;
    })
  );
  return out.join('\n');
}

export function getFontEmbedCss(): Promise<string | null> {
  if (!cached) {
    cached = build().catch((err) => {
      console.warn('Không nhúng được font vào ảnh:', err);
      cached = null; // lần sau thử lại
      return null;
    });
  }
  return cached;
}
