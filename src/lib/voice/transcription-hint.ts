const vocabulary =
  "RAG, embeddings, vector DB, reranker, chunking, BM25, Kafka, Redis, QPS, p99, sharding, idempotency";

export const VOICE_TRANSCRIPTION_HINT = `Technical vocabulary: ${vocabulary}.`;

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
const normalizedVocabulary = normalize(vocabulary);

export function isTranscriptionHintEcho(text: string) {
  const normalized = normalize(text);
  return (
    /\btechnical vocabulary\b/u.test(normalized) ||
    normalized === normalizedVocabulary
  );
}
