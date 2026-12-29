/**
 * The formatting an email message may carry (same allowlist the server enforces):
 * bold, italic, underline, strikethrough, lists, quotes, paragraphs, line breaks and
 * https/mailto links. Everything else is unwrapped to its text.
 */
const KEEP = new Set(["p", "div", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "blockquote"]);
const RENAME: Record<string, string> = { strike: "s", del: "s", h1: "p", h2: "p", h3: "p", h4: "p", h5: "p", h6: "p" };

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, "&nbsp;");
const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A safe link target, or null. Bare "example.com" becomes https://example.com. */
export function safeHref(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^mailto:[^\s"<>]+$/i.test(v)) return v;
  if (/^[^\s@"<>:/]+@[^\s@"<>]+\.[^\s@"<>]+$/.test(v)) return `mailto:${v}`;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

function walk(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent ?? "");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  const name = el.tagName.toLowerCase();
  if (["script", "style", "head", "title", "meta", "link", "template", "iframe", "object"].includes(name)) return "";
  const inner = Array.from(el.childNodes).map(walk).join("");
  // Word / Docs mark bold and italic with styles on spans.
  const style = (el.getAttribute("style") ?? "").toLowerCase();
  if (name === "a") {
    const href = safeHref(el.getAttribute("href") ?? "");
    return href ? `<a href="${escapeAttr(href)}">${inner}</a>` : inner;
  }
  if (name === "br") return "<br>";
  const tag = RENAME[name] ?? name;
  if (KEEP.has(tag)) return `<${tag}>${inner}</${tag}>`;
  let out = inner;
  if (name === "span" && out) {
    if (/font-weight:\s*(bold|[6-9]00)/.test(style)) out = `<b>${out}</b>`;
    if (/font-style:\s*italic/.test(style)) out = `<i>${out}</i>`;
    if (/text-decoration[^;]*underline/.test(style)) out = `<u>${out}</u>`;
  }
  return out;
}

/** Any HTML (the editor's, or pasted from Word) → only the allowed formatting. */
export function cleanEmailHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  return Array.from(doc.body.childNodes).map(walk).join("");
}

/** Whether the message has any words (not just empty lines). */
export function htmlHasText(html: string): boolean {
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;|\s/gi, "").length > 0;
}

/** {company} → the company's name, escaped, for the preview. */
export function personalizeHtml(html: string, company: string): string {
  return html.replace(/\{company\}/gi, () => escapeText(company));
}

/** Lists, quotes and links inside the editor and the preview (Tailwind resets them). */
export const EMAIL_CONTENT_CLASSES =
  "[&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-0 [&_blockquote]:border-l-2 [&_blockquote]:border-slate-300 [&_blockquote]:pl-3 [&_blockquote]:text-slate-600 [&_a]:text-teal-700 [&_a]:underline";
