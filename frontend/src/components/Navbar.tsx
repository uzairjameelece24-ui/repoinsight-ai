"use client";

import { ArrowRight, BookOpen, Code2, Layers, Sparkles } from "lucide-react";
import { GITHUB_REPO_LINK } from "@/lib/api";

interface NavbarProps {
  onTryDemo: () => void;
}

export function Navbar({ onTryDemo }: NavbarProps) {
  return (
    <header className="sticky top-0 z-50 w-full border-b border-slate-200/70 bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between px-4 py-3.5 sm:px-6">
        {/* Brand */}
        <a href="#" className="group flex items-center gap-2.5 focus:outline-none">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#0f172a] text-orange-400 shadow-sm transition-transform duration-200 group-hover:scale-105">
            <Code2 className="h-4 w-4" strokeWidth={2.2} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[17px] font-semibold tracking-tight text-[#0f172a]">
              Repo<span className="text-[#ea580c]">Insight</span>
            </span>
            <span className="rounded-md border border-orange-200/80 bg-[#fff3e8] px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-[#c2410c]">
              AI
            </span>
          </div>
        </a>

        {/* Right Nav */}
        <nav className="flex items-center gap-2 sm:gap-3">
          <a
            href="#examples"
            className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100/80 hover:text-slate-900 md:inline-flex"
          >
            <Layers className="h-3.5 w-3.5 text-slate-400" />
            Examples
          </a>
          <a
            href="#how-it-works"
            className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100/80 hover:text-slate-900 md:inline-flex"
          >
            <BookOpen className="h-3.5 w-3.5 text-slate-400" />
            How it works
          </a>

          <button
            type="button"
            onClick={onTryDemo}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-[#0f172a] shadow-2xs transition-all hover:border-orange-200 hover:bg-orange-50/50 sm:px-4 sm:py-2 sm:text-sm"
          >
            <Sparkles className="h-3.5 w-3.5 text-[#ea580c]" />
            <span>Try the demo</span>
          </button>

          <a
            href={GITHUB_REPO_LINK}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full bg-[#0f172a] px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition-all hover:bg-[#1e293b] sm:px-4 sm:py-2 sm:text-sm"
          >
            <span>GitHub</span>
            <ArrowRight className="h-3.5 w-3.5 text-orange-300" />
          </a>
        </nav>
      </div>
    </header>
  );
}

