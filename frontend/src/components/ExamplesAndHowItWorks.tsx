"use client";

import { ArrowRight, Cpu, FolderGit2, Layers, MessageSquareCode } from "lucide-react";

interface ExamplesAndHowItWorksProps {
  onSelectExample: (url: string) => void;
  onTryDemo: () => void;
}

const EXAMPLE_REPOS = [
  {
    name: "pallets/flask",
    url: "https://github.com/pallets/flask",
    tag: "PRE-INDEXED DEMO",
    lang: "Python",
    description:
      "Lightweight WSGI web framework. Instant answers with zero wait time on startup.",
    isDemo: true,
  },
  {
    name: "tiangolo/fastapi",
    url: "https://github.com/tiangolo/fastapi",
    tag: "WEB FRAMEWORK",
    lang: "Python",
    description:
      "Explore dependency injection, Pydantic validation, and OpenAPI schema generation.",
    isDemo: false,
  },
  {
    name: "encode/uvicorn",
    url: "https://github.com/encode/uvicorn",
    tag: "ASGI SERVER",
    lang: "Python",
    description:
      "Inspect the ASGI event loop, HTTP protocol parsers, and worker lifecycle.",
    isDemo: false,
  },
];

const HOW_IT_WORKS_STEPS = [
  {
    step: "01",
    title: "Clone",
    description:
      "Performs a shallow depth=1 git clone while enforcing a 50 MB size cap and filtering out binaries and lockfiles.",
    icon: FolderGit2,
  },
  {
    step: "02",
    title: "Chunk",
    description:
      "Splits source files language-aware via LangChain while tracking exact 1-indexed start and end line numbers.",
    icon: Layers,
  },
  {
    step: "03",
    title: "Embed",
    description:
      "Encodes chunks locally with all-MiniLM-L6-v2 SentenceTransformers and stores vectors in ChromaDB.",
    icon: Cpu,
  },
  {
    step: "04",
    title: "Answer",
    description:
      "Retrieves the top-k matching snippets and calls Groq Llama 3.1 to generate grounded answers with GitHub links.",
    icon: MessageSquareCode,
  },
];

export function ExamplesAndHowItWorks({
  onSelectExample,
  onTryDemo,
}: ExamplesAndHowItWorksProps) {
  return (
    <>
      {/* Examples Section */}
      <section id="examples" className="mx-auto max-w-[1200px] px-4 py-12 sm:px-6">
        <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
          <div>
            <span className="font-mono text-[11px] font-semibold tracking-[0.14em] text-[#ea580c] uppercase">
              CURATED EXAMPLES
            </span>
            <h2 className="mt-1.5 font-serif text-3xl font-normal tracking-tight text-[#0f172a] sm:text-4xl">
              Try Popular Open-Source Repos
            </h2>
          </div>
          <p className="text-sm text-slate-500">
            Click any repository to load it into the analyzer.
          </p>
        </div>

        <div className="mt-7 grid grid-cols-1 gap-5 md:grid-cols-3">
          {EXAMPLE_REPOS.map((repo) => (
            <button
              key={repo.name}
              type="button"
              onClick={() => (repo.isDemo ? onTryDemo() : onSelectExample(repo.url))}
              className="group flex cursor-pointer flex-col justify-between rounded-2xl border border-slate-200/80 bg-white/95 p-5 text-left shadow-2xs transition-all hover:-translate-y-0.5 hover:border-orange-200 hover:shadow-md"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider ${
                      repo.isDemo
                        ? "border border-orange-200 bg-[#fff3e8] text-[#c2410c]"
                        : "border border-slate-200 bg-slate-50 text-slate-600"
                    }`}
                  >
                    {repo.tag}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {repo.lang}
                  </span>
                </div>
                <h3 className="mt-3 font-mono text-base font-semibold text-[#0f172a] group-hover:text-[#c2410c]">
                  {repo.name}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
                  {repo.description}
                </p>
              </div>

              <div className="mt-4 inline-flex items-center gap-1.5 font-mono text-xs font-medium text-[#0f172a] group-hover:text-[#ea580c]">
                <span>{repo.isDemo ? "Launch instant demo" : "Load repository URL"}</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* How It Works Section */}
      <section id="how-it-works" className="mx-auto max-w-[1200px] px-4 pt-8 pb-20 sm:px-6">
        <div className="text-center sm:text-left">
          <span className="font-mono text-[11px] font-semibold tracking-[0.14em] text-[#ea580c] uppercase">
            ARCHITECTURE
          </span>
          <h2 className="mt-1.5 font-serif text-3xl font-normal tracking-tight text-[#0f172a] sm:text-4xl">
            How RepoInsight Works
          </h2>
        </div>

        <div className="mt-7 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {HOW_IT_WORKS_STEPS.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.step}
                className="rounded-2xl border border-slate-200/80 bg-white/95 p-6 shadow-2xs transition-all hover:-translate-y-0.5 hover:shadow-md"
              >
                <div className="flex items-center justify-between">
                  <span className="rounded-lg border border-orange-200/80 bg-[#fff3e8] px-2.5 py-1 font-mono text-xs font-semibold text-[#c2410c]">
                    {item.step}
                  </span>
                  <div className="flex h-9 w-9 items-center justify-center rounded-full border border-purple-100 bg-purple-50/70 text-purple-600">
                    <Icon className="h-4 w-4" strokeWidth={1.8} />
                  </div>
                </div>
                <h3 className="mt-4 text-lg font-semibold text-[#0f172a]">
                  {item.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-500">
                  {item.description}
                </p>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}

