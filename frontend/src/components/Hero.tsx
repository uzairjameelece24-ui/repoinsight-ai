"use client";

import { ArrowRight, FileCode2, Sparkles } from "lucide-react";

interface HeroProps {
  onAnalyzeClick: () => void;
  onTryDemo: () => void;
}

export function Hero({ onAnalyzeClick, onTryDemo }: HeroProps) {
  return (
    <section className="mx-auto max-w-[1200px] px-4 pt-12 pb-12 sm:px-6 sm:pt-16 sm:pb-16 lg:pt-20">
      <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12 lg:gap-8">
        {/* Left Column */}
        <div className="lg:col-span-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-orange-200/80 bg-[#fff2e6] px-3.5 py-1 font-mono text-[11px] font-medium tracking-[0.12em] text-[#c2410c] uppercase shadow-2xs">
            <Sparkles className="h-3.5 w-3.5 text-[#ea580c]" />
            <span>ASK ANY CODEBASE</span>
          </div>

          <h1 className="mt-6 font-serif text-5xl leading-[1.03] font-normal tracking-[-0.02em] text-[#0f172a] sm:text-6xl lg:text-[66px]">
            Understand Any Repo in Seconds.
          </h1>

          <p className="mt-6 max-w-xl text-base leading-relaxed text-slate-600 sm:text-[17px]">
            Paste a GitHub URL. We clone it, chunk the code language-aware, index it
            in ChromaDB, and answer your questions with exact file and line
            citations, powered by Groq.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3.5">
            <button
              type="button"
              onClick={onAnalyzeClick}
              className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#0f172a] px-6 py-3 text-sm font-medium text-white shadow-sm transition-all hover:-translate-y-0.5 hover:bg-[#1e293b] hover:shadow-md"
            >
              <span>Analyze a Repo</span>
              <ArrowRight className="h-4 w-4 text-orange-300" />
            </button>

            <a
              href="#how-it-works"
              className="inline-flex items-center justify-center rounded-full border border-slate-200/90 bg-white/90 px-6 py-3 text-sm font-medium text-[#0f172a] shadow-2xs transition-all hover:border-slate-300 hover:bg-white"
            >
              How It Works
            </a>
          </div>
        </div>

        {/* Right Column — Glowing Citation Orb + Live Demo Card */}
        <div className="flex flex-col items-center justify-center gap-7 sm:flex-row lg:col-span-6 lg:justify-end">
          {/* Glowing Circle */}
          <div className="flex flex-col items-center">
            <div className="relative flex h-28 w-28 items-center justify-center">
              {/* Soft pink/purple aura */}
              <div
                aria-hidden="true"
                className="absolute -inset-5 rounded-full bg-gradient-to-tr from-pink-300/65 via-fuchsia-300/55 to-purple-300/65 blur-2xl"
              />
              <div className="relative flex h-24 w-24 items-center justify-center rounded-full border border-purple-100 bg-white shadow-[0_12px_36px_-8px_rgba(147,51,234,0.28)]">
                <div className="flex h-12 w-12 items-center justify-center rounded-full border-[1.5px] border-purple-500/75 text-purple-600">
                  <FileCode2 className="h-5 w-5" strokeWidth={1.6} />
                </div>
              </div>
            </div>
            <span className="mt-3.5 font-mono text-xs font-medium tracking-tight text-slate-600">
              Citation-Aware RAG
            </span>
          </div>

          {/* Live Demo Card */}
          <div className="w-full max-w-[335px] rounded-[22px] border border-slate-100 bg-white p-4 shadow-[0_22px_55px_-18px_rgba(15,23,42,0.14)]">
            <div
              onClick={onTryDemo}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") onTryDemo();
              }}
              className="group cursor-pointer rounded-2xl border border-slate-100 bg-slate-50/75 p-4 transition-colors hover:border-orange-200/80 hover:bg-orange-50/30"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-medium text-[#ea580c]">
                  Live Demo
                </span>
                <span className="font-mono text-[11px] text-slate-400 transition-colors group-hover:text-[#ea580c]">
                  pallets/flask →
                </span>
              </div>
              <p className="mt-2 text-[13px] leading-relaxed text-slate-500 italic">
                Paste any public GitHub URL or launch our pre-indexed Flask repo
                to explore architecture with exact line-level citations...
              </p>
            </div>

            <div className="mt-3.5 flex items-center justify-between gap-3 px-1 pt-1">
              <span className="text-xs leading-tight font-medium text-slate-500">
                Supported:
              </span>
              <span className="rounded-lg border border-slate-200/70 bg-slate-100/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-600">
                Python, JS/TS, Java, Go, C++ ...
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

