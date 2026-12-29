"use client";

import React, { useEffect, useRef, useState } from "react";
import { Bold, Building2, Italic, Link2, List, ListOrdered, RemoveFormatting, Strikethrough, Underline } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cleanEmailHtml, EMAIL_CONTENT_CLASSES, htmlHasText, safeHref } from "@/lib/email-html";

type Command = "bold" | "italic" | "underline" | "strikeThrough" | "insertUnorderedList" | "insertOrderedList";

const TOOLS: { cmd: Command; label: string; keys?: string; icon: typeof Bold }[] = [
  { cmd: "bold", label: "Bold", keys: "⌘B", icon: Bold },
  { cmd: "italic", label: "Italic", keys: "⌘I", icon: Italic },
  { cmd: "underline", label: "Underline", keys: "⌘U", icon: Underline },
  { cmd: "strikeThrough", label: "Strikethrough", icon: Strikethrough },
  { cmd: "insertUnorderedList", label: "Bulleted list", icon: List },
  { cmd: "insertOrderedList", label: "Numbered list", icon: ListOrdered },
];

/**
 * A small formatted-text editor for email messages: bold, italic, underline, strikethrough,
 * lists, links and {company}. Reports clean HTML (see cleanEmailHtml) on every change.
 * Uncontrolled: `initialHtml` is read once when it mounts.
 */
export function RichTextEditor({
  id,
  initialHtml = "",
  onChange,
  placeholder,
}: {
  id?: string;
  initialHtml?: string;
  onChange: (html: string) => void;
  placeholder?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const [active, setActive] = useState<Partial<Record<Command, boolean>>>({});
  const [empty, setEmpty] = useState(!htmlHasText(initialHtml));
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    if (ref.current) ref.current.innerHTML = cleanEmailHtml(initialHtml);
    // Read once: the editor owns its content after mounting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Light up the toolbar buttons for the formatting under the cursor.
  useEffect(() => {
    const update = () => {
      const el = ref.current;
      const sel = document.getSelection();
      if (!el || !sel?.rangeCount || !el.contains(sel.anchorNode)) return;
      const next: Partial<Record<Command, boolean>> = {};
      for (const t of TOOLS) next[t.cmd] = document.queryCommandState(t.cmd);
      setActive(next);
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);

  const report = () => {
    const html = cleanEmailHtml(ref.current?.innerHTML ?? "");
    setEmpty(!htmlHasText(html));
    onChange(html);
  };

  const run = (cmd: string, value?: string) => {
    ref.current?.focus();
    document.execCommand(cmd, false, value);
    report();
  };

  const saveSelection = () => {
    const sel = document.getSelection();
    savedRange.current = sel?.rangeCount && ref.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  };

  const restoreSelection = () => {
    ref.current?.focus();
    const sel = document.getSelection();
    if (savedRange.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
  };

  const addLink = () => {
    const href = safeHref(linkUrl);
    if (!href) {
      setLinkError("Enter a web address (https://…) or an email address.");
      return;
    }
    restoreSelection();
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed) {
      // No text selected: the address itself becomes the link text.
      const text = linkUrl.trim().replace(/^mailto:/i, ""); // as typed, not the normalised address
      document.execCommand("insertHTML", false, `<a href="${href.replace(/"/g, "&quot;")}">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</a>&nbsp;`);
    } else {
      document.execCommand("createLink", false, href);
    }
    report();
    setLinkOpen(false);
    setLinkUrl("");
    setLinkError(null);
  };

  const keep = (e: React.MouseEvent) => e.preventDefault(); // keep the text selection when clicking a tool

  return (
    <div className="rounded-md border border-input bg-white shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-slate-200 px-1.5 py-1" role="toolbar" aria-label="Formatting">
        {TOOLS.map((t, i) => (
          <React.Fragment key={t.cmd}>
            {i === 4 && <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden />}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={`size-7 ${active[t.cmd] ? "bg-slate-200 text-slate-900" : "text-slate-600"}`}
              title={t.keys ? `${t.label} (${t.keys})` : t.label}
              aria-label={t.label}
              aria-pressed={!!active[t.cmd]}
              onMouseDown={keep}
              onClick={() => run(t.cmd)}
            >
              <t.icon className="size-3.5" />
            </Button>
          </React.Fragment>
        ))}
        <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={`size-7 ${linkOpen ? "bg-slate-200 text-slate-900" : "text-slate-600"}`}
          title="Link"
          aria-label="Link"
          onMouseDown={keep}
          onClick={() => {
            saveSelection();
            setLinkError(null);
            setLinkOpen((o) => !o);
          }}
        >
          <Link2 className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 text-slate-600"
          title="Clear formatting"
          aria-label="Clear formatting"
          onMouseDown={keep}
          onClick={() => {
            run("removeFormat");
            run("unlink");
          }}
        >
          <RemoveFormatting className="size-3.5" />
        </Button>
        <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[12px] text-slate-600"
          title="Insert {company}: each email gets its company's name here"
          onMouseDown={keep}
          onClick={() => run("insertText", "{company}")}
        >
          <Building2 className="size-3.5" />
          Company name
        </Button>
      </div>
      {linkOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-2 py-1.5">
          <Input
            autoFocus
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addLink();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setLinkOpen(false);
              }
            }}
            placeholder="https://example.com or name@example.com"
            className="h-7 flex-1 min-w-[220px] text-[12.5px] md:text-[12.5px]"
            aria-label="Link address"
          />
          <Button type="button" size="sm" className="h-7 text-[12px]" onClick={addLink}>
            Add link
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-7 text-[12px]" onClick={() => setLinkOpen(false)}>
            Cancel
          </Button>
          {linkError && <p className="basis-full text-[11.5px] text-rose-600">{linkError}</p>}
        </div>
      )}
      <div className="relative">
        {empty && placeholder && (
          <div className="pointer-events-none absolute inset-x-3 top-2 whitespace-pre-wrap text-[13px] text-slate-400" aria-hidden>
            {placeholder}
          </div>
        )}
        <div
          id={id}
          ref={ref}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label="Message"
          onInput={report}
          onBlur={report}
          onPaste={(e) => {
            // Keep simple formatting from Word, Docs or a web page, drop the rest.
            e.preventDefault();
            const html = e.clipboardData.getData("text/html");
            const text = e.clipboardData.getData("text/plain");
            if (html) document.execCommand("insertHTML", false, cleanEmailHtml(html));
            else document.execCommand("insertText", false, text);
            report();
          }}
          className={`min-h-[180px] max-h-[360px] overflow-y-auto px-3 py-2 text-[13px] leading-relaxed text-slate-800 outline-none ${EMAIL_CONTENT_CLASSES}`}
        />
      </div>
    </div>
  );
}
