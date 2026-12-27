import "dotenv/config";

import { randomUUID } from "node:crypto";
import { QdrantClient } from "@qdrant/js-client-rest";
import { z } from "zod";

import { generateEmbedding } from "./embeddings.js";
import { redactSecrets } from "./security.js";

// ==========================================
// 1. CONFIGURATION
// ==========================================

const COLLECTION =
  process.env.QDRANT_COLLECTION || "testpilot_memory";

const VECTOR_SIZE = 384;

const QDRANT_URL =
  process.env.QDRANT_URL || "http://127.0.0.1:6333";

const DEFAULT_MIN_SCORE = Number(
  process.env.MEMORY_MIN_SCORE ?? "0.25",
);

// ==========================================
// 2. SCHEMAS
// ==========================================

const MemoryPayloadSchema = z.object({
  text: z.string(),
  goal: z.string(),
  url: z.string(),
  action: z.string(),
  result: z.string(),
  runId: z.string(),
  createdAt: z.string(),
});

const MemoryInputSchema = z.object({
  goal: z.string().min(1).max(1000),
  url: z.string().min(1).max(2000),
  summary: z.string().max(2000),
  action: z.string().max(500),
  result: z.string().max(1000),
  runId: z.string().min(1).max(100),
});

// ==========================================
// 3. INTERFACES
// ==========================================

export interface MemoryInput {
  goal: string;
  url: string;
  summary: string;
  action: string;
  result: string;
  runId: string;
}

export interface MemoryRecord {
  id: string | number;
  score: number;
  text: string;
  goal: string;
  url: string;
  action: string;
  result: string;
  runId: string;
  createdAt: string;
}

// ==========================================
// 4. CLIENT
// ==========================================

let client: QdrantClient | undefined;

let collectionPromise: Promise<void> | undefined;

function getClient(): QdrantClient {
  if (!client) {
    const apiKey = process.env.QDRANT_API_KEY;

    client = new QdrantClient({
      url: QDRANT_URL,
      ...(apiKey ? { apiKey } : {}),
    });
  }

  return client;
}

// ==========================================
// 5. URL SANITIZATION
// ==========================================

function sanitizeUrl(raw: string): string {
  try {
    const url = new URL(raw);

    if (!["http:", "https:"].includes(url.protocol)) {
      return "[invalid-url]";
    }

    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";

    return `${url.origin}${url.pathname}`.slice(0, 500);
  } catch {
    return "[invalid-url]";
  }
}

// ==========================================
// 6. VECTOR CONFIGURATION
// ==========================================

function getVectorSize(vectors: unknown): number | undefined {
  if (typeof vectors !== "object" || vectors === null) {
    return undefined;
  }

  const config = vectors as Record<string, unknown>;

  if (typeof config["size"] === "number") {
    return config["size"];
  }

  for (const value of Object.values(config)) {
    if (typeof value !== "object" || value === null) {
      continue;
    }

    const vectorConfig = value as Record<string, unknown>;

    if (typeof vectorConfig["size"] === "number") {
      return vectorConfig["size"];
    }
  }

  return undefined;
}

// ==========================================
// 7. INITIALIZE MEMORY
// ==========================================

export async function initializeMemory(): Promise<void> {
  if (!collectionPromise) {
    collectionPromise = (async () => {
      const qdrant = getClient();

      const collections = await qdrant.getCollections();

      const exists = collections.collections.some(
        (item) => item.name === COLLECTION,
      );

      if (!exists) {
        await qdrant.createCollection(COLLECTION, {
          vectors: {
            size: VECTOR_SIZE,
            distance: "Cosine",
          },
        });

        console.log(
          `[MEMORY] Created collection: ${COLLECTION}`,
        );
      } else {
        const info = await qdrant.getCollection(COLLECTION);

        const configuredSize = getVectorSize(
          info.config.params.vectors,
        );

        if (configuredSize !== VECTOR_SIZE) {
          throw new Error(
            `Expected ${VECTOR_SIZE} dimensions, received ${configuredSize}`,
          );
        }

        console.log(
          `[MEMORY] Collection ready: ${COLLECTION}`,
        );
      }
    })();
  }

  try {
    await collectionPromise;
  } catch (error) {
    collectionPromise = undefined;
    throw error;
  }
}

// ==========================================
// 8. SAVE MEMORY
// ==========================================

export async function saveMemory(
  record: MemoryInput,
): Promise<string> {
  const parsed = MemoryInputSchema.safeParse(record);

  if (!parsed.success) {
    throw new Error(
      `Invalid memory input: ${parsed.error.message}`,
    );
  }

  await initializeMemory();

  const safeRecord = {
    goal: redactSecrets(record.goal).slice(0, 1000),
    url: sanitizeUrl(record.url),
    summary: redactSecrets(record.summary).slice(0, 2000),
    action: redactSecrets(record.action).slice(0, 500),
    result: redactSecrets(record.result).slice(0, 1000),
    runId: redactSecrets(record.runId).slice(0, 100),
    createdAt: new Date().toISOString(),
  };

  const text = [
    `Goal: ${safeRecord.goal}`,
    `Page: ${safeRecord.url}`,
    `Observation: ${safeRecord.summary}`,
    `Action: ${safeRecord.action}`,
    `Result: ${safeRecord.result}`,
  ].join("\n");

  const vector = await generateEmbedding(text);

  const id = randomUUID();

  await getClient().upsert(COLLECTION, {
    wait: true,

    points: [
      {
        id,
        vector,
        payload: {
          text,
          goal: safeRecord.goal,
          url: safeRecord.url,
          action: safeRecord.action,
          result: safeRecord.result,
          runId: safeRecord.runId,
          createdAt: safeRecord.createdAt,
        },
      },
    ],
  });

  console.log("[MEMORY] Stored:", id);

  return id;
}

// ==========================================
// 9. SEARCH AND FILTER MEMORY
// ==========================================

export async function searchMemory(
  query: string,
  limit = 5,
  minScore = DEFAULT_MIN_SCORE,
): Promise<MemoryRecord[]> {
  if (!query.trim()) {
    throw new Error("Memory query cannot be empty");
  }

  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("Limit must be between 1 and 20");
  }

  if (
    !Number.isFinite(minScore) ||
    minScore < 0 ||
    minScore > 1
  ) {
    throw new Error("Invalid memory similarity threshold");
  }

  await initializeMemory();

  const safeQuery = redactSecrets(query).slice(0, 2000);

  const vector = await generateEmbedding(safeQuery);

  // Retrieve extra candidates before filtering.
  const candidateLimit = Math.min(limit * 4, 80);

  const response = await getClient().query(COLLECTION, {
    query: vector,
    limit: candidateLimit,
    with_payload: true,
  });

  const memories: MemoryRecord[] = [];

  for (const point of response.points) {
    const parsed = MemoryPayloadSchema.safeParse(
      point.payload,
    );

    if (!parsed.success || point.score < minScore) {
      continue;
    }

    memories.push({
      id: point.id,
      score: point.score,
      ...parsed.data,
    });
  }

  // Highest similarity first.
  memories.sort((a, b) => b.score - a.score);

  // Remove duplicate observations.
  const uniqueMemories: MemoryRecord[] = [];

  const seen = new Set<string>();

  for (const memory of memories) {
    const key = [
      memory.runId,
      memory.url,
      memory.action,
      memory.result,
    ].join("|");

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    uniqueMemories.push(memory);

    if (uniqueMemories.length >= limit) {
      break;
    }
  }

  console.log(
    `[MEMORY] Retrieved ${uniqueMemories.length} relevant memories from ${response.points.length} candidates`,
  );

  return uniqueMemories;
}