"use client";

import { useState } from "react";
import { Code2 } from "lucide-react";
import { ExamplesAndHowItWorks } from "@/components/ExamplesAndHowItWorks";
import { Hero } from "@/components/Hero";
import { Navbar } from "@/components/Navbar";
import { RepoAnalyzer } from "@/components/RepoAnalyzer";
import { GITHUB_REPO_LINK } from "@/lib/api";

export default function HomePage() {
  const [demoSignal, setDemoSignal] = useState(0);
  const [presetRepoUrl, setPresetRepoUrl] = useState<{ url: string; seq: number } | null>(
    null
  );

  const scrollToAnalyzer = () => {
    document.getElementById("analyzer")?.scrollIntoView({ behavior: "smooth" });
  };

  const handleTryDemo = () => {
    setDemoSignal((prev) => prev + 1);
    scrollToAnalyzer();
  };

  const handleSelectExample = (url: string) => {
    setPresetRepoUrl((prev) => ({ url, seq: (prev?.seq ?? 0) + 1 }));
    scrollToAnalyzer();
  };

  return (
    <div className="flex min-h-screen flex-col">
      <Navbar onTryDemo={handleTryDemo} />

      <main className="flex-1">
        <Hero onAnalyzeClick={scrollToAnalyzer} onTryDemo={handleTryDemo} />
        <RepoAnalyzer demoSignal={demoSignal} presetRepoUrl={presetRepoUrl} />
        <ExamplesAndHowItWorks
          onSelectExample={handleSelectExample}
          onTryDemo={handleTryDemo}
        />
      </main>

      <footer className="border-t border-slate-200/70 bg-white/80 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1200px] flex-col items-center justify-between gap-3 px-4 py-6 text-xs text-slate-500 sm:flex-row sm:px-6">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0f172a] text-orange-400">
              <Code2 className="h-3 w-3" />
            </div>
            <span className="font-medium text-slate-700">RepoInsight AI</span>
            <span className="text-slate-300">•</span>
            <span>FastAPI, ChromaDB & Groq Llama 3.1</span>
          </div>
          <a
            href={GITHUB_REPO_LINK}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-slate-600 transition-colors hover:text-[#ea580c]"
          >
            github.com/uzairjameelece24-ui/repoinsight-ai
          </a>
        </div>
      </footer>
    </div>
  );
}

