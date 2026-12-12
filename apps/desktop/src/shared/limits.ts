// Bounds from docs/api-contracts.md. One runtime copy serves both sides: the
// main process enforces them on every IPC payload and the renderer uses them
// to keep its inputs within what will be accepted.
export const LIMITS = {
  message: 10_000,
  id: 128,
  documentName: 255,
  documentContent: 1_000_000,
  /** Attachments one message may carry. */
  documentIds: 10,
  /** Text of all attachments of one message together. */
  attachedCharacters: 1_000_000,
  model: 128,
  apiKey: 4_096,
} as const;
