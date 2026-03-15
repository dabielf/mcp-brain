# AutoRAG Expansion Plan — Deep Library for mcp-brain

> **Status**: Planning — not yet implemented
> **Created**: 2026-03-10
> **Goal**: Expand mcp-brain with a deep knowledge layer powered by AutoRAG, enabling semantic search and Q&A over books, PDFs, articles, and other large documents.

## Context

mcp-brain handles short-form personal knowledge: thoughts, actions, people, links. It excels at the working memory / decision log layer. But it can't hold or search through entire books, long PDFs, or large reference documents.

AutoRAG (Cloudflare's managed RAG pipeline) fills this gap. Upload documents to R2, AutoRAG indexes them automatically (chunking, embedding, vectorizing), and you query with natural language. It runs on the same Cloudflare stack mcp-brain already uses.

## Architecture

```
┌─────────────────────────────────────────────────┐
│              MCP Clients                        │
│        (Claude Code, Claude.ai, etc.)           │
└──────────────┬──────────────────────────────────┘
               │ MCP protocol (SSE + Bearer)
┌──────────────▼──────────────────────────────────┐
│           mcp-brain Worker                      │
│                                                 │
│  Existing tools:                                │
│    search_nodes()  → Supabase/pgvector          │
│    create_node()   → Supabase/pgvector          │
│    (18 tools total)                             │
│                                                 │
│  New tools:                                     │
│    deep_search()   → AutoRAG search()           │
│    deep_ask()      → AutoRAG aiSearch()         │
│    library_upload() → R2 put (stretch goal)     │
│                                                 │
│  Existing bindings:                             │
│    AI: Ai (Workers AI — already configured)     │
│    SUPABASE_DB_URL, BRAIN_API_KEY, OAUTH_*      │
│                                                 │
│  New bindings needed:                           │
│    LIBRARY: R2Bucket (for direct uploads)       │
│    (AutoRAG uses the existing AI binding)       │
└─────────────────────────────────────────────────┘
```

## Prerequisites

- mcp-brain Worker already has the `AI` binding configured — AutoRAG is accessed via `env.AI.autorag("instance-name")`
- R2 subscription is active (part of Workers Paid $5/mo plan)
- AutoRAG is free during open beta

## Implementation Steps

### Step 1: Create R2 Bucket

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain
pnpm wrangler r2 bucket create brain-library
```

Organize with folders by category:

```
brain-library/
  books/
    psychology/
    business/
    coaching/
    neurodiversity/
    philosophy/
  articles/
  papers/
  courses/
  personal/       # personal docs, notes exports, etc.
```

### Step 2: Upload Initial Documents

```bash
# Individual files
pnpm wrangler r2 object put brain-library/books/psychology/thinking-fast-slow.pdf --file ~/path/to/book.pdf
pnpm wrangler r2 object put brain-library/books/business/atomic-habits.pdf --file ~/path/to/book.pdf

# Can also add custom metadata context (shows up in AutoRAG results)
pnpm wrangler r2 object put brain-library/books/coaching/motivational-interviewing.pdf \
  --file ~/path/to/book.pdf \
  --content-type application/pdf
```

**File limits to know:**
- Max 4 MB per file (split larger PDFs if needed)
- Max 100,000 files per AutoRAG instance
- Supported: PDF, txt, md, html, images (OCR), xlsx, csv, json, yaml, code files

### Step 3: Create AutoRAG Instance

Via Cloudflare Dashboard:

1. Go to **AI > AutoRAG > Create AutoRAG**
2. Configure:
   - **Name**: `brain-library`
   - **R2 bucket**: `brain-library`
   - **Embedding model**: default (BGE or whatever CF recommends)
   - **Generation model**: default (can change later)
   - **AI Gateway**: optionally connect for monitoring
   - **Service API token**: create one with AutoRAG Read + Edit permissions
3. Click Create — indexing starts automatically

Wait for initial indexing to complete (check status in dashboard).

### Step 4: Add R2 Binding to wrangler.jsonc

The `AI` binding already exists. Add R2 for direct upload support:

```jsonc
// In wrangler.jsonc, add to existing config:
"r2_buckets": [
  { "binding": "LIBRARY", "bucket_name": "brain-library" }
]
```

Update `src/env.ts` to include the new binding:

```typescript
interface Env {
  AI: Ai;
  LIBRARY: R2Bucket;           // NEW
  SUPABASE_DB_URL: string;
  BRAIN_API_KEY: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}
```

Run `pnpm wrangler types` to regenerate types.

### Step 5: Implement New MCP Tools

Add to `src/mcp.ts` (or create a new `src/library.ts` module).

#### Tool 1: `deep_search`

Retrieval-only search across the library. Returns relevant passages without generating an answer — lets the LLM client synthesize with full conversation context.

```typescript
server.registerTool("deep_search", {
  description: "Search the deep library of books, articles, papers, and large documents. Returns relevant passages with source file names and relevance scores. Use when the user references a book, asks about concepts from their reading, or needs information from large documents. Unlike search_nodes (which searches personal thoughts and notes), this searches full-length documents.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Natural language search query"
      },
      folder: {
        type: "string",
        description: "Optional folder filter (e.g., 'books/psychology/', 'articles/'). Restricts search to a specific category."
      },
      max_results: {
        type: "number",
        description: "Max results to return (1-50, default 5)"
      }
    },
    required: ["query"]
  }
}, async ({ query, folder, max_results }) => {
  const searchParams: any = {
    query,
    rewrite_query: true,
    max_num_results: max_results || 5,
    ranking_options: { score_threshold: 0.3 }
  };

  // Add folder filter if specified
  if (folder) {
    searchParams.filters = {
      type: "eq",
      key: "folder",
      value: folder
    };
  }

  const results = await env.AI.autorag("brain-library").search(searchParams);

  // Format for MCP response
  return {
    content: [{
      type: "text",
      text: formatLibraryResults(results)
    }]
  };
});
```

#### Tool 2: `deep_ask`

Full RAG — asks a question and gets a generated answer with citations from the library.

```typescript
server.registerTool("deep_ask", {
  description: "Ask a question and get an AI-generated answer grounded in the deep library (books, articles, papers). The answer includes citations to source documents. Use when the user wants a synthesized answer from their reading material, not just raw passages.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "The question to answer from the library"
      },
      folder: {
        type: "string",
        description: "Optional folder filter to restrict search scope"
      }
    },
    required: ["query"]
  }
}, async ({ query, folder }) => {
  const searchParams: any = {
    query,
    rewrite_query: true,
    max_num_results: 10,
    ranking_options: { score_threshold: 0.3 }
  };

  if (folder) {
    searchParams.filters = {
      type: "eq",
      key: "folder",
      value: folder
    };
  }

  const result = await env.AI.autorag("brain-library").aiSearch(searchParams);

  return {
    content: [{
      type: "text",
      text: formatAiSearchResult(result)
    }]
  };
});
```

#### Tool 3 (stretch goal): `library_upload`

Upload a document directly via MCP, without needing wrangler CLI.

```typescript
server.registerTool("library_upload", {
  description: "Upload a document to the deep library for indexing. Provide a URL to fetch, or base64-encoded content. The document will be stored in R2 and automatically indexed by AutoRAG.",
  inputSchema: {
    type: "object",
    properties: {
      filename: {
        type: "string",
        description: "Target path in library (e.g., 'books/psychology/flow.pdf')"
      },
      url: {
        type: "string",
        description: "URL to fetch the document from"
      },
      context: {
        type: "string",
        description: "Optional context metadata (summary, author, why it matters). Gets passed to AutoRAG generation model."
      }
    },
    required: ["filename"]
  }
}, async ({ filename, url, context }) => {
  // Fetch from URL
  const response = await fetch(url);
  const content = await response.arrayBuffer();

  // Upload to R2 with optional context metadata
  const options: R2PutOptions = {};
  if (context) {
    options.customMetadata = { context };
  }

  await env.LIBRARY.put(filename, content, options);

  return {
    content: [{
      type: "text",
      text: `Uploaded ${filename} to library. AutoRAG will index it automatically within a few minutes.`
    }]
  };
});
```

### Step 6: Helper Functions

Add to the library module:

```typescript
function formatLibraryResults(results: any): string {
  if (!results.data || results.data.length === 0) {
    return "No relevant passages found in the library.";
  }

  return results.data.map((item: any, i: number) => {
    const filename = item.filename || "unknown";
    const score = (item.score * 100).toFixed(0);
    const chunks = item.content
      .map((c: any) => c.text)
      .join("\n\n");

    return `### [${i + 1}] ${filename} (${score}% match)\n\n${chunks}`;
  }).join("\n\n---\n\n");
}

