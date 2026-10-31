# Graph Report - kyoshi  (2026-10-30)

## Corpus Check
- Corpus is ~38,113 words - fits in a single context window. You may not need a graph.

## Summary
- 428 nodes · 997 edges · 14 communities (11 shown, 3 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 27 edges (avg confidence: 0.86)
- Token cost: 14,000 input · 2,600 output

## Community Hubs (Navigation)
- Shared Types & Notebook Model
- OMP RPC & Turn Protocol
- CLI & HTTP Server
- Build Tooling Config
- Host Tools & Grading
- Math Content Parsing
- Kyoshi Design Concepts
- Notebook Storage & Markdown
- Markdown Rendering UI
- OMP Process Manager
- TypeScript Config
- Runtime Dependencies
- Web Shell & Theming

## God Nodes (most connected - your core abstractions)
1. `TurnRunner` - 34 edges
2. `OmpProcess` - 23 edges
3. `Cell` - 22 edges
4. `App()` - 19 edges
5. `startServer()` - 17 edges
6. `Notebook` - 17 edges
7. `newId()` - 16 edges
8. `react` - 15 edges
9. `NotebookStore` - 14 edges
10. `compilerOptions` - 14 edges

## Surprising Connections (you probably didn't know these)
- `makeRunner()` --calls--> `NotebookStore`  [EXTRACTED]
  test/turns.test.ts → src/server/store.ts
- `runOnce()` --calls--> `runHostTool()`  [EXTRACTED]
  test/fixtures/capture.ts → src/server/tools.ts
- `Markdown` --calls--> `transformMathDelimiters()`  [EXTRACTED]
  web/src/md/Markdown.tsx → src/shared/math/math-delims.ts
- `AskAnchor` --references--> `CellId`  [EXTRACTED]
  web/src/ask.ts → src/shared/types.ts
- `makeTarget()` --calls--> `newId()`  [EXTRACTED]
  test/fixtures/capture.ts → src/shared/types.ts

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Kyoshi teaching cycle** — kyoshi_plan_teacher_philosophy, kyoshi_plan_principle_i_unconditional_truths, omp_prompts_teacher_principle_ii_discovery, omp_prompts_teacher_predict_check_cycle, omp_prompts_teacher_question_principles, omp_prompts_teacher_thinking_fields [EXTRACTED 1.00]
- **Question lifecycle: pose → answer → grade → feedback** — omp_prompts_teacher_pose_question_tool, omp_prompts_teacher_grade_response_tool, kyoshi_plan_host_tools, kyoshi_plan_grading, omp_agents_examiner_examiner [EXTRACTED 1.00]
- **Workspace grounding: sources → excerpts → cited lessons** — omp_prompts_teacher_source_citation_scheme, omp_agents_librarian_librarian, omp_agents_librrarian_source_excerpt_protocol, kyoshi_plan_notebook_cells [INFERRED 0.85]

## Communities (14 total, 3 thin omitted)

### Community 0 - "Shared Types & Notebook Model"
Cohesion: 0.09
Nodes (56): lucide-react, react, extractHeadings(), extractOutline(), OutlineItem, rootOf(), stripMarkdown(), Cell (+48 more)

### Community 1 - "OMP RPC & Turn Protocol"
Cohesion: 0.08
Nodes (22): HostToolCall, HostToolResult, PendingPrompt, PendingSend, PromptOutcome, RpcFrame, RpcHostToolDefinition, HOST_TOOL_NAMES (+14 more)

### Community 2 - "CLI & HTTP Server"
Cohesion: 0.08
Nodes (38): cmdInit(), cmdServe(), fail(), main(), parseArgs(), errorResponse(), hostAllowed(), json() (+30 more)

### Community 3 - "Build Tooling Config"
Cohesion: 0.05
Nodes (42): bin, kyoshi, description, devDependencies, tailwindcss, @tailwindcss/vite, @types/bun, @types/react (+34 more)

### Community 4 - "Host Tools & Grading"
Cohesion: 0.10
Nodes (20): HostToolTarget, POSE_QUESTION_PARAMETERS, runHostTool(), TOOL_DEFS, gradeMcq(), gradeShort(), nonEmpty(), QuestionArgs (+12 more)

### Community 5 - "Math Content Parsing"
Cohesion: 0.15
Nodes (28): mdast-util-from-markdown, mdast-util-math, micromark-extension-math, canParseTex(), ContentSpan, escaped(), knownCommands, knownTexCommand() (+20 more)

### Community 6 - "Kyoshi Design Concepts"
Cohesion: 0.08
Nodes (24): Shared grading pipeline, Kyoshi host tools (pose_question, grade_response), Kyoshi, Notebook cells model, Obsidian-compatible notebook markdown export, omp RPC bridge, Streamdown + KaTeX rendering pipeline, teacher.md composite system prompt (+16 more)

### Community 7 - "Notebook Storage & Markdown"
Cohesion: 0.14
Nodes (15): callout(), NotebookStore, renderCellMarkdown(), renderNotebookMarkdown(), responseSummary(), threadCells(), TurnRunnerOptions, newId() (+7 more)

### Community 8 - "Markdown Rendering UI"
Cohesion: 0.13
Nodes (22): mermaid, streamdown, codeSource(), CopyCorner(), copyText(), MarkdownA(), MarkdownBlockquote(), MarkdownCode() (+14 more)

### Community 10 - "TypeScript Config"
Cohesion: 0.12
Nodes (16): compilerOptions, allowImportingTsExtensions, baseUrl, jsx, lib, module, moduleResolution, noEmit (+8 more)

### Community 11 - "Runtime Dependencies"
Cohesion: 0.14
Nodes (14): dependencies, katex, lucide-react, mdast-util-from-markdown, mdast-util-math, mermaid, micromark-extension-math, react (+6 more)

## Knowledge Gaps
- **16 isolated node(s):** `@types/bun`, `@types/react`, `@types/react-dom`, `tailwindcss`, `typescript` (+11 more)
  These have ≤1 connection - possible missing edges. (Counts symbols only; 119 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **3 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `react` connect `Shared Types & Notebook Model` to `Markdown Rendering UI`, `Build Tooling Config`?**
  _High betweenness centrality (0.112) - this node is a cross-community bridge._
- **Are the 2 inferred relationships involving `startServer()` (e.g. with `.saveNotebook()` and `.killOmp()`) actually correct?**
  _`startServer()` has 2 INFERRED edges - model-reasoned connections that need verification._
- **What connects `@types/bun`, `@types/react`, `@types/react-dom` to the rest of the system?**
  _16 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Shared Types & Notebook Model` be split into smaller, more focused modules?**
  _Cohesion score 0.08713850837138508 - nodes in this community are weakly interconnected._
- **Why does `OmpProcess` connect `OMP Process Manager` to `OMP RPC & Turn Protocol`, `Host Tools & Grading`, `Notebook Storage & Markdown`?**
  _High betweenness centrality (0.063) - this node is a cross-community bridge._
- **Should `OMP RPC & Turn Protocol` be split into smaller, more focused modules?**
  _Cohesion score 0.08116883116883117 - nodes in this community are weakly interconnected._
- **Why does `Cell` connect `Shared Types & Notebook Model` to `OMP RPC & Turn Protocol`, `CLI & HTTP Server`, `Notebook Storage & Markdown`?**
  _High betweenness centrality (0.063) - this node is a cross-community bridge._