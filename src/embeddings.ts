import "dotenv/config";
import { pipeline } from "@huggingface/transformers";

const MODEL =
  process.env.EMBEDDING_MODEL ||
  "onnx-community/all-MiniLM-L6-v2-ONNX";

interface EmbeddingOutput {
  data: ArrayLike<number>;
  dims: number[];
}

interface FeatureExtractor {
  (
    text: string,
    options: {
      pooling: "mean";
      normalize: true;
    },
  ): Promise<EmbeddingOutput>;
}

let extractorPromise: Promise<FeatureExtractor> | undefined;

async function getExtractor(): Promise<FeatureExtractor> {
  if (!extractorPromise) {
    extractorPromise = pipeline(
      "feature-extraction",
      MODEL,
    ) as unknown as Promise<FeatureExtractor>;
  }

  return extractorPromise;
}

export async function generateEmbedding(
  text: string,
): Promise<number[]> {
  if (!text.trim()) {
    throw new Error("Cannot generate embedding for empty text");
  }

  if (text.length > 4000) {
    throw new Error("Embedding input exceeds 4000 characters");
  }

  const model = await getExtractor();

  const output = await model(text, {
    pooling: "mean",
    normalize: true,
  });

  const vector = Array.from(output.data, Number);

  if (vector.length !== 384) {
    throw new Error(
      `Expected 384 dimensions, received ${vector.length}`,
    );
  }

  if (!vector.every(Number.isFinite)) {
    throw new Error("Embedding contains invalid numbers");
  }

  return vector;
}