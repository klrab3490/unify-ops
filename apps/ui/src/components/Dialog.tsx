"use client";

import React from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  Dialog as DialogRoot,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * shadcn's DialogContent caps width with `sm:max-w-lg`, which beats a plain `max-w-*`
 * class, so each size maps to its own `sm:` class (written out so Tailwind generates them).
 */
const SIZES: Record<string, string> = {
  "max-w-md": "sm:max-w-md",
  "max-w-lg": "sm:max-w-lg",
  "max-w-xl": "sm:max-w-xl",
  "max-w-2xl": "sm:max-w-2xl",
  "max-w-3xl": "sm:max-w-3xl",
  "max-w-4xl": "sm:max-w-4xl",
  "max-w-5xl": "sm:max-w-5xl",
  "max-w-6xl": "sm:max-w-6xl",
};

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  /** Tailwind max-width class for the panel */
  size?: string;
  footer?: React.ReactNode;
  children?: React.ReactNode;
}

/**
 * Shared modal shell built on shadcn/ui's Dialog (Radix): focus trap, Escape and
 * outside-click to close, scroll lock, plus the app's header and footer chrome.
 */
export function Dialog({ open, onClose, title, description, icon, size = "max-w-2xl", footer, children }: DialogProps) {
  return (
    <DialogRoot open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={cn(
          "w-full max-h-[90dvh] flex flex-col gap-0 overflow-hidden p-0 rounded-2xl bg-white border-0 ring-1 ring-slate-900/5 shadow-[0_24px_64px_-16px_rgb(15_23_42/0.35)]",
          SIZES[size] ?? SIZES["max-w-2xl"]
        )}
        // Without a description Radix warns; pass undefined explicitly when there is none.
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <DialogHeader className="px-6 pt-5 pb-4 pr-12 flex-row items-start gap-3 border-b border-slate-100 text-left">
          {icon && (
            <div className="mt-0.5 w-9 h-9 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center flex-shrink-0">
              {icon}
            </div>
          )}
          <div className="min-w-0">
            <DialogTitle className="text-[15px] font-semibold leading-normal tracking-tight text-slate-900 truncate">{title}</DialogTitle>
            {description && <DialogDescription className="text-[13px] text-slate-500 mt-0.5">{description}</DialogDescription>}
          </div>
        </DialogHeader>

        {children}

        {footer && (
          <DialogFooter className="px-6 py-3.5 bg-slate-50/80 border-t border-slate-100 flex-row items-center justify-end gap-2">
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </DialogRoot>
  );
}

/**
 * Class strings for elements that must look like a button but can't be one
 * (e.g. a download <a>). Prefer <Button variant=…> from "@/components/ui/button".
 */
export const buttonStyles = {
  primary: buttonVariants({ variant: "default" }),
  secondary: buttonVariants({ variant: "outline" }),
  ghost: buttonVariants({ variant: "ghost", size: "sm" }),
  danger: buttonVariants({ variant: "destructive" }),
};