function formatAiSearchResult(result: any): string {
  let output = result.response || "No answer generated.";

  if (result.data && result.data.length > 0) {
    output += "\n\n**Sources:**\n";
    output += result.data.map((item: any) =>
      `- ${item.filename} (${(item.score * 100).toFixed(0)}% match)`
    ).join("\n");
  }

  return output;
}
```

### Step 7: Update System Prompts

Add to the mcp-brain system prompt instructions for Claude:

```
## Deep Library

The brain has a deep library layer powered by AutoRAG. Use it when:
- The user asks about content from their books or reading material
- You need to reference large documents, papers, or articles
- The user asks "what did [book] say about X?"
- You need deep domain knowledge that might be in their library

Tools:
- `deep_search` — retrieval only, returns raw passages (use when you want to synthesize yourself with conversation context)
- `deep_ask` — full RAG answer with citations (use for standalone questions about library content)
- `library_upload` — add new documents to the library

The library is organized by folder: books/ (by genre), articles/, papers/, courses/, personal/.
```

### Step 8: Deploy and Test

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain
pnpm wrangler types    # Regenerate binding types
pnpm wrangler dev      # Test locally (note: AutoRAG may not work in local dev)
pnpm wrangler deploy   # Deploy to production
```

Test queries:
1. `deep_search("cognitive biases in decision making")`
2. `deep_search("habit formation techniques", folder: "books/business/")`
3. `deep_ask("What are the key principles from Atomic Habits?")`

## Future Enhancements

- **Combined search tool**: merge brain nodes + library results in a single query
- **Auto-save insights**: when deep_ask returns something notable, auto-create a brain node linking to the source
- **Reading list management**: track which books are in the library, reading progress, key takeaways as brain nodes
- **Custom system prompts**: tune AutoRAG's generation prompt to match the brain's tone and François's preferences
- **Multiple AutoRAG instances**: separate instances for different domains if one gets too large (e.g., one for books, one for work documents)

## Costs Estimate

During beta: **$0** (AutoRAG is free, R2 storage is pennies).

Post-beta projected:
- R2 storage: ~$0.015/GB/mo (100 books ≈ 1-2 GB ≈ $0.03/mo)
- Workers AI neurons: depends on query volume, but 10K neurons/day free covers casual use
- Vectorize: 50M queried dimensions/mo included, more than enough

Total estimated: **< $1/mo** on top of existing $5/mo plan.
